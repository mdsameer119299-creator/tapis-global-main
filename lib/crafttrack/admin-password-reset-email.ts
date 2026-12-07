import { sendCraftTrackEmail } from './resend-email'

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
  const { text, html } = buildEmail(resetUrl)
  await sendCraftTrackEmail({ to, subject: SUBJECT, text, html })
}
