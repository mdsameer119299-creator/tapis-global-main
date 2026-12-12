import { getCraftTrackBaseUrl } from './base-url'
import { sendCraftTrackEmail } from './resend-email'

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

type StagePublishedEmailInput = {
  journey: {
    orderNumber: string
    customerEmail: string
    customerName: string
  }
  stageName: string
}

/** Branded customer notification when a production order moves to a published stage. */
export async function sendStagePublishedEmail(input: StagePublishedEmailInput): Promise<void> {
  const dashboardUrl = `${getCraftTrackBaseUrl()}/crafttrack/dashboard/${encodeURIComponent(input.journey.orderNumber)}`
  const safeUrl = escapeHtml(dashboardUrl)
  const subject = 'Your CraftTrack™ order has moved to a new stage'
  const message = `Your order has moved to ${input.stageName}. The latest progress update and any newly published photographs are ready to view in CraftTrack.`
  const html = `
<!DOCTYPE html><html><body style="margin:0;padding:0;background:#F8F4EE;font-family:Georgia,'Times New Roman',serif;color:#1A1310;">
<div style="max-width:560px;margin:0 auto;padding:32px 18px;">
  <div style="background:#fff;border:1px solid #E0D3BC;">
    <div style="background:#1A1310;padding:26px;text-align:center;">
      <div style="font-size:20px;letter-spacing:1px;color:#C09B4A;">TAPIS GLOBAL</div>
      <div style="font-size:11px;letter-spacing:3px;color:#EDD99A;margin-top:5px;">CRAFTTRACK&trade;</div>
    </div>
    <div style="padding:34px 30px;">
      <p style="font-size:15px;line-height:1.7;margin:0 0 18px;">Dear ${escapeHtml(input.journey.customerName)},</p>
      <p style="font-size:12px;letter-spacing:.3px;color:#8A7362;margin:0 0 10px;">Order ${escapeHtml(input.journey.orderNumber)}</p>
      <h1 style="font-size:25px;font-weight:normal;line-height:1.3;margin:0 0 18px;">${escapeHtml(input.stageName)}</h1>
      <p style="font-size:15px;line-height:1.8;color:#5B4A3D;margin:0;">${escapeHtml(message)}</p>
      <p style="text-align:center;margin:30px 0 12px;"><a href="${safeUrl}" style="display:inline-block;background:#1A1310;color:#EDD99A;padding:14px 28px;text-decoration:none;font-size:14px;">View your CraftTrack&trade;</a></p>
      <p style="font-size:12px;line-height:1.7;color:#8A7362;margin:18px 0 0;">You can sign in any time to follow your order milestones, updates and photographs.</p>
    </div>
    <div style="border-top:1px solid #E0D3BC;padding:24px 22px 22px;background:#FBF8F3;text-align:center;color:#1A1310;"><div style="font-size:14px;font-weight:700;letter-spacing:.45px;line-height:1.5;color:#2A1D16;">TAPIS GLOBAL INTERNATIONAL PVT LTD</div><div style="margin-top:7px;"><a href="https://www.tapisglobalinternational.com" style="color:#80601F;text-decoration:none;font-size:13px;font-weight:600;letter-spacing:.25px;line-height:1.7;">www.tapisglobalinternational.com</a></div><div style="margin-top:6px;font-size:11px;font-weight:600;letter-spacing:1.6px;color:#8A7659;line-height:1.6;">CRAFTTRACK&trade;</div></div>
  </div>
</div></body></html>`
  const text = `${input.journey.orderNumber} — ${input.stageName}\n\nDear ${input.journey.customerName},\n\n${message}\n\nView your CraftTrack™ order: ${dashboardUrl}\n\nTAPIS GLOBAL INTERNATIONAL PVT LTD\nwww.tapisglobalinternational.com\nCraftTrack™`
  await sendCraftTrackEmail({ to: input.journey.customerEmail, subject, text, html })
}

