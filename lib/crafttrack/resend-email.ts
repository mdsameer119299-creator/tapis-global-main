import { instrumentSampleEmail } from './sample-email-tracking'
// The single Resend integration for CraftTrack transactional email.
// Extracted unchanged from admin-password-reset-email.ts so the admin reset
// email and the client setup/invitation email share one sender, one API key
// (RESEND_API_KEY) and one sender address — not two integrations.

export const DEFAULT_CRAFTTRACK_FROM = 'TAPIS GLOBAL CraftTrack <notifications@tapisglobalinternational.com>'

/** Staging/preview safety net. Anywhere VERCEL_ENV is not exactly
 * "production" (Preview, Development, local, unset) CraftTrack email is never
 * delivered to the real recipient: it goes to a non-delivering sink instead
 * (Resend's delivered@resend.dev test address unless CRAFTTRACK_EMAIL_SINK
 * overrides it) and the subject records who it was meant for. Production is
 * unchanged. */
export const DEFAULT_EMAIL_SINK = 'delivered@resend.dev'

export function resolveRecipient(to: string, subject: string, env: NodeJS.ProcessEnv = process.env): { to: string; subject: string } {
  if (env.VERCEL_ENV === 'production') return { to, subject }
  const sink = env.CRAFTTRACK_EMAIL_SINK?.trim() || DEFAULT_EMAIL_SINK
  return { to: sink, subject: `[STAGING → ${to}] ${subject}` }
}

export type CraftTrackEmail = {
  to: string
  subject: string
  text: string
  html: string
}

/** Sends one email through the Resend HTTP API. Throws on missing
 * configuration or a non-2xx response. Error messages deliberately carry
 * only the HTTP status — never the request body (which contains one-time
 * links/tokens) or the provider's response body. */
function escapeEmailHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** Keep the legal company name and website footer comfortably readable in
 * Gmail desktop/mobile while preserving the existing ivory-and-gold design. */
export function applyCraftTrackFooterTypography(html: string): string {
  return html
    .replace(
      /font-size:14px;font-weight:700;letter-spacing:\.45px;line-height:1\.5;color:#2A1D16;/g,
      'font-size:15px;font-weight:700;letter-spacing:.35px;line-height:1.55;color:#2A1D16;',
    )
    .replace(
      /font-size:13px;font-weight:600;letter-spacing:\.25px;line-height:1\.7;/g,
      'font-size:16px;font-weight:700;letter-spacing:.2px;line-height:1.6;',
    )
    .replace(
      /font-size:11px;font-weight:600;letter-spacing:1\.6px;color:#8A7659;line-height:1\.6;/g,
      'font-size:12px;font-weight:700;letter-spacing:1.5px;color:#756044;line-height:1.6;',
    )
}

export async function sendCraftTrackEmail({ to, subject, text, html }: CraftTrackEmail): Promise<void> {
  const tracked = instrumentSampleEmail({ html, text })
  const apiKey = process.env.RESEND_API_KEY
  if (!apiKey) {
    throw new Error('CraftTrack Resend configuration is missing')
  }

  const from = process.env.CRAFTTRACK_EMAIL_FROM || DEFAULT_CRAFTTRACK_FROM
  const target = resolveRecipient(to, subject)

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ from, to: [target.to], subject: target.subject, text: tracked.text, html: applyCraftTrackFooterTypography(tracked.html) }),
    cache: 'no-store',
  })

  if (!response.ok) {
    // Avoid logging the API response body because it may contain provider details.
    throw new Error(`CraftTrack email provider returned HTTP ${response.status}`)
  }
}
