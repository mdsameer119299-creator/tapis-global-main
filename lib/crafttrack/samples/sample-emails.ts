import { getCraftTrackBaseUrl } from '../base-url'
import { sendCraftTrackEmail } from '../resend-email'
import { SAMPLE_DECISION_LABELS, type SampleDecision } from './constants'

function esc(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** Where customers can get help. Public sales address from the company website. */
export const SAMPLE_HELP_EMAIL = 'sales@tapisglobalinternational.com'

/** "12 Dec 2026" — dates are stored as calendar days, so format in UTC to avoid shifting the day. */
export function formatEmailDate(date: Date): string {
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
}

const LOGIN_NOTE = 'You will be asked to sign in to your CraftTrack™ account first. Use the email address this message was sent to.'
const FOOTER_TEXT = `Questions? Write to us at ${SAMPLE_HELP_EMAIL}.\nTAPIS GLOBAL INTERNATIONAL PVT LTD\nwww.tapisglobalinternational.com\nCraftTrack™`

function layout(heading: string, intro: string, bodyHtml: string, ctaUrl: string, ctaLabel: string, opts: { loginNote?: boolean; footer?: boolean } = {}): string {
  return `<!DOCTYPE html>
<html><body style="margin:0;padding:0;font-family:Georgia,'Times New Roman',serif;background:#F8F4EE;">
  <div style="max-width:560px;margin:0 auto;padding:32px 18px;">
    <div style="background:#fff;border:1px solid #E0D3BC;">
      <div style="background:#1A1310;padding:26px;text-align:center;"><div style="font-family:Georgia,serif;font-size:20px;letter-spacing:1px;color:#C09B4A;">TAPIS GLOBAL</div><div style="font-family:Georgia,serif;font-size:11px;letter-spacing:3px;color:#EDD99A;margin-top:5px;">CRAFTTRACK&trade;</div></div>
      <div style="padding:32px 30px;">
        <p style="margin:0 0 10px;font-size:14px;line-height:1.6;color:#6B5545;">${esc(intro)}</p>
        <h1 style="margin:0 0 16px;font-size:24px;line-height:1.3;font-weight:normal;color:#1A1310;">${esc(heading)}</h1>
        ${bodyHtml}
        <p style="text-align:center;margin:24px 0 0;"><a href="${esc(ctaUrl)}" style="display:inline-block;background:#1A1310;color:#EDD99A;padding:14px 28px;text-decoration:none;font-size:14px;">${esc(ctaLabel)}</a></p>
        ${opts.loginNote ? `<p style="margin:14px 0 0;text-align:center;font-size:12px;line-height:1.6;color:#6B5545;">${esc(LOGIN_NOTE)}</p>` : ''}
      </div>
      ${opts.footer === false ? '' : `<div style="padding:22px 22px 24px;border-top:1px solid #E0D3BC;background:#FBF8F3;text-align:center;color:#2A1D16;">
        <div style="font-size:12px;line-height:1.7;color:#6B5545;">Questions? Write to us at <a href="mailto:${SAMPLE_HELP_EMAIL}" style="color:#765515;text-decoration:none;font-weight:600;">${SAMPLE_HELP_EMAIL}</a>.</div>
        <div style="margin-top:13px;font-size:15px;font-weight:700;letter-spacing:.35px;line-height:1.55;color:#2A1D16;">TAPIS GLOBAL INTERNATIONAL PVT LTD</div>
        <div style="margin-top:6px;"><a href="https://www.tapisglobalinternational.com" style="color:#765515;text-decoration:none;font-size:16px;font-weight:700;letter-spacing:.2px;line-height:1.6;">www.tapisglobalinternational.com</a></div>
        <div style="margin-top:6px;font-size:12px;font-weight:700;letter-spacing:1.5px;color:#6F593A;line-height:1.6;">CRAFTTRACK&trade;</div>
      </div>`}
    </div>
  </div>
</body></html>`
}

const p = (text: string) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.7;color:#3A2A20;">${esc(text)}</p>`

export const customerSampleUrl = (sampleNumber: string) =>
  `${getCraftTrackBaseUrl()}/crafttrack/dashboard/samples/${encodeURIComponent(sampleNumber)}`
export const adminSampleUrl = (sampleId: string) => `${getCraftTrackBaseUrl()}/admin/crafttrack/samples/${encodeURIComponent(sampleId)}`

export const sampleUpdateSubject = (sampleNumber: string, title: string) => `Sample update — ${sampleNumber}: ${title}`
export const sampleDispatchedSubject = (dispatchReference: string) => `Your samples have been dispatched — ${dispatchReference}`
export const sampleEvaluationRequestSubject = (sampleNumber: string) => `Please review your sample — ${sampleNumber}`
export const sampleEvaluationCustomerSubject = (sampleNumber: string, decision: SampleDecision) =>
  decision === 'APPROVED'
    ? `Congratulations — your sample is approved | ${sampleNumber}`
    : `Thank you for reviewing your sample | ${sampleNumber}`
export const sampleEvaluationAdminSubject = (sampleNumber: string) => `Sample evaluation received — ${sampleNumber}`

export async function sendSampleUpdateEmail(input: {
  customerName: string
  customerEmail: string
  sampleNumber: string
  stageLabel: string
  title: string
  body: string
  photoCount: number
}): Promise<void> {
  const url = customerSampleUrl(input.sampleNumber)
  const photos = input.photoCount > 0 ? `\n\n${input.photoCount} new photo${input.photoCount === 1 ? '' : 's'} added.` : ''
  await sendCraftTrackEmail({
    to: input.customerEmail,
    subject: sampleUpdateSubject(input.sampleNumber, input.title),
    text: `${input.sampleNumber}\n${input.stageLabel}\n\n${input.title}\n${input.body}${photos}\n\nView your sample: ${url}\n${LOGIN_NOTE}\n\n${FOOTER_TEXT}`,
    html: layout(
      input.title,
      `Sample ${input.sampleNumber} · ${input.stageLabel}`,
      p(`Dear ${input.customerName},`) + p(input.body) + (input.photoCount > 0 ? p(`${input.photoCount} new photo${input.photoCount === 1 ? '' : 's'} added to your sample.`) : ''),
      url,
      'View your sample',
      { loginNote: true },
    ),
  })
}

export async function sendSampleDispatchedEmail(input: {
  customerName: string
  customerEmail: string
  sampleNumber: string
  dispatchReference: string
  courierName: string
  trackingNumber: string
  trackingUrl?: string | null
  expectedDeliveryAt?: Date | null
  items: Array<{ name: string; quantity: number }>
}): Promise<void> {
  const url = customerSampleUrl(input.sampleNumber)
  const eta = input.expectedDeliveryAt ? `Expected delivery: ${formatEmailDate(input.expectedDeliveryAt)}` : ''
  const lines = input.items.map((i) => `${i.quantity} × ${i.name}`).join('\n')
  await sendCraftTrackEmail({
    to: input.customerEmail,
    subject: sampleDispatchedSubject(input.dispatchReference),
    text: `${input.dispatchReference}\n\nDear ${input.customerName}, part of your sample order ${input.sampleNumber} has been dispatched.\n${lines}\n\nCourier: ${input.courierName}\nTracking number: ${input.trackingNumber}${input.trackingUrl ? `\nTrack your parcel with the courier: ${input.trackingUrl}` : ''}${eta ? `\n${eta}` : ''}\n\nView your sample: ${url}\n${LOGIN_NOTE}\n\n${FOOTER_TEXT}`,
    html: layout(
      'Your samples are on their way',
      `Dispatch ${input.dispatchReference}`,
      p(`Dear ${input.customerName}, part of your sample order ${input.sampleNumber} has been dispatched.`) +
        p(input.items.map((i) => `${i.quantity} × ${i.name}`).join(', ')) +
        p(`Courier: ${input.courierName}`) +
        p(`Tracking number: ${input.trackingNumber}`) +
        (eta ? p(eta) : '') +
        (input.trackingUrl ? `<p style="margin:0 0 14px;font-size:14px;line-height:1.7;color:#3A2A20;">Follow the parcel on the courier&rsquo;s website: <a href="${esc(input.trackingUrl)}" style="color:#896828;">Track your parcel</a></p>` : ''),
      url,
      'View your sample',
      { loginNote: true },
    ),
  })
}

export async function sendSampleEvaluationRequestEmail(input: {
  customerName: string
  customerEmail: string
  sampleNumber: string
  reviewTitle: string
}): Promise<void> {
  const url = customerSampleUrl(input.sampleNumber)
  await sendCraftTrackEmail({
    to: input.customerEmail,
    subject: sampleEvaluationRequestSubject(input.sampleNumber),
    text: `${input.sampleNumber}\n\nDear ${input.customerName}, your samples have been delivered. Please review them and tell us whether you approve.\n\nShare your ${input.reviewTitle.toLowerCase()}: ${url}\n${LOGIN_NOTE}\n\n${FOOTER_TEXT}`,
    html: layout(
      'Please review your sample',
      `Sample ${input.sampleNumber}`,
      p(`Dear ${input.customerName}, your samples have been delivered.`) + p('Please review it and let us know whether you approve.'),
      url,
      `Share your ${input.reviewTitle.toLowerCase()}`,
      { loginNote: true },
    ),
  })
}

export async function sendSampleEvaluationAdminEmail(input: {
  adminEmail: string
  sampleId: string
  sampleNumber: string
  customerName: string
  decision: SampleDecision
  rating?: number | null
}): Promise<void> {
  const url = adminSampleUrl(input.sampleId)
  const label = SAMPLE_DECISION_LABELS[input.decision]
  const stars = input.rating ? ` (${input.rating}/5 stars)` : ''
  await sendCraftTrackEmail({
    to: input.adminEmail,
    subject: sampleEvaluationAdminSubject(input.sampleNumber),
    text: `${input.customerName} evaluated sample ${input.sampleNumber}: ${label}${stars}.\n\nReview it: ${url}`,
    html: layout(
      'Sample evaluation received',
      `Sample ${input.sampleNumber}`,
      p(`${input.customerName} evaluated sample ${input.sampleNumber}: ${label}${stars}.`),
      url,
      'Review in CraftTrack Admin',
      { footer: false },
    ),
  })
}

/** Confirmation to the customer after they submit their decision. Decision only: no rating, feedback or internal data. */
export async function sendSampleEvaluationCustomerEmail(input: {
  customerName: string
  customerEmail: string
  sampleNumber: string
  decision: SampleDecision
}): Promise<void> {
  const url = customerSampleUrl(input.sampleNumber)
  const approved = input.decision === 'APPROVED'
  const heading = approved ? 'Congratulations! Your sample is approved' : 'Thank you for reviewing your sample'
  const intro = `Sample ${input.sampleNumber}`
  const paragraphs = approved
    ? [
        `Wonderful news, ${input.customerName} — your sample ${input.sampleNumber} has been approved.`,
        'We are delighted to move forward with you. Our team will now coordinate the next steps for your production order and confirm the final design, specifications, quantities, pricing and delivery timeline with you before production begins.',
        'Thank you for choosing TAPIS GLOBAL. We look forward to bringing your project to life.',
      ]
    : [
        `Thank you, ${input.customerName}. We have recorded your decision that sample ${input.sampleNumber} is not approved.`,
        'We appreciate you taking the time to review the sample. Your decision has been recorded and our team has been notified. No production order will be initiated from this sample approval.',
      ]
  const cta = approved ? 'View sample & production next steps' : 'View your sample'
  const follow = paragraphs.join('\n\n')
  await sendCraftTrackEmail({
    to: input.customerEmail,
    subject: sampleEvaluationCustomerSubject(input.sampleNumber, input.decision),
    text: `${input.sampleNumber}\n\n${follow}\n\n${cta}: ${url}\n${LOGIN_NOTE}\n\n${FOOTER_TEXT}`,
    html: layout(heading, intro, paragraphs.map(p).join(''), url, cta, { loginNote: true }),
  })
}

export const emailOpenDetectedSubject = (customerName: string, emailSubject: string) => {
  const subject = `Open detected — ${customerName}: ${emailSubject}`
  return subject.length > 140 ? `${subject.slice(0, 137)}...` : subject
}

/** One notice to an admin: an email sent to a customer shows an open. Wording is deliberately "Open detected", never "read":
 * the tracking image can also be loaded by privacy proxies and security scanners. Sent outside any tracking context, so this
 * internal email carries no tracking image of its own. */
export async function sendEmailOpenDetectedAdminEmail(input: {
  adminEmail: string
  customerName: string
  customerEmail: string
  emailSubject: string
  emailKind: string
  reference: string
  detectedAt: Date
  adminUrl: string
}): Promise<void> {
  const when = `${input.detectedAt.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true })} IST`
  const caveat = 'An open is detected when the email program loads a small image. Some mail apps (for example Apple Mail Privacy Protection, Gmail image proxy, security scanners) can load it without the customer reading the message, so treat this as a signal, not proof of reading.'
  await sendCraftTrackEmail({
    to: input.adminEmail,
    subject: emailOpenDetectedSubject(input.customerName, input.emailSubject),
    text: `Open detected\n\nCustomer: ${input.customerName} <${input.customerEmail}>\nEmail: ${input.emailSubject}\nType: ${input.emailKind}\nReference: ${input.reference}\nDetected: ${when}\n\n${caveat}\n\nOpen in CraftTrack Admin: ${input.adminUrl}`,
    html: layout(
      'Open detected',
      input.reference,
      p(`Customer: ${input.customerName} (${input.customerEmail})`) +
        p(`Email: ${input.emailSubject}`) +
        p(`Type: ${input.emailKind}`) +
        p(`Detected: ${when}`) +
        `<p style="margin:0 0 14px;font-size:12px;line-height:1.6;color:#6B5545;">${esc(caveat)}</p>`,
      input.adminUrl,
      'Open in CraftTrack Admin',
      { footer: false },
    ),
  })
}