type PasswordSetupEmailInput = {
  customerName: string
  customerEmail: string
  link: string
  /** Changes the copy from "set up your login" to "reset your password" —
   * same link, same token, just honest about which situation the
   * recipient is in. */
  hasPassword: boolean
}

/** Sent only when an admin clicks "Send login setup link" / "Send password
 * reset link" on a customer record — never automatic. Same
 * send-after-commit-and-swallow-on-failure discipline as
 * sendStagePublishedEmail: the caller (the admin API route) reports the
 * failure back to the admin directly, since this one has no DB write to
 * protect from a slow mail provider in the first place. */
export async function sendPasswordSetupEmail(input: PasswordSetupEmailInput): Promise<void> {
  const action = input.hasPassword ? 'Reset your CraftTrack™ password' : 'Set up your CraftTrack™ account'
  const subject = input.hasPassword ? 'Reset your CraftTrack™ password' : 'Set up your CraftTrack™ account'
  const bodyCopy = input.hasPassword
    ? 'Use the link below to set a new password for your CraftTrack™ account.'
    : 'Use the link below to set up a password and access your CraftTrack™ account — you’ll be able to follow your order’s progress any time.'

  const html = `
<!DOCTYPE html>
<html>
<body style="margin:0;padding:0;font-family:Georgia,'Times New Roman',serif;background:#F8F4EE;">
  <div style="max-width:480px;margin:0 auto;padding:32px 20px;">
    <div style="background:#fff;border:1px solid #E0D3BC;">
      <div style="background:#1A1310;padding:24px;text-align:center;">
        <div style="font-size:20px;letter-spacing:1px;color:#C09B4A;">TAPIS GLOBAL</div><div style="font-size:11px;letter-spacing:3px;color:#EDD99A;margin-top:5px;">CRAFTTRACK&trade;</div>
      </div>
      <div style="padding:28px;text-align:center;">
        <p style="margin:0 0 24px;font-size:15px;line-height:1.7;color:#3A2A20;">
          Dear ${escapeHtml(input.customerName)}, ${escapeHtml(bodyCopy)}
        </p>
        <a href="${input.link}" style="display:inline-block;background:#1A1310;color:#EDD99A;padding:12px 28px;text-decoration:none;font-size:14px;">${escapeHtml(action)}</a>
        <p style="margin:24px 0 0;font-size:12px;color:#8A7362;">This link expires in 24 hours. If you didn't request this, you can ignore this email.</p>
      </div>
      <div style="border-top:1px solid #E0D3BC;padding:24px 22px 22px;background:#FBF8F3;text-align:center;color:#1A1310;"><div style="font-size:14px;font-weight:700;letter-spacing:.45px;line-height:1.5;color:#2A1D16;">TAPIS GLOBAL INTERNATIONAL PVT LTD</div><div style="margin-top:7px;"><a href="https://www.tapisglobalinternational.com" style="color:#80601F;text-decoration:none;font-size:13px;font-weight:600;letter-spacing:.25px;line-height:1.7;">www.tapisglobalinternational.com</a></div><div style="margin-top:6px;font-size:11px;font-weight:600;letter-spacing:1.6px;color:#8A7659;line-height:1.6;">CRAFTTRACK&trade;</div></div>
    </div>
  </div>
</body>
</html>`

  const text = `${action}\n\nDear ${input.customerName}, ${bodyCopy}\n\n${input.link}\n\nThis link expires in 24 hours. If you didn't request this, you can ignore this email.`

  // Sent via Resend from notifications@tapisglobalinternational.com (SPF/DKIM
  // aligned with the domain's DMARC policy) — not Gmail SMTP, whose
  // gmail.com sender was landing these invitations in spam.
  await sendCraftTrackEmail({
    to: input.customerEmail,
    subject,
    text,
    html,
  })
}


type WelcomeEmailInput = {
  customerName: string
  customerEmail: string
  setupUrl: string
  sampleNumber?: string
  resent?: boolean
}

