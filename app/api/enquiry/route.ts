import { NextResponse } from 'next/server'
import { enquiryEmailEnabled, sendEnquiryEmail } from '@/lib/enquiry-email'
import {
  ENQUIRY_ACCEPTED_EXTENSIONS,
  ENQUIRY_ACCEPTED_MIME_TYPES,
  ENQUIRY_MAX_FILE_BYTES,
  ENQUIRY_SUBMIT_ERROR,
} from '@/lib/enquiry-form'
import { checkEnquiryRateLimit, getClientIp } from '@/lib/enquiry-rate-limit'
import {
  hasEnquiryFieldErrors,
  normalizeEnquiryFields,
  validateEnquiryFields,
  validateContactChannel,
  validateFullName,
  validateMessage,
} from '@/lib/enquiry-validation'
import type { EnquiryFormType } from '@/lib/submit-enquiry'
import { normalizeAttribution } from '@/lib/attribution-server'
import { scoreLeadFromFields } from '@/lib/lead-scoring'
import { prisma } from '@/lib/prisma'
import { upsertTaraVisitor } from '@/lib/tara/visitor'

export const runtime = 'nodejs'

const VALID_TYPES: EnquiryFormType[] = ['contact', 'inquiry', 'custom', 'catalogue', 'tara']

function isValidType(value: string): value is EnquiryFormType {
  return (VALID_TYPES as string[]).includes(value)
}

type EnquiryPayload = {
  formType: EnquiryFormType
  fields: Record<string, string>
  attachment?: { filename: string; content: Buffer; contentType?: string }
}

function isEnquiryPayload(
  parsed: { spam?: true; error?: string; formType?: EnquiryFormType; fields?: Record<string, string> },
): parsed is EnquiryPayload {
  return Boolean(parsed.formType && parsed.fields)
}

function sanitizeFields(raw: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'string' && value.trim()) {
      out[key] = value.trim().slice(0, 5000)
    }
  }
  return out
}

function validateFieldsForType(formType: EnquiryFormType, fields: Record<string, string>): string | null {
  if (formType === 'inquiry') {
    const normalized = normalizeEnquiryFields(fields)
    const errors = validateEnquiryFields(normalized)
    if (hasEnquiryFieldErrors(errors)) {
      return Object.values(errors)[0] ?? 'Please check your enquiry details.'
    }
    return null
  }

  const name = fields.fullName ?? fields.name ?? ''
  const nameErr = validateFullName(name)
  if (nameErr) {
    return nameErr
  }

  if (formType === 'tara') {
    if (!fields.email || !fields.mobile || !fields.country) return 'Please provide your email, phone/WhatsApp and country.'
    if (fields.consent !== 'yes') return 'Please confirm that we may share your enquiry with our sales team.'
    const emailError = validateContactChannel(fields.email, fields.mobile)
    if (emailError.email || emailError.mobile) return emailError.email ?? emailError.mobile ?? 'Please check your contact details.'
  }

  if (formType === 'custom') {
    const messageErr = validateMessage(fields.message ?? '')
    if (messageErr) {
      return messageErr
    }
  }

  const contactErrors = validateContactChannel(fields.email ?? '', fields.mobile ?? '')
  if (contactErrors.email || contactErrors.mobile) {
    return contactErrors.email ?? contactErrors.mobile ?? 'Please enter a valid email or mobile number.'
  }

  return null
}

function isAllowedAttachment(filename: string, mimeType: string): boolean {
  const ext = filename.includes('.') ? filename.slice(filename.lastIndexOf('.')).toLowerCase() : ''
  const extOk = ENQUIRY_ACCEPTED_EXTENSIONS.includes(ext as (typeof ENQUIRY_ACCEPTED_EXTENSIONS)[number])
  const mimeOk = mimeType
    ? ENQUIRY_ACCEPTED_MIME_TYPES.includes(mimeType as (typeof ENQUIRY_ACCEPTED_MIME_TYPES)[number])
    : false
  return extOk || mimeOk
}

