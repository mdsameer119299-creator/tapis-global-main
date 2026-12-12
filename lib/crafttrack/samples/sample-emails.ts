import { getCraftTrackBaseUrl } from '../base-url'
import { sendCraftTrackEmail } from '../resend-email'
import { SAMPLE_DECISION_LABELS, type SampleDecision } from './constants'

function esc(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function layout(heading: string, intro: string, bodyHtml: string, ctaUrl: string, ctaLabel: string): string {
  return `<!DOCTYPE html>
<html><body style="margin:0;padding:0;font-family:Georgia,'Times New Roman',serif;background:#F8F4EE;">
  <div style="max-width:480px;margin:0 auto;padding:32px 20px;">
    <div style="background:#fff;border:1px solid #E0D3BC;overflow:hidden;">
      <div style="background:#1A1310;padding:24px;text-align:center;"><span style="font-family:Georgia,serif;font-size:19px;color:#C09B4A;">CraftTrack&trade; Samples</span></div>
      <div style="padding:28px;">
        <p style="margin:0 0 10px;font-size:13px;color:#6B5545;">${esc(intro)}</p>
        <h1 style="margin:0 0 16px;font-size:22px;font-weight:normal;color:#1A1310;">${esc(heading)}</h1>
        ${bodyHtml}
        <p style="text-align:center;margin:24px 0 0;"><a href="${esc(ctaUrl)}" style="display:inline-block;background:#1A1310;color:#EDD99A;padding:12px 28px;text-decoration:none;font-size:14px;">${esc(ctaLabel)}</a></p>
      </div>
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
    text: `${input.sampleNumber}\n${input.stageLabel}\n\n${input.title}\n${input.body}${photos}\n\nView your sample: ${url}`,
    html: layout(
      input.title,
      `Sample ${input.sampleNumber} · ${input.stageLabel}`,
      p(`Dear ${input.customerName},`) + p(input.body) + (input.photoCount > 0 ? p(`${input.photoCount} new photo${input.photoCount === 1 ? '' : 's'} added to your sample.`) : ''),
      url,
      'View your sample',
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
  const eta = input.expectedDeliveryAt ? `Expected delivery: ${input.expectedDeliveryAt.toISOString().slice(0, 10)}` : ''
  const lines = input.items.map((i) => `${i.quantity} × ${i.name}`).join('\n')
  await sendCraftTrackEmail({
    to: input.customerEmail,
    subject: sampleDispatchedSubject(input.dispatchReference),
    text: `${input.dispatchReference}\n\nDear ${input.customerName}, part of your sample order ${input.sampleNumber} has been dispatched.\n${lines}\n\nCourier: ${input.courierName}\nTracking number: ${input.trackingNumber}${input.trackingUrl ? `\nTrack: ${input.trackingUrl}` : ''}${eta ? `\n${eta}` : ''}\n\nView your sample: ${url}`,
    html: layout(
      'Your samples are on their way',
      `Dispatch ${input.dispatchReference}`,
      p(`Dear ${input.customerName}, part of your sample order ${input.sampleNumber} has been dispatched.`) +
        p(input.items.map((i) => `${i.quantity} × ${i.name}`).join(', ')) +
        p(`Courier: ${input.courierName}`) +
        p(`Tracking number: ${input.trackingNumber}`) +
        (eta ? p(eta) : ''),
      input.trackingUrl ?? url,
      input.trackingUrl ? 'Track your parcel' : 'View your sample',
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
    text: `${input.sampleNumber}\n\nDear ${input.customerName}, your samples have been delivered. Please review them and tell us whether you approve.\n\nShare your ${input.reviewTitle.toLowerCase()}: ${url}`,
    html: layout(
      'Please review your sample',
      `Sample ${input.sampleNumber}`,
      p(`Dear ${input.customerName}, your samples have been delivered.`) + p('Please review it and let us know whether you approve.'),
      url,
      `Share your ${input.reviewTitle.toLowerCase()}`,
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
    ),
  })
}
