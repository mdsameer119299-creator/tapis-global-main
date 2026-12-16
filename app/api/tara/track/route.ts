import { NextResponse } from 'next/server'
import { upsertTaraVisitor, taraSessionCookie } from '@/lib/tara/visitor'

export const runtime = 'nodejs'

const ALLOWED_EVENTS = new Set([
  'widget_open',
  'widget_close',
  'message_sent',
  'conversation_started',
  'buyer_type_detected',
  'product_interest',
  'destination_detected',
  'lead_form_opened',
  'lead_offer_shown',
  'lead_form_submitted',
])

function safeMetadata(input: unknown): Record<string, string | number | boolean> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {}
  const out: Record<string, string | number | boolean> = {}
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (!['reason', 'buyer_type', 'category', 'destination', 'source'].includes(key)) continue
    if (typeof value !== 'string' || value.length > 100) continue
    const digits = value.split('').filter((character) => character >= '0' && character <= '9').length
    const emailLike = value.includes('@') && (value.split('@')[1] || '').includes('.')
    if (emailLike || digits >= 8) continue
    out[key] = value.split('').filter((character) => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127).join('')
  }
  return out
}
export async function POST(request: Request) {
  try {
    const declared = Number(request.headers.get('content-length') || 0)
    if (declared > 4096) return NextResponse.json({ ok: false }, { status: 413 })
    const raw = await request.text()
    if (Buffer.byteLength(raw) > 4096) return NextResponse.json({ ok: false }, { status: 413 })
    const body = JSON.parse(raw) as { type?: string; pagePath?: string; metadata?: unknown; analyticsConsent?: string; sessionId?: string }
    if (body?.analyticsConsent !== 'granted') return NextResponse.json({ ok: true, skipped: 'consent_not_granted' })
    if (!body?.type || !ALLOWED_EVENTS.has(body.type)) {
      return NextResponse.json({ ok: false, error: 'Invalid activity event.' }, { status: 400 })
    }

    const { visitor, sessionId } = await upsertTaraVisitor(request, body.pagePath, body.sessionId)
    const metadata = safeMetadata(body.metadata)
    await prismaEvent(visitor.id, body.type, body.pagePath, metadata)

    const response = NextResponse.json({ ok: true })
    response.headers.append('Set-Cookie', taraSessionCookie(sessionId))
    return response
  } catch (error) {
    console.error('[tara-track] activity capture failed', error instanceof Error ? error.message : 'unknown')
    return NextResponse.json({ ok: false }, { status: 503 })
  }
}

async function prismaEvent(visitorId: string, type: string, pagePath: string | undefined, metadata: Record<string, string | number | boolean>) {
  const { prisma } = await import('@/lib/prisma')
  const safePath = typeof pagePath === 'string' && pagePath.startsWith('/') ? pagePath.split(/[?#]/)[0].slice(0, 300) : undefined
  await prisma.taraEvent.create({
    data: {
      visitorId,
      type,
      pagePath: safePath,
      category: typeof metadata.category === 'string' ? metadata.category : undefined,
      metadata: Object.keys(metadata).length ? metadata : undefined,
    },
  })
}
