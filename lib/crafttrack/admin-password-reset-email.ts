import nodemailer from 'nodemailer'

type ResetEmailInput = { to: string; resetUrl: string }

export async function sendAdminPasswordResetEmail({ to, resetUrl }: ResetEmailInput): Promise<void> {
  const host = process.env.SMTP_HOST
  const port = Number(process.env.SMTP_PORT || 587)
  const user = process.env.SMTP_USER
  const pass = process.env.SMTP_PASS
  const from = process.env.SMTP_FROM || user
  const fromName = process.env.SMTP_FROM_NAME || 'TAPIS GLOBAL CraftTrack'

  if (!host || !Number.isFinite(port) || !user || !pass || !from) {
    throw new Error('CraftTrack SMTP configuration is incomplete')
  }

  const transporter = nodemailer.createTransport({
    host,
    port,
    secure: process.env.SMTP_SECURE === 'true' || port === 465,
    auth: { user, pass },
  })

  await transporter.sendMail({
    from: { name: fromName, address: from },
    to,
    subject: 'Reset your CraftTrack admin password',
    text: [
      'A password reset was requested for your CraftTrack admin account.',
      '',
      'Use this one-time link within 30 minutes:',
      resetUrl,
      '',
      'If you did not request this, you can ignore this email.',
    ].join('\n'),
    html: `<div style="font-family:Arial,sans-serif;line-height:1.6;color:#222"><h2>CraftTrack admin password reset</h2><p>A password reset was requested for your CraftTrack admin account.</p><p><a href="${resetUrl}" style="display:inline-block;padding:12px 18px;background:#18212b;color:#fff;text-decoration:none">Reset password</a></p><p>This one-time link expires in 30 minutes.</p><p>If you did not request this, you can ignore this email.</p></div>`,
  })
}
