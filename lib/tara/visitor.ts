import { prisma } from '@/lib/prisma'
import { isValidSid, newSessionId } from '@/lib/tara/guard'

function readCookie(header: string | null, name: string): string | undefined {
  if (!header) return undefined
  for (const part of header.split(';')) {
    const index = part.indexOf('=')
    if (index < 1 || part.slice(0, index).trim() !== name) continue
    try { return decodeURIComponent(part.slice(index + 1).trim()) } catch { return undefined }
  }
  return undefined
}

function headerValue(request: Request, key: string): string | undefined {
  const value = request.headers.get(key)?.trim()
  if (!value) return undefined
  try { return decodeURIComponent(value).replace(/[\x00-\x1f]/g, '').slice(0, 120) } catch { return value.replace(/[\x00-\x1f]/g, '').slice(0, 120) }
}

function safePagePath(value: string | undefined): string | undefined {
  if (!value || !value.startsWith('/')) return undefined
  return value.split(/[?#]/)[0].replace(/[^a-zA-Z0-9_./-]/g, '').slice(0, 300) || '/'
}

function safeReferrer(request: Request): string | undefined {
  const raw = request.headers.get('referer')
  if (!raw) return undefined
  try {
    const url = new URL(raw)
    return (url.hostname + url.pathname).slice(0, 300)
  } catch { return undefined }
}

export async function upsertTaraVisitor(request: Request, pagePath?: string, requestedSessionId?: string) {
  const existing = readCookie(request.headers.get('cookie'), 'tara_sid')
  const sessionId = isValidSid(requestedSessionId) ? requestedSessionId : (isValidSid(existing) ? existing : newSessionId())
  const userAgent = request.headers.get('user-agent') || ''
  const device = /tablet|ipad/i.test(userAgent) ? 'tablet' : /mobile|android|iphone/i.test(userAgent) ? 'mobile' : 'desktop'
  const country = headerValue(request, 'x-vercel-ip-country')
  const region = headerValue(request, 'x-vercel-ip-country-region')
  const city = headerValue(request, 'x-vercel-ip-city')
  const path = safePagePath(pagePath)

  const visitor = await prisma.taraVisitor.upsert({
    where: { sessionId },
    create: {
      sessionId,
      country,
      region,
      city,
      device,
      landingPage: path,
      referrer: safeReferrer(request),
    },
    update: {
      lastSeenAt: new Date(),
      country: country || undefined,
      region: region || undefined,
      city: city || undefined,
      device,
    },
  })

  return { visitor, sessionId, isNewSession: !isValidSid(existing) }
}

export function taraSessionCookie(sessionId: string) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : ''
  return `tara_sid=${encodeURIComponent(sessionId)}; Path=/; Max-Age=2592000; HttpOnly; SameSite=Lax${secure}`
}