export async function sendWelcomeEmail(input: WelcomeEmailInput): Promise<void> {
  const name = escapeHtml(input.customerName)
  const url = escapeHtml(input.setupUrl)
  const subject = input.resent
    ? `Your CraftTrack welcome link has been resent — ${input.sampleNumber ?? 'TAPIS GLOBAL'}`
    : `Welcome to TAPIS GLOBAL CraftTrack™${input.sampleNumber ? ` — ${input.sampleNumber}` : ''}`
  const text = `Dear ${input.customerName},

Welcome to TAPIS GLOBAL CraftTrack™ — your private window into the making of your order.

Follow production milestones, dated updates, photographs and dispatch information as they become available.

Activate your CraftTrack™ account: ${input.setupUrl}

This secure one-time link expires in 24 hours. If you were not expecting this email, you can ignore it or contact TAPIS GLOBAL.`
  const html = `
<!DOCTYPE html><html><body style="margin:0;padding:0;background:#F8F4EE;font-family:Georgia,'Times New Roman',serif;color:#1A1310;">
<div style="max-width:560px;margin:0 auto;padding:32px 18px;">
  <div style="background:#fff;border:1px solid #E0D3BC;">
    <div style="background:#1A1310;padding:26px;text-align:center;">
      <div style="font-size:20px;letter-spacing:1px;color:#C09B4A;">TAPIS GLOBAL</div>
      <div style="font-size:11px;letter-spacing:3px;color:#EDD99A;margin-top:5px;">CRAFTTRACK&trade;</div>
    </div>
    <div style="padding:34px 30px;">
      <p style="font-size:15px;line-height:1.7;">Dear ${name},</p>
      <h1 style="font-size:25px;font-weight:normal;line-height:1.25;">Your order has a story. Follow every step.</h1>
      <p style="font-size:15px;line-height:1.8;color:#5B4A3D;">Welcome to CraftTrack&trade;, your private window into the making of your TAPIS GLOBAL order. Follow production milestones, dated updates, photographs and dispatch information as they become available.</p>
      <p style="text-align:center;margin:30px 0;"><a href="${url}" style="display:inline-block;background:#1A1310;color:#EDD99A;padding:14px 28px;text-decoration:none;font-size:14px;">Activate your CraftTrack&trade; account</a></p>
      <p style="font-size:12px;line-height:1.7;color:#8A7362;">This secure one-time link expires in 24 hours. If you were not expecting this email, you can ignore it or contact TAPIS GLOBAL.</p>
    </div>
    <div style="border-top:1px solid #E0D3BC;padding:24px 22px 22px;background:#FBF8F3;text-align:center;color:#1A1310;"><div style="font-size:14px;font-weight:700;letter-spacing:.45px;line-height:1.5;color:#2A1D16;">TAPIS GLOBAL INTERNATIONAL PVT LTD</div><div style="margin-top:7px;"><a href="https://www.tapisglobalinternational.com" style="color:#80601F;text-decoration:none;font-size:13px;font-weight:600;letter-spacing:.25px;line-height:1.7;">www.tapisglobalinternational.com</a></div><div style="margin-top:6px;font-size:11px;font-weight:600;letter-spacing:1.6px;color:#8A7659;line-height:1.6;">CRAFTTRACK&trade;</div></div>
  </div>
</div></body></html>`
  await sendCraftTrackEmail({ to: input.customerEmail, subject, text, html })
}

type OrderSummaryEmailInput = {
  customerName: string
  customerEmail: string
  orderNumber: string
  productName: string
  category: string | null
  size: string | null
  quantity: number
  material: string | null
  colour: string | null
  designReference: string | null
  specificationNotes: string | null
}