async function parseJsonRequest(req: Request) {
  const body = (await req.json()) as {
    formType?: string
    fields?: Record<string, unknown>
    website?: string
  }

  if (body.website?.trim()) {
    return { spam: true as const }
  }

  const formType = body.formType
  if (!formType || !isValidType(formType)) {
    return { error: 'Invalid form type.' }
  }

  const fields = sanitizeFields(body.fields ?? {})
  const validationError = validateFieldsForType(formType, fields)
  if (validationError) {
    return { error: validationError }
  }

  return {
    formType,
    fields: formType === 'inquiry' ? normalizeEnquiryFields(fields) : fields,
  }
}

async function parseFormDataRequest(req: Request) {
  const formData = await req.formData()

  if (String(formData.get('website') ?? '').trim()) {
    return { spam: true as const }
  }

  const formType = String(formData.get('formType') ?? '')
  if (!isValidType(formType)) {
    return { error: 'Invalid form type.' }
  }

  let fields: Record<string, unknown> = {}
  try {
    fields = JSON.parse(String(formData.get('fields') ?? '{}')) as Record<string, unknown>
  } catch {
    return { error: 'Invalid form data.' }
  }

  const clean = sanitizeFields(fields)
  const validationError = validateFieldsForType(formType, clean)
  if (validationError) {
    return { error: validationError }
  }

  const normalized = formType === 'inquiry' ? normalizeEnquiryFields(clean) : clean

  const file = formData.get('attachment')
  let attachment: { filename: string; content: Buffer; contentType?: string } | undefined

  if (file && file instanceof File && file.size > 0) {
    if (file.size > ENQUIRY_MAX_FILE_BYTES) {
      return { error: 'Attachment must be under 10 MB.' }
    }
    if (!isAllowedAttachment(file.name, file.type)) {
      return { error: 'Only PDF, DOCX, JPG, PNG, and ZIP files are accepted.' }
    }
    const buffer = Buffer.from(await file.arrayBuffer())
    attachment = {
      filename: file.name,
      content: buffer,
      contentType: file.type || undefined,
    }
  }

  return { formType, fields: normalized, attachment }
}

