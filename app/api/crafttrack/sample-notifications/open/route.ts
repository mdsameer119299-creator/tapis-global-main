import { after } from 'next/server'
import { prisma } from '@/lib/prisma'
import { verifySampleEmailTrackingToken } from '@/lib/crafttrack/sample-email-tracking'
import { deliverOpenNotices, queueOpenNotices, recordEmailOpen, type OpenDb } from '@/lib/crafttrack/email-open'
import { adminSampleUrl, sendEmailOpenDetectedAdminEmail } from '@/lib/crafttrack/samples/sample-emails'
import { getCraftTrackBaseUrl } from '@/lib/crafttrack/base-url'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const PIXEL = Buffer.from('R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=', 'base64')

const adminUrlFor = (kind: 'sample' | 'production', ownerId: string) =>
  kind === 'production' ? `${getCraftTrackBaseUrl()}/admin/crafttrack/journeys/${encodeURIComponent(ownerId)}` : adminSampleUrl(ownerId)

/** Open pixel. Always answers with the same 1x1 GIF (a bad, expired or unknown token reveals nothing). A valid token
 * records an "open detected" against exactly one notification and tells each admin once. */
export async function GET(request: Request) {
  const token = new URL(request.url).searchParams.get('token') ?? ''
  const payload = verifySampleEmailTrackingToken(token)
  if (payload?.action === 'open') {
    const db = prisma as unknown as OpenDb
    const result = await recordEmailOpen(db, { notificationId: payload.notificationId, kind: payload.kind })
    if (result.notifiable) {
      // After the response has been sent: the mail client never waits for an admin email. Every request also retries any
      // delivery that failed earlier for this same email (delivery rows are per admin; sent ones are never repeated).
      after(async () => {
        const input = { notificationId: payload.notificationId, kind: payload.kind }
        if (result.needsQueue) await queueOpenNotices(db, input)
        await deliverOpenNotices(db, input, { send: sendEmailOpenDetectedAdminEmail, adminUrlFor })
      })
    }
  }
  return new Response(PIXEL, {
    status: 200,
    headers: {
      'Content-Type': 'image/gif',
      'Content-Length': String(PIXEL.length),
      'Cache-Control': 'no-store, no-cache, must-revalidate, private',
      Pragma: 'no-cache',
    },
  })
}
