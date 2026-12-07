// The single Resend integration for CraftTrack transactional email.
// Extracted unchanged from admin-password-reset-email.ts so the admin reset
// email and the client setup/invitation email share one sender, one API key
// (RESEND_API_KEY) and one sender address — not two integrations.

export const DEFAULT_CRAFTTRACK_FROM = 'TAPIS GLOBAL CraftTrack <notifications@tapisglobalinternational.com>'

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
export async function sendCraftTrackEmail({ to, subject, text, html }: CraftTrackEmail): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY
  if (!apiKey) {
    throw new Error('CraftTrack Resend configuration is missing')
  }

  const from = process.env.CRAFTTRACK_EMAIL_FROM || DEFAULT_CRAFTTRACK_FROM

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ from, to: [to], subject, text, html }),
    cache: 'no-store',
  })

  if (!response.ok) {
    // Avoid logging the API response body because it may contain provider details.
    throw new Error(`CraftTrack email provider returned HTTP ${response.status}`)
  }
}
