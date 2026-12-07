import { NextResponse, type NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireAdminSession, actorEmail } from '@/lib/crafttrack/require-admin-session'
import { createOrderSchema } from '@/lib/crafttrack/validation/order'
import { createJourneyWithStages, isUniqueConstraintError } from '@/lib/crafttrack/journey-creation'
import { generateOrderNumber } from '@/lib/crafttrack/order-number'

export const runtime = 'nodejs'

const SEARCH_MAX_LENGTH = 200
const ORDER_NUMBER_MAX_ATTEMPTS = 5

export async function GET(request: NextRequest) {
  const auth = await requireAdminSession()
  if (!auth.ok) return auth.response

  const q = (request.nextUrl.searchParams.get('q') ?? '').trim().slice(0, SEARCH_MAX_LENGTH)
  const cursor = request.nextUrl.searchParams.get('cursor')

  const orders = await prisma.order.findMany({
    where: q
      ? {
          OR: [
            { orderNumber: { contains: q, mode: 'insensitive' } },
            { customer: { name: { contains: q, mode: 'insensitive' } } },
            { customer: { email: { contains: q, mode: 'insensitive' } } },
          ],
        }
      : undefined,
    orderBy: { createdAt: 'desc' },
    take: 25,
    ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
    include: {
      customer: { select: { name: true, email: true } },
      journeys: {
        select: {
          id: true,
          productName: true,
          updatedAt: true,
          currentStage: { select: { publishedStatus: true, draftStatus: true, publishedName: true, draftName: true } },
        },
      },
    },
  })

  const nextCursor = orders.length === 25 ? orders[orders.length - 1].id : null

  return NextResponse.json({ ok: true, orders, nextCursor })
}

export async function POST(request: NextRequest) {
  const auth = await requireAdminSession()
  if (!auth.ok) return auth.response

  const parsed = createOrderSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid request.' }, { status: 400 })
  }

  const input = parsed.data
  const actor = actorEmail(auth.session)

  try {
    const result = await prisma.$transaction(async (tx) => {
      let customerId: string
      if (input.customer.mode === 'existing') {
        customerId = input.customer.customerId
      } else {
        // Upsert-by-email, not blind create: two staff members creating an
        // order for the same repeat customer on the same day must not 500
        // on the Customer.email unique constraint.
        const customer = await tx.customer.upsert({
          where: { email: input.customer.email },
          update: {},
          create: { name: input.customer.name, email: input.customer.email },
        })
        customerId = customer.id
      }

      const customer = await tx.customer.findUniqueOrThrow({ where: { id: customerId } })

      let order
      for (let attempt = 0; attempt < ORDER_NUMBER_MAX_ATTEMPTS; attempt++) {
        try {
          order = await tx.order.create({
            data: { orderNumber: generateOrderNumber(), customerId },
          })
          break
        } catch (err) {
          if (isUniqueConstraintError(err, 'orderNumber') && attempt < ORDER_NUMBER_MAX_ATTEMPTS - 1) continue
          throw err
        }
      }
      if (!order) throw new Error('Could not generate a unique order number.')

      const { journey } = await createJourneyWithStages(tx, {
        orderId: order.id,
        journeyTemplateId: input.journeyTemplateId,
        productName: input.productName,
        productSlug: input.productSlug,
        category: input.category,
        size: input.size,
        quantity: input.quantity,
        material: input.material,
        colour: input.colour,
        designReference: input.designReference,
        specificationNotes: input.specificationNotes,
        actor,
      })

      return { order, journey, customer }
    })

    // Email delivery happens only after the order transaction commits. A mail
    // provider outage must never roll back a valid order or journey.
    const { sendLoggedEmail } = await import('@/lib/crafttrack/send-logged-email')
    const { sendWelcomeEmail, sendOrderSummaryEmail } = await import('@/lib/crafttrack/notification-email')
    const emailResults: Record<string, 'SENT' | 'FAILED' | 'SKIPPED'> = {}

    if (!result.customer.passwordHash) {
      try {
        const { signCustomerPasswordSetupToken } = await import('@/lib/crafttrack/session')
        const { getCraftTrackBaseUrl } = await import('@/lib/crafttrack/base-url')
        const token = await signCustomerPasswordSetupToken(result.customer.id)
        const setupUrl = `${getCraftTrackBaseUrl()}/crafttrack/set-password?token=${encodeURIComponent(token)}`
        const welcome = await sendLoggedEmail({
          journeyId: result.journey.id,
          type: 'CUSTOMER_WELCOME',
          recipientEmail: result.customer.email,
          idempotencyKey: `customer-welcome:${result.customer.id}`,
          subject: 'Welcome to TAPIS GLOBAL CraftTrack',
          send: () => sendWelcomeEmail({ customerName: result.customer.name, customerEmail: result.customer.email, setupUrl }),
        })
        emailResults.welcome = welcome.ok ? (welcome.skipped ? 'SKIPPED' : 'SENT') : 'FAILED'
      } catch (err) {
        console.error('[crafttrack] welcome email setup failed', err)
        emailResults.welcome = 'FAILED'
      }
    } else {
      emailResults.welcome = 'SKIPPED'
    }

    const summary = await sendLoggedEmail({
      journeyId: result.journey.id,
      type: 'ORDER_SUMMARY',
      recipientEmail: result.customer.email,
      idempotencyKey: `order-summary:${result.order.id}`,
      subject: `Your TAPIS GLOBAL order details — ${result.order.orderNumber}`,
      send: () => sendOrderSummaryEmail({
        customerName: result.customer.name,
        customerEmail: result.customer.email,
        orderNumber: result.order.orderNumber,
        productName: result.journey.productName,
        category: result.journey.category,
        size: result.journey.size,
        quantity: result.journey.quantity,
        material: result.journey.material,
        colour: result.journey.colour,
        designReference: result.journey.designReference,
        specificationNotes: result.journey.specificationNotes,
      }),
    })
    emailResults.orderSummary = summary.ok ? (summary.skipped ? 'SKIPPED' : 'SENT') : 'FAILED'

    return NextResponse.json({ ok: true, order: result.order, journey: result.journey, emailResults }, { status: 201 })
  } catch (err) {
    console.error('[crafttrack] order creation failed', err)
    return NextResponse.json({ ok: false, error: 'Could not create the order. Please try again.' }, { status: 500 })
  }
}
