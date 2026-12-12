import { sendCraftTrackEmail } from './resend-email'

type ResetEmailInput = { to: string; resetUrl: string }

const SUBJECT = 'Reset your CraftTrack admin password'

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function buildEmail(resetUrl: string) {
  const safeUrl = escapeHtml(resetUrl)
  const text = [
    'A password reset was requested for your CraftTrack admin account.',
    '',
    'Use this one-time link within 30 minutes:',
    resetUrl,
    '',
    'If you did not request this, you can ignore this email.',
    '',
    'TAPIS GLOBAL INTERNATIONAL PVT LTD',
    'www.tapisglobalinternational.com',
    'CraftTrack™',
  ].join('\n')

  const html = `
<!DOCTYPE html>
<html>
<body style="margin:0;padding:0;background:#F8F4EE;font-family:Georgia,'Times New Roman',serif;color:#1A1310;">
  <div style="max-width:560px;margin:0 auto;padding:32px 18px;">
    <div style="background:#fff;border:1px solid #E0D3BC;">
      <div style="background:#1A1310;padding:26px;text-align:center;">
        <div style="font-size:20px;letter-spacing:1px;color:#C09B4A;">TAPIS GLOBAL</div>
        <div style="font-size:11px;letter-spacing:3px;color:#EDD99A;margin-top:5px;">CRAFTTRACK&trade;</div>
      </div>
      <div style="padding:34px 30px;">
        <p style="font-size:15px;line-height:1.7;margin:0 0 18px;color:#3A2A20;">A password reset was requested for your CraftTrack admin account.</p>
        <h1 style="font-size:24px;font-weight:normal;line-height:1.3;margin:0 0 18px;color:#1A1310;">Reset your admin password</h1>
        <p style="font-size:15px;line-height:1.8;color:#5B4A3D;margin:0 0 24px;">Use the secure one-time link below to choose a new password for your CraftTrack admin account.</p>
        <p style="text-align:center;margin:28px 0 18px;">
          <a href="${safeUrl}" style="display:inline-block;background:#1A1310;border:1px solid #80601F;color:#EDD99A;padding:15px 30px;text-decoration:none;font-size:14px;font-weight:600;letter-spacing:.2px;">Reset admin password</a>
        </p>
        <p style="font-size:13px;line-height:1.7;color:#765F4D;margin:0 0 12px;">This one-time link expires in 30 minutes.</p>
        <p style="font-size:12px;line-height:1.7;color:#8A7362;margin:0;">If you did not request this, you can safely ignore this email.</p>
      </div>
      <div style="border-top:1px solid #E0D3BC;padding:24px 22px 22px;background:#FBF8F3;text-align:center;color:#1A1310;">
        <div style="font-size:14px;font-weight:700;letter-spacing:.45px;line-height:1.5;color:#2A1D16;">TAPIS GLOBAL INTERNATIONAL PVT LTD</div>
        <div style="margin-top:7px;"><a href="https://www.tapisglobalinternational.com" style="color:#765515;text-decoration:none;font-size:13px;font-weight:600;letter-spacing:.25px;line-height:1.7;">www.tapisglobalinternational.com</a></div>
        <div style="margin-top:6px;font-size:11px;font-weight:600;letter-spacing:1.6px;color:#806B4D;line-height:1.6;">CRAFTTRACK&trade;</div>
      </div>
    </div>
  </div>
</body>
</html>`

  return { text, html }
}

export async function sendAdminPasswordResetEmail({ to, resetUrl }: ResetEmailInput): Promise<void> {
  const { text, html } = buildEmail(resetUrl)
  await sendCraftTrackEmail({ to, subject: SUBJECT, text, html })
}