export async function sendOrderSummaryEmail(input: OrderSummaryEmailInput): Promise<void> {
  const dashboardUrl = `${getCraftTrackBaseUrl()}/crafttrack/dashboard/${encodeURIComponent(input.orderNumber)}`
  const rows: Array<[string, string | null]> = [
    ['Product', input.productName],
    ['Category', input.category],
    ['Size / dimensions', input.size],
    ['Quantity', String(input.quantity)],
    ['Material / fibre', input.material],
    ['Colour', input.colour],
    ['Design reference', input.designReference],
    ['Additional specifications', input.specificationNotes],
  ]
  const details = rows.filter(([, value]) => value !== null && value !== '').map(([label, value]) =>
    `<tr><td style="padding:10px 12px;border-bottom:1px solid #E8E0D5;color:#8A7362;width:42%;font-size:13px;">${escapeHtml(label)}</td><td style="padding:10px 12px;border-bottom:1px solid #E8E0D5;color:#1A1310;font-size:13px;">${escapeHtml(value ?? '')}</td></tr>`,
  ).join('')
  const subject = `Your TAPIS GLOBAL order details — ${input.orderNumber}`
  const text = [
    `Dear ${input.customerName},`,
    '',
    'Thank you for choosing TAPIS GLOBAL. Here is the specification summary recorded for your order.',
    `Order number: ${input.orderNumber}`,
    ...rows.filter(([, value]) => value !== null && value !== '').map(([label, value]) => `${label}: ${value}`),
    '',
    `Follow your order: ${dashboardUrl}`,
    '',
    'If any specification needs correction, please contact our team.',
  ].join('\n')
  const html = `
<!DOCTYPE html><html><body style="margin:0;padding:0;background:#F8F4EE;font-family:Georgia,'Times New Roman',serif;color:#1A1310;">
<div style="max-width:560px;margin:0 auto;padding:32px 18px;">
  <div style="background:#fff;border:1px solid #E0D3BC;">
    <div style="background:#1A1310;padding:24px;text-align:center;"><div style="font-size:19px;color:#C09B4A;">TAPIS GLOBAL</div><div style="font-size:11px;letter-spacing:3px;color:#EDD99A;margin-top:5px;">CRAFTTRACK&trade;</div></div>
    <div style="padding:30px;">
      <p style="font-size:14px;line-height:1.7;">Dear ${escapeHtml(input.customerName)},</p>
      <h1 style="font-size:23px;font-weight:normal;margin:0 0 8px;">Your order details</h1>
      <p style="font-size:12px;color:#8A7362;margin:0 0 20px;">Order ${escapeHtml(input.orderNumber)}</p>
      <p style="font-size:14px;line-height:1.7;color:#5B4A3D;">Thank you for choosing TAPIS GLOBAL. Please review the specifications recorded for your piece below.</p>
      <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;background:#FCFAF7;">${details}</table>
      <p style="text-align:center;margin:28px 0;"><a href="${escapeHtml(dashboardUrl)}" style="display:inline-block;background:#1A1310;color:#EDD99A;padding:13px 26px;text-decoration:none;font-size:14px;">View your CraftTrack order</a></p>
      <p style="font-size:12px;line-height:1.7;color:#8A7362;">Please contact our team if any detail needs correction. Only the specifications listed above have been recorded; fields not supplied are intentionally omitted.</p>
    </div>
    <div style="border-top:1px solid #E0D3BC;padding:24px 22px 22px;background:#FBF8F3;text-align:center;color:#1A1310;"><div style="font-size:14px;font-weight:700;letter-spacing:.45px;line-height:1.5;color:#2A1D16;">TAPIS GLOBAL INTERNATIONAL PVT LTD</div><div style="margin-top:7px;"><a href="https://www.tapisglobalinternational.com" style="color:#80601F;text-decoration:none;font-size:13px;font-weight:600;letter-spacing:.25px;line-height:1.7;">www.tapisglobalinternational.com</a></div><div style="margin-top:6px;font-size:11px;font-weight:600;letter-spacing:1.6px;color:#8A7659;line-height:1.6;">CRAFTTRACK&trade;</div></div>
  </div>
</div></body></html>`
  await sendCraftTrackEmail({ to: input.customerEmail, subject, text, html })
}


