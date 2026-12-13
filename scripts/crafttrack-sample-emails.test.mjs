// Sample email templates: readable dates, sign-in note, footer/help, tracking link destination, Preview safety routing.
//   node scripts/crafttrack-sample-emails.test.mjs
// No network: global fetch is stubbed, so outgoing "emails" are captured, never sent.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'module'
import { fileURLToPath } from 'url'
import { dirname, resolve } from 'path'

process.env.RESEND_API_KEY = 're_fake_test_key'
delete process.env.VERCEL_ENV
process.env.CRAFTTRACK_BASE_URL = 'https://preview.example.test'
process.env.NEXT_PUBLIC_SITE_URL = 'https://preview.example.test'

const require = createRequire(import.meta.url)
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const jiti = require('jiti')(fileURLToPath(import.meta.url), { interopDefault: true, alias: { '@': ROOT } })
const E = jiti('../lib/crafttrack/samples/sample-emails.ts')

const sent = []
globalThis.fetch = async (_url, init) => { sent.push(JSON.parse(init.body)); return new Response(JSON.stringify({ id: 'x' }), { status: 200 }) }
const last = () => sent[sent.length - 1]
const hrefs = (html) => [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1])
const DASH = E.customerSampleUrl('TGI-SMP-2026-0009')
assert.match(DASH, /\/crafttrack\/dashboard\/samples\/TGI-SMP-2026-0009$/)

const dispatched = (trackingUrl) => E.sendSampleDispatchedEmail({
  customerName: 'Pat', customerEmail: 'pat@client.example', sampleNumber: 'TGI-SMP-2026-0009', dispatchReference: 'TGI-SMP-2026-0009-D01',
  courierName: 'DHL', trackingNumber: 'AWB1', trackingUrl, expectedDeliveryAt: new Date('2026-12-19T00:00:00Z'), items: [{ name: 'Rug', quantity: 2 }],
})

test('formatEmailDate is human readable and does not shift the calendar day', () => {
  assert.equal(E.formatEmailDate(new Date('2026-12-19T00:00:00Z')), '19 Dec 2026')
  assert.equal(E.formatEmailDate(new Date('2026-01-01T23:59:00Z')), '1 Jan 2026')
})

test('dispatch email: readable date, dashboard is the button, courier link is a secondary link', async () => {
  await dispatched('https://courier.example/track/AWB1')
  const m = last()
  assert.ok(!/\d{4}-\d{2}-\d{2}/.test(m.html + m.text), 'no ISO dates')
  assert.match(m.html, /19 Dec 2026/)
  assert.match(m.text, /19 Dec 2026/)
  const cta = m.html.match(/<a href="([^"]+)" style="display:inline-block/)[1]
  assert.equal(cta, DASH)
  assert.ok(hrefs(m.html).includes('https://courier.example/track/AWB1'), 'courier link still offered')
  assert.match(m.text, /courier\.example\/track\/AWB1/)
})

test('dispatch email without a tracking link still has the dashboard button and no courier link', async () => {
  await dispatched(null)
  const m = last()
  assert.equal(m.html.match(/<a href="([^"]+)" style="display:inline-block/)[1], DASH)
  assert.ok(!/Track your parcel/.test(m.html))
})

test('every customer email says sign-in is needed and carries the help footer', async () => {
  const send = [
    () => dispatched(null),
    () => E.sendSampleEvaluationRequestEmail({ customerName: 'Pat', customerEmail: 'pat@client.example', sampleNumber: 'TGI-SMP-2026-0009', reviewTitle: 'Client review' }),
    () => E.sendSampleUpdateEmail({ customerName: 'Pat', customerEmail: 'pat@client.example', sampleNumber: 'TGI-SMP-2026-0009', stageLabel: 'Preparation', title: 'Started', body: 'Work began', photoCount: 0 }),
  ]
  for (const s of send) {
    await s()
    const m = last()
    for (const body of [m.html, m.text]) {
      assert.match(body, /sign in to your CraftTrack account/i)
      assert.match(body, /sales@tapisglobalinternational\.com/)
    }
    assert.ok(hrefs(m.html).includes('mailto:sales@tapisglobalinternational.com'))
  }
})

