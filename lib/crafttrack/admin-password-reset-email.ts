type ResetEmailInput = { to: string; resetUrl: string }

const SUBJECT = 'Reset your CraftTrack admin password'

function buildEmail(resetUrl: string) {
  const text = [
    'A password reset was requested for your CraftTrack admin account.',
    '',
    'Use this one-time link within 30 minutes:',
    resetUrl,
    '',
    'If you did not request this, you can ignore this email.',
  ].join('\n')

  const html = `<div style="font-family:Arial,sans-serif;line-height:1.6;color:#222"><h2>CraftTrack admin password reset</h2><p>A password reset was requested for your CraftTrack admin account.</p><p><a href="${resetUrl}" style="display:inline-block;padding:12px 18px;background:#18212b;color:#fff;text-decoration:none">Reset password</a></p><p>This one-time link expires in 30 minutes.</p><p>If you did not request this, you can ignore this email.</p></div>`

  return { text, html }
}

export async function sendAdminPasswordResetEmail({ to, resetUrl }: ResetEmailInput): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY
  if (!apiKey) {
    throw new Error('CraftTrack Resend configuration is missing')
  }

  const from = process.env.CRAFTTRACK_EMAIL_FROM || 'TAPIS GLOBAL CraftTrack <notifications@tapisglobalinternational.com>'
  const { text, html } = buildEmail(resetUrl)

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ from, to: [to], subject: SUBJECT, text, html }),
    cache: 'no-store',
  })

  if (!response.ok) {
    // Avoid logging the API response body because it may contain provider details.
    throw new Error(`CraftTrack email provider returned HTTP ${response.status}`)
  }
}
