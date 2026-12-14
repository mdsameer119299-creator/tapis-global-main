import { AsyncLocalStorage } from 'node:async_hooks'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { getCraftTrackBaseUrl } from './base-url'

/** 'sample' = crafttrack_sample_notifications (open pixel + click links). 'production' = crafttrack_notifications
 * (open pixel only: production-order emails keep their original links). Tokens issued before this field existed
 * have no kind and are read as 'sample'. */
export type TrackingKind = 'sample' | 'production'
type TrackingContext = { notificationId: string; kind: TrackingKind }
type TrackingPayload = { notificationId: string; action: 'open' | 'click'; target?: string; kind: TrackingKind }
type TokenBody = { notificationId: string; action: 'open' | 'click'; target?: string; kind?: 'production' }

const context = new AsyncLocalStorage<TrackingContext>()
const TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000

function secret(): string {
  const value = process.env.CRAFTTRACK_SESSION_SECRET
  if (!value || value.length < 32) throw new Error('CRAFTTRACK_SESSION_SECRET is not configured securely')
  return value
}

function encode(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64url')
}

function decode(value: string): string {
  return Buffer.from(value, 'base64url').toString('utf8')
}

function sign(payload: string): string {
  return createHmac('sha256', secret()).update(payload).digest('base64url')
}

function makeToken(payload: TokenBody): string {
  const raw = encode(JSON.stringify({ ...payload, exp: Date.now() + TOKEN_TTL_MS }))
  return raw + '.' + sign(raw)
}

export function verifySampleEmailTrackingToken(token: string): TrackingPayload | null {
  try {
    const [raw, signature, extra] = token.split('.')
    if (!raw || !signature || extra) return null
    const expected = Buffer.from(sign(raw))
    const actual = Buffer.from(signature)
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null
    const payload = JSON.parse(decode(raw)) as TokenBody & { exp?: number }
    if (!payload.notificationId || !['open', 'click'].includes(payload.action) || !payload.exp || payload.exp < Date.now()) return null
    if (payload.kind !== undefined && payload.kind !== 'production') return null
    if (payload.kind === 'production' && payload.action !== 'open') return null
    if (payload.action === 'click') {
      if (!payload.target) return null
      const target = new URL(payload.target)
      if (target.protocol !== 'https:' || target.username || target.password) return null
    }
    return { notificationId: payload.notificationId, action: payload.action, target: payload.target, kind: payload.kind === 'production' ? 'production' : 'sample' }
  } catch {
    return null
  }
}

export function runWithSampleEmailTracking<T>(notificationId: string, send: () => Promise<T>, kind: TrackingKind = 'sample'): Promise<T> {
  return context.run({ notificationId, kind }, send)
}

/** Adds a signed, notification-specific open pixel (and, for sample emails only, click redirects) to HTML and text email. */
export function instrumentSampleEmail<T extends { html: string; text: string }>(email: T): T {
  const active = context.getStore()
  // Tracking is best-effort: a missing secret must never turn a notification delivery into a failure.
  if (!active || !process.env.CRAFTTRACK_SESSION_SECRET || process.env.CRAFTTRACK_SESSION_SECRET.length < 32) return email
  const base = getCraftTrackBaseUrl()
  const openToken = makeToken({ notificationId: active.notificationId, action: 'open', ...(active.kind === 'production' ? { kind: 'production' as const } : {}) })
  const openUrl = `${base}/api/crafttrack/sample-notifications/open?token=${encodeURIComponent(openToken)}`
  const clickUrl = (raw: string) => {
    const target = raw.replace(/&amp;/g, '&')
    let parsed: URL
    try { parsed = new URL(target) } catch { return raw }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return raw
    const token = makeToken({ notificationId: active.notificationId, action: 'click', target: parsed.toString() })
    return `${base}/api/crafttrack/sample-notifications/click?token=${encodeURIComponent(token)}`
  }
  const withPixel = (h: string) => h.replace(/<\/body>/i, `<img src="${openUrl}" width="1" height="1" alt="" style="display:none!important;width:1px;height:1px;border:0" /><\/body>`)
  // Production-order emails: open pixel ONLY. Their links, text and delivery stay exactly as they were.
  if (active.kind === 'production') return { ...email, html: withPixel(email.html) }
  const html = withPixel(email.html.replace(/href="(https:\/\/[^"]+)"/gi, (_match, href: string) => `href="${clickUrl(href)}"`))
  const text = email.text.replace(/https:\/\/[^\s<>]+/gi, (url) => {
    const punctuation = url.match(/[),.]+$/)?.[0] ?? ''
    return clickUrl(punctuation ? url.slice(0, -punctuation.length) : url) + punctuation
  })
  return { ...email, html, text }
}