test('customer approval and rejection emails have distinct, outcome-specific messaging', async () => {
  await E.sendSampleEvaluationCustomerEmail({ customerName: 'Pat', customerEmail: 'pat@client.example', sampleNumber: 'TGI-SMP-2026-0009', decision: 'APPROVED' })
  const approved = last()
  assert.match(approved.subject, /^Congratulations — your sample is approved/)
  assert.match(approved.html, /Congratulations! Your sample is approved/)
  assert.match(approved.html, /production order/)
  assert.match(approved.text, /confirm the final design, specifications, quantities, pricing and delivery timeline/)
  assert.match(approved.html, /View sample &amp; production next steps|View sample & production next steps/)
  assert.doesNotMatch(approved.html, /not approved|will be in touch if anything further is needed/i)

  await E.sendSampleEvaluationCustomerEmail({ customerName: 'Pat', customerEmail: 'pat@client.example', sampleNumber: 'TGI-SMP-2026-0009', decision: 'NOT_APPROVED' })
  const declined = last()
  assert.match(declined.subject, /^Thank you for reviewing your sample/)
  assert.match(declined.html, /Thank you for reviewing your sample/)
  assert.match(declined.text, /not approved/)
  assert.match(declined.text, /No production order will be initiated/)
  assert.doesNotMatch(declined.html, /Congratulations|move forward with you|production next steps/i)
})

test('approved and not-approved decisions send different customer emails', async () => {
  await E.sendSampleEvaluationCustomerEmail({ customerName: 'Pat', customerEmail: 'pat@client.example', sampleNumber: 'TGI-SMP-2026-0009', decision: 'APPROVED' })
  const approved = last()
  assert.match(approved.subject, /^Congratulations — your sample is approved/)
  assert.match(approved.html, /Congratulations! Your sample is approved/)
  assert.match(approved.html, /production order/)
  assert.match(approved.text, /confirm the final design, specifications, quantities, pricing and delivery timeline/)
  assert.match(approved.html, /View sample &amp; production next steps|View sample & production next steps/)
  assert.doesNotMatch(approved.html, /not approved|will be in touch if anything further is needed/i)

  await E.sendSampleEvaluationCustomerEmail({ customerName: 'Pat', customerEmail: 'pat@client.example', sampleNumber: 'TGI-SMP-2026-0009', decision: 'NOT_APPROVED' })
  const declined = last()
  assert.match(declined.subject, /^Thank you for reviewing your sample/)
  assert.match(declined.html, /Thank you for reviewing your sample/)
  assert.match(declined.text, /not approved/)
  assert.match(declined.text, /No production order will be initiated/)
  assert.doesNotMatch(declined.html, /Congratulations|move forward with you|production next steps/i)
})

test('admin evaluation email is internal: no customer help footer, still links the admin page', async () => {
  await E.sendSampleEvaluationAdminEmail({ adminEmail: 'admin@x.example', sampleId: 'abc', sampleNumber: 'TGI-SMP-2026-0009', customerName: 'Pat', decision: 'APPROVED', rating: null })
  const m = last()
  assert.ok(!/Questions\? Write to us/.test(m.html))
  assert.ok(hrefs(m.html).includes(E.adminSampleUrl('abc')))
})

test('customer sample emails use the premium, readable company footer and wider layout', async () => {
  await dispatched(null)
  const html = last().html
  assert.match(html, /max-width:560px/)
  assert.match(html, /font-size:14px;font-weight:700;letter-spacing:\.45px;line-height:1\.5;color:#2A1D16;">TAPIS GLOBAL INTERNATIONAL PVT LTD/)
  assert.match(html, /font-size:13px;font-weight:600;letter-spacing:\.25px;line-height:1\.7;">www\.tapisglobalinternational\.com/)
  assert.match(html, /font-size:11px;font-weight:600;letter-spacing:1\.6px;color:#806B4D/)
})

test('Preview safety routing is unchanged: delivered to the sink with the [STAGING → recipient] subject', async () => {
  await dispatched(null)
  const m = last()
  assert.deepEqual([].concat(m.to), ['delivered@resend.dev'])
  assert.match(m.subject, /^\[STAGING → pat@client\.example\] /)
  assert.ok(!JSON.stringify(m).includes('"to":["pat@client.example"]'))
})

import { readFileSync } from 'fs'
const src = (p) => readFileSync(resolve(ROOT, p), 'utf8')

test('mobile: admin header wraps instead of overflowing; customer tap targets are at least 44px', () => {
  const admin = src('app/admin/crafttrack/(dashboard)/layout.tsx')
  assert.match(admin, /flex-wrap/)
  assert.match(admin, /min-h-\[44px\]/)
  assert.match(src('components/crafttrack/admin/LogoutButton.tsx'), /min-h-\[44px\]/)
  assert.match(src('components/crafttrack/CustomerLogoutButton.tsx'), /min-h-\[44px\]/)
  assert.match(src('app/crafttrack/dashboard/layout.tsx'), /min-h-\[44px\]/)
  assert.match(src('app/crafttrack/dashboard/samples/[sampleNumber]/page.tsx'), /Track this parcel/)
  assert.match(src('components/crafttrack/samples/SampleEvaluationForm.tsx'), /h-11 w-11/)
})
