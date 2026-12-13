import { AsyncLocalStorage } from 'node:async_hooks'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { getCraftTrackBaseUrl } from './base-url'

type TrackingContext = { notificationId: string }
type TrackingPayload = { notificationId: string; action: 'open' | 'click'; target?: string }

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

function makeToken(payload: TrackingPayload): string {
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
    const payload = JSON.parse(decode(raw)) as TrackingPayload & { exp?: number }
    if (!payload.notificationId || !['open', 'click'].includes(payload.action) || !payload.exp || payload.exp < Date.now()) return null
    if (payload.action === 'click') {
      if (!payload.target) return null
      const target = new URL(payload.target)
      if (target.protocol !== 'https:' || target.username || target.password) return null
    }
    return payload
  } catch {
    return null
  }
}

export function runWithSampleEmailTracking<T>(notificationId: string, send: () => Promise<T>): Promise<T> {
  return context.run({ notificationId }, send)
}

/** Adds signed, notification-specific open pixels and click redirects to HTML and text email. */
export function instrumentSampleEmail<T extends { html: string; text: string }>(email: T): T {
  const active = context.getStore()
  // Tracking is best-effort: a missing secret must never turn a notification delivery into a failure.
  if (!active || !process.env.CRAFTTRACK_SESSION_SECRET || process.env.CRAFTTRACK_SESSION_SECRET.length < 32) return email
  const base = getCraftTrackBaseUrl()
  const openToken = makeToken({ notificationId: active.notificationId, action: 'open' })
  const openUrl = `${base}/api/crafttrack/sample-notifications/open?token=${encodeURIComponent(openToken)}`
  const clickUrl = (raw: string) => {
    const target = raw.replace(/&amp;/g, '&')
    let parsed: URL
    try { parsed = new URL(target) } catch { return raw }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return raw
    const token = makeToken({ notificationId: active.notificationId, action: 'click', target: parsed.toString() })
    return `${base}/api/crafttrack/sample-notifications/click?token=${encodeURIComponent(token)}`
  }
  const html = email.html
    .replace(/href="(https:\/\/[^"]+)"/gi, (_match, href: string) => `href="${clickUrl(href)}"`)
    .replace(/<\/body>/i, `<img src="${openUrl}" width="1" height="1" alt="" style="display:none!important;width:1px;height:1px;border:0" /><\/body>`)
  const text = email.text.replace(/https:\/\/[^\s<>]+/gi, (url) => {
    const punctuation = url.match(/[),.]+$/)?.[0] ?? ''
    return clickUrl(punctuation ? url.slice(0, -punctuation.length) : url) + punctuation
  })
  return { ...email, html, text }
}