type ProductionUpdateEmailInput = {
  customerName: string
  customerEmail: string
  orderNumber: string
  stageName: string
  title: string
  body: string
  occurredAt: Date
  nextMilestone: string | null
  estimatedAt: Date | null
}

export async function sendProductionUpdateEmail(input: ProductionUpdateEmailInput): Promise<void> {
  const dashboardUrl = `${getCraftTrackBaseUrl()}/crafttrack/dashboard/${encodeURIComponent(input.orderNumber)}`
  const date = input.occurredAt.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })
  const estimate = input.estimatedAt
    ? input.estimatedAt.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })
    : null
  const subject = `Production update for ${input.orderNumber} — ${input.title}`
  const text = [
    `Dear ${input.customerName},`,
    '',
    'There is a new update on your TAPIS GLOBAL CraftTrack journey.',
    `Order: ${input.orderNumber}`,
    `Stage: ${input.stageName}`,
    `Update: ${input.title}`,
    `Work date: ${date}`,
    '',
    input.body,
    input.nextMilestone ? `Next milestone: ${input.nextMilestone}` : '',
    estimate ? `Estimated date (subject to change): ${estimate}` : '',
    '',
    `View your progress and photographs: ${dashboardUrl}`,
  ].filter(Boolean).join('\n')
  const html = `
<!DOCTYPE html><html><body style="margin:0;padding:0;background:#F8F4EE;font-family:Georgia,'Times New Roman',serif;color:#1A1310;">
<div style="max-width:560px;margin:0 auto;padding:32px 18px;">
  <div style="background:#fff;border:1px solid #E0D3BC;">
    <div style="background:#1A1310;padding:24px;text-align:center;"><div style="font-size:19px;color:#C09B4A;">TAPIS GLOBAL</div><div style="font-size:11px;letter-spacing:3px;color:#EDD99A;margin-top:5px;">CRAFTTRACK&trade;</div></div>
    <div style="padding:30px;">
      <p style="font-size:14px;line-height:1.7;">Dear ${escapeHtml(input.customerName)},</p>
      <p style="font-size:12px;color:#8A7362;">Order ${escapeHtml(input.orderNumber)} · ${escapeHtml(input.stageName)} · Work date: ${escapeHtml(date)}</p>
      <h1 style="font-size:24px;font-weight:normal;line-height:1.3;">${escapeHtml(input.title)}</h1>
      <p style="font-size:15px;line-height:1.8;color:#5B4A3D;">${escapeHtml(input.body).replace(/\n/g, '<br/>')}</p>
      ${input.nextMilestone ? `<p style="font-size:13px;line-height:1.7;color:#5B4A3D;"><strong>Next milestone:</strong> ${escapeHtml(input.nextMilestone)}</p>` : ''}
      ${estimate ? `<p style="font-size:12px;color:#8A7362;">Estimated date (subject to change): ${escapeHtml(estimate)}</p>` : ''}
      <p style="text-align:center;margin:28px 0;"><a href="${escapeHtml(dashboardUrl)}" style="display:inline-block;background:#1A1310;color:#EDD99A;padding:13px 26px;text-decoration:none;font-size:14px;">View your progress and photographs</a></p>
    </div>
    <div style="border-top:1px solid #E0D3BC;padding:24px 22px 22px;background:#FBF8F3;text-align:center;color:#1A1310;"><div style="font-size:14px;font-weight:700;letter-spacing:.45px;line-height:1.5;color:#2A1D16;">TAPIS GLOBAL INTERNATIONAL PVT LTD</div><div style="margin-top:7px;"><a href="https://www.tapisglobalinternational.com" style="color:#80601F;text-decoration:none;font-size:13px;font-weight:600;letter-spacing:.25px;line-height:1.7;">www.tapisglobalinternational.com</a></div><div style="margin-top:6px;font-size:11px;font-weight:600;letter-spacing:1.6px;color:#8A7659;line-height:1.6;">CRAFTTRACK&trade;</div></div>
  </div>
</div></body></html>`
  await sendCraftTrackEmail({ to: input.customerEmail, subject, text, html })
}