export async function POST(req: Request) {
  try {
    const ip = getClientIp(req)
    const rate = checkEnquiryRateLimit(ip)
    if (!rate.allowed) {
      console.warn('[enquiry] rate limited', { ip, retryAfterMs: rate.retryAfterMs })
      return NextResponse.json(
        { ok: false, error: 'Too many submissions. Please wait a moment and try again.' },
        { status: 429 },
      )
    }

    const contentType = req.headers.get('content-type') ?? ''
    const parsed = contentType.includes('multipart/form-data')
      ? await parseFormDataRequest(req)
      : await parseJsonRequest(req)

    if ('spam' in parsed && parsed.spam) {
      return NextResponse.json({ ok: true })
    }

    if ('error' in parsed && parsed.error) {
      return NextResponse.json({ ok: false, error: parsed.error }, { status: 400 })
    }

    if (!isEnquiryPayload(parsed)) {
      return NextResponse.json({ ok: false, error: 'Invalid request.' }, { status: 400 })
    }

    // Never trust client-supplied lead intelligence. Normalize attribution and
    // recompute the lead score/temperature server-side for lead-bearing forms.
    if (parsed.formType === 'catalogue' || parsed.formType === 'tara') {
      parsed.fields = normalizeAttribution(parsed.fields)
      const server = scoreLeadFromFields(parsed.formType, parsed.fields)
      parsed.fields.leadScore = String(server.score)
      parsed.fields.leadTemperature = server.temperature
      parsed.fields.scoreReasons = server.reasons.join('; ')
      parsed.fields.scoredBy = 'server'
    }

    // Persist TARA leads independently from email notification delivery.
    let taraLeadSaved = false
    if (parsed.formType === 'tara') {
      try {
        const fields = parsed.fields
        let visitor: Awaited<ReturnType<typeof upsertTaraVisitor>>['visitor'] | undefined
        if (fields.analyticsConsent === 'granted') {
          try {
            const visitorResult = await upsertTaraVisitor(req, fields.current_page || fields.landing_page, fields.analyticsSessionId)
            visitor = visitorResult.visitor
          } catch (visitorError) {
            console.error('[tara-lead] optional visitor attribution failed', visitorError instanceof Error ? visitorError.message : 'unknown')
          }
        }
        const lead = await prisma.taraLead.create({
          data: {
            visitorId: visitor?.id,
            name: fields.name || fields.fullName || 'New buyer',
            email: fields.email.toLowerCase(),
            mobile: fields.mobile,
            country: fields.country,
            location: fields.location || undefined,
            buyerType: fields.buyerType || undefined,
            company: fields.company || undefined,
            product: fields.product || undefined,
            dimensions: fields.dimensions || undefined,
            quantity: fields.quantity || undefined,
            destination: fields.destination || undefined,
            timeline: fields.timeline || undefined,
            sampleRequirement: fields.sampleRequirement || undefined,
            inquiryType: fields.inquiryType || undefined,
            question: fields.question?.slice(0, 1000) || undefined,
            conversationSummary: fields.conversationSummary?.slice(0, 6000) || undefined,
            leadScore: Number(fields.leadScore) || 0,
            leadTemperature: fields.leadTemperature || undefined,
            attribution: { landing_page: fields.landing_page || null, current_page: fields.current_page || null, referrer: fields.referrer || null, utm_source: fields.utm_source || null, utm_medium: fields.utm_medium || null, utm_campaign: fields.utm_campaign || null, utm_content: fields.utm_content || null, utm_term: fields.utm_term || null },
          },
        })
        taraLeadSaved = true
        if (visitor) {
          try {
            await prisma.taraEvent.create({ data: { visitorId: visitor.id, type: 'lead_submitted', category: fields.product || undefined, metadata: { leadId: lead.id, leadTemperature: fields.leadTemperature || 'nurture' } } })
          } catch (eventError) {
            console.error('[tara-lead] activity event save failed', eventError instanceof Error ? eventError.message : 'unknown')
          }
        }
      } catch (error) {
        console.error('[tara-lead] database save failed', error instanceof Error ? error.message : 'unknown')
        if (process.env.NODE_ENV === 'production') return NextResponse.json({ ok: false, error: 'We could not securely save your enquiry. Please try again or email our team.' }, { status: 503 })
      }
    }
    // Outside Production the form still validates and answers normally, but no email of any kind is sent.
    if (!enquiryEmailEnabled()) {
      console.info('[enquiry] accepted; email suppressed outside Production', { formType: parsed.formType })
      return NextResponse.json({ ok: true, emailSuppressed: true, leadSaved: taraLeadSaved })
    }

    let delivery: Awaited<ReturnType<typeof sendEnquiryEmail>>
    try {
      delivery = await sendEnquiryEmail(parsed)
    } catch (error) {
      console.error('[enquiry] email notification failed', error instanceof Error ? error.message : 'unknown')
      if (parsed.formType === 'tara' && taraLeadSaved) return NextResponse.json({ ok: true, leadSaved: true, notificationStatus: 'failed' })
      throw error
    }

    if (delivery.internal.status !== 'sent') {
      console.error('[enquiry] internal email failed', delivery.internal)
      if (parsed.formType === 'tara' && taraLeadSaved) return NextResponse.json({ ok: true, leadSaved: true, notificationStatus: 'failed' })
      return NextResponse.json({ ok: false, error: ENQUIRY_SUBMIT_ERROR }, { status: 500 })
    }

    console.info('[enquiry] delivery report', {
      ip,
      internal: delivery.internal,
      acknowledgement: delivery.acknowledgement,
    })

    return NextResponse.json({
      ok: true,
      emailDelivery: process.env.NODE_ENV === 'development' ? delivery : undefined,
      leadSaved: taraLeadSaved,
    })
  } catch (err) {
    console.error('[enquiry]', err)
    return NextResponse.json({ ok: false, error: ENQUIRY_SUBMIT_ERROR }, { status: 500 })
  }
}
