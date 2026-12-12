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

const LOGIN_NOTE = 'You will be asked to sign in to your CraftTrack account first. Use the email address this message was sent to.'
const FOOTER_TEXT = `Questions? Write to us at ${SAMPLE_HELP_EMAIL}.\nTAPIS GLOBAL INTERNATIONAL PVT LTD\nwww.tapisglobalinternational.com\nCraftTrack™`

function layout(heading: string, intro: string, bodyHtml: string, ctaUrl: string, ctaLabel: string, opts: { loginNote?: boolean; footer?: boolean } = {}): string {
  return `<!DOCTYPE html>
<html><body style="margin:0;padding:0;font-family:Georgia,'Times New Roman',serif;background:#F8F4EE;">
  <div style="max-width:480px;margin:0 auto;padding:32px 20px;">
    <div style="background:#fff;border:1px solid #E0D3BC;overflow:hidden;">
      <div style="background:#1A1310;padding:26px;text-align:center;"><div style="font-family:Georgia,serif;font-size:20px;letter-spacing:1px;color:#C09B4A;">TAPIS GLOBAL</div><div style="font-family:Georgia,serif;font-size:11px;letter-spacing:3px;color:#EDD99A;margin-top:5px;">CRAFTTRACK&trade;</div></div>
      <div style="padding:28px;">
        <p style="margin:0 0 10px;font-size:13px;color:#6B5545;">${esc(intro)}</p>
        <h1 style="margin:0 0 16px;font-size:22px;font-weight:normal;color:#1A1310;">${esc(heading)}</h1>
        ${bodyHtml}
        <p style="text-align:center;margin:24px 0 0;"><a href="${esc(ctaUrl)}" style="display:inline-block;background:#1A1310;color:#EDD99A;padding:14px 28px;text-decoration:none;font-size:14px;">${esc(ctaLabel)}</a></p>
        ${opts.loginNote ? `<p style="margin:14px 0 0;text-align:center;font-size:12px;line-height:1.6;color:#6B5545;">${esc(LOGIN_NOTE)}</p>` : ''}
      </div>
      ${opts.footer === false ? '' : `<div style="padding:16px 28px;border-top:1px solid #E0D3BC;background:#FBF8F3;text-align:center;font-size:12px;line-height:1.6;color:#6B5545;">
        Questions? Write to us at <a href="mailto:${SAMPLE_HELP_EMAIL}" style="color:#896828;text-decoration:none;">${SAMPLE_HELP_EMAIL}</a>.<br/>TAPIS GLOBAL INTERNATIONAL PVT LTD<br/><a href="https://www.tapisglobalinternational.com" style="color:#896828;text-decoration:none;letter-spacing:.2px;">www.tapisglobalinternational.com</a><br/><span style="font-size:10px;letter-spacing:1px;color:#9A866F;">CRAFTTRACK&trade;</span>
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
export const sampleEvaluationCustomerSubject = (sampleNumber: string) => `We received your decision — ${sampleNumber}`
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
  const label = SAMPLE_DECISION_LABELS[input.decision]
  const line = `Thank you, ${input.customerName}. We have recorded your decision on sample ${input.sampleNumber}: ${label}.`
  const follow = 'This decision is final. Our team has been notified and will be in touch if anything further is needed.'
  await sendCraftTrackEmail({
    to: input.customerEmail,
    subject: sampleEvaluationCustomerSubject(input.sampleNumber),
    text: `${input.sampleNumber}\n\n${line}\n${follow}\n\nView your sample: ${url}\n${LOGIN_NOTE}\n\n${FOOTER_TEXT}`,
    html: layout('We received your decision', `Sample ${input.sampleNumber}`, p(line) + p(follow), url, 'View your sample', { loginNote: true }),
  })
}
