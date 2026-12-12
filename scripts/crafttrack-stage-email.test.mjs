// Tests for the CraftTrack stage-published customer email
// (sendStagePublishedEmail, now sent via the shared Resend integration) and
// the publish → notify trigger (lib/crafttrack/publish-and-notify.ts).
// fetch is stubbed throughout — no network, no real email is ever sent.

import { createRequire } from 'module'
import { fileURLToPath } from 'url'
import { dirname, resolve } from 'path'

const require = createRequire(import.meta.url)
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const jiti = require('jiti')(fileURLToPath(import.meta.url), { interopDefault: true, alias: { '@': ROOT } })

let pass = 0, fail = 0
const ok = (n, c, d = '') => { if (c) { pass++; console.log(`  ok  ${n}`) } else { fail++; console.log(`  FAIL ${n} ${d}`) } }

const FAKE_KEY = 're_test_not_a_real_key'
const EXPECTED_FROM = 'TAPIS GLOBAL CraftTrack <notifications@tapisglobalinternational.com>'
const realFetch = globalThis.fetch

function resetEnv() {
  process.env.RESEND_API_KEY = FAKE_KEY
  // These tests assert real recipients/links, i.e. production behaviour; the
  // staging sink and preview base URL are covered in crafttrack-staging-safety.test.mjs.
  process.env.VERCEL_ENV = 'production'
  delete process.env.CRAFTTRACK_EMAIL_FROM
  // Set Gmail SMTP vars to prove they are ignored, not merely absent.
  process.env.SMTP_HOST = 'smtp.gmail.com'
  process.env.SMTP_USER = 'tapisglobalinternational@gmail.com'
  process.env.SMTP_PASS = 'not-a-real-password'
  process.env.SMTP_FROM = 'tapisglobalinternational@gmail.com'
}

function stubFetch(responder) {
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init, body: init?.body ? JSON.parse(init.body) : null })
    return responder(url, init)
  }
  return calls
}

const { sendStagePublishedEmail } = jiti('../lib/crafttrack/notification-email.ts')
const { sendPasswordSetupEmail } = jiti('../lib/crafttrack/notification-email.ts')
const { publishStageAndNotify } = jiti('../lib/crafttrack/publish-and-notify.ts')
const { sendAndRecordStageNotification } = jiti('../lib/crafttrack/send-stage-notification.ts')

const journey = { orderNumber: 'TGI-2026-8041', customerEmail: 'ellebe@example.com', customerName: 'Ellebe' }

// ── Sender, recipient and content ─────────────────────────────────────────
{
  resetEnv()
  const calls = stubFetch(() => new Response('{"id":"e1"}', { status: 200 }))
  await sendStagePublishedEmail({ journey, stageName: 'Preparation Underway' })
  const c = calls[0]
  const b = c?.body

  ok('makes exactly one provider call', calls.length === 1)
  ok('calls the Resend emails API', c?.url === 'https://api.resend.com/emails')
  ok('authenticates with RESEND_API_KEY', c?.init.headers.Authorization === `Bearer ${FAKE_KEY}`)
  ok('sends from TAPIS GLOBAL CraftTrack <notifications@…>', b?.from === EXPECTED_FROM)
  ok('never uses the Gmail SMTP address anywhere', !JSON.stringify(b).includes('gmail.com'))
  ok('sends to the order\'s customer only', Array.isArray(b?.to) && b.to.length === 1 && b.to[0] === 'ellebe@example.com')
  ok('keeps the existing subject', b?.subject === 'Your CraftTrack™ order has moved to a new stage')
  ok('html names the published stage', b?.html.includes('>Preparation Underway</h1>'))
  ok('text names the published stage', b?.text.startsWith('TGI-2026-8041 — Preparation Underway'))
  ok('keeps the greeting', b?.text.includes('Dear Ellebe,') && b?.html.includes('Dear Ellebe,'))
  ok('keeps the order number', b?.html.includes('Order TGI-2026-8041'))
  ok('keeps the dashboard link', b?.text.includes('/crafttrack/dashboard/TGI-2026-8041') && b?.html.includes('/crafttrack/dashboard/TGI-2026-8041'))
  ok('keeps the CraftTrack branding', b?.html.includes('CraftTrack&trade;') && b?.html.includes('#C09B4A') && b?.html.includes('View your CraftTrack&trade;'))
}

{
  resetEnv()
  const calls = stubFetch(() => new Response('{}', { status: 200 }))
  await sendStagePublishedEmail({ journey: { ...journey, customerName: '<b>Eve</b>' }, stageName: 'Finishing & Quality Inspection' })
  ok('escapes stage name in html', calls[0]?.body.html.includes('Finishing &amp; Quality Inspection'))
  ok('escapes customer name in html', calls[0]?.body.html.includes('&lt;b&gt;Eve&lt;/b&gt;'))
}

{
  resetEnv()
  process.env.CRAFTTRACK_EMAIL_FROM = 'Override <override@tapisglobalinternational.com>'
  const calls = stubFetch(() => new Response('{}', { status: 200 }))
  await sendStagePublishedEmail({ journey, stageName: 'X' })
  ok('honours CRAFTTRACK_EMAIL_FROM', calls[0]?.body.from === 'Override <override@tapisglobalinternational.com>')
}

// ── Failure handling at the sender ────────────────────────────────────────
{
  resetEnv()
  delete process.env.RESEND_API_KEY
  const calls = stubFetch(() => new Response('{}', { status: 200 }))
  let err = null
  try { await sendStagePublishedEmail({ journey, stageName: 'X' }) } catch (e) { err = e }
  ok('throws when RESEND_API_KEY is missing (no SMTP fallback)', err?.message === 'CraftTrack Resend configuration is missing')
  ok('no provider call without a key', calls.length === 0)
}
{
  resetEnv()
  stubFetch(() => new Response(JSON.stringify({ key: FAKE_KEY }), { status: 500 }))
  let err = null
  try { await sendStagePublishedEmail({ journey, stageName: 'X' }) } catch (e) { err = e }
  ok('non-2xx reports only the HTTP status', err?.message === 'CraftTrack email provider returned HTTP 500')
}
{
  // Provider failure is recorded as a FAILED Notification row, not thrown.
  resetEnv()
  stubFetch(() => new Response('{}', { status: 503 }))
  const rows = []
  const realErr = console.error; console.error = () => {}
  const r = await sendAndRecordStageNotification(
    { journeyId: 'j1', stageId: 's2', stageName: 'Preparation Underway', orderNumber: 'TGI-2026-8041', customerEmail: 'ellebe@example.com', customerName: 'Ellebe' },
    { db: { notification: { create: async ({ data }) => { rows.push(data) } } } },
  )
  console.error = realErr
  ok('provider failure returns ok:false without throwing', r.ok === false)
  ok('provider failure is recorded as FAILED with the stage name', rows.length === 1 && rows[0].status === 'FAILED' && rows[0].stageName === 'Preparation Underway')
}

// ── Invitation email still works (regression guard for PR #63) ────────────
{
  resetEnv()
  const calls = stubFetch(() => new Response('{}', { status: 200 }))
  await sendPasswordSetupEmail({ customerName: 'Ellebe', customerEmail: 'ellebe@example.com', link: 'https://x/set-password?token=t', hasPassword: false })
  ok('invitation email still sent via Resend from the same sender', calls[0]?.url === 'https://api.resend.com/emails' && calls[0]?.body.from === EXPECTED_FROM && calls[0]?.body.subject === 'Set up your CraftTrack™ account')
}

// ── Publication trigger ───────────────────────────────────────────────────
function triggerDeps({ publishResult, publishThrows = false, loadThrows = false, notifyOk = true }) {
  const log = { order: [], notifyArgs: [], errors: [] }
  return {
    log,
    deps: {
      runPublish: async () => {
        log.order.push('publish')
        if (publishThrows) throw new Error('transaction failed')
        return publishResult
      },
      loadJourney: async () => {
        log.order.push('load')
        if (loadThrows) throw new Error('db down')
        return { order: { orderNumber: 'TGI-2026-8041', customer: { email: 'ellebe@example.com', name: 'Ellebe' } } }
      },
      notify: async (args) => { log.order.push('notify'); log.notifyArgs.push(args); return { ok: notifyOk } },
      logError: (m) => log.errors.push(m),
    },
  }
}
const published = (over = {}) => ({
  stage: { id: 's2', publishedName: 'Preparation Underway', draftName: 'Draft name not to be used' },
  isFirstPublish: true, isCurrentStage: true, journeyId: 'j1', ...over,
})

{
  const { deps, log } = triggerDeps({ publishResult: published() })
  const r = await publishStageAndNotify({ stageId: 's2', actor: 'a' }, deps)
  ok('first publish of the current stage notifies', r.ok && r.notified === true && log.notifyArgs.length === 1)
  ok('notifies only after the publish committed', log.order.join(',') === 'publish,load,notify')
  ok('email uses the PUBLISHED stage name, not the draft', log.notifyArgs[0].stageName === 'Preparation Underway')
  ok('email goes to the order\'s customer', log.notifyArgs[0].customerEmail === 'ellebe@example.com' && log.notifyArgs[0].orderNumber === 'TGI-2026-8041')
}
{
  const { deps, log } = triggerDeps({ publishResult: published(), publishThrows: true })
  const r = await publishStageAndNotify({ stageId: 's2', actor: 'a' }, deps)
  ok('a failed publish returns ok:false', r.ok === false)
  ok('a failed publish never sends an email', log.notifyArgs.length === 0 && !log.order.includes('notify'))
}
{
  const { deps, log } = triggerDeps({ publishResult: published({ isFirstPublish: false }) })
  const r = await publishStageAndNotify({ stageId: 's2', actor: 'a' }, deps)
  ok('re-publishing (editing) does not re-send', r.ok && log.notifyArgs.length === 0)
}
{
  const { deps, log } = triggerDeps({ publishResult: published({ isCurrentStage: false }) })
  const r = await publishStageAndNotify({ stageId: 's2', actor: 'a' }, deps)
  ok('a stage that is not current after publish does not email', r.ok && log.notifyArgs.length === 0)
}
{
  const { deps } = triggerDeps({ publishResult: published(), notifyOk: false })
  const r = await publishStageAndNotify({ stageId: 's2', actor: 'a' }, deps)
  ok('a failed email never turns a successful publish into an error', r.ok === true && r.notified === false)
}
{
  const { deps, log } = triggerDeps({ publishResult: published(), loadThrows: true })
  const r = await publishStageAndNotify({ stageId: 's2', actor: 'a' }, deps)
  ok('a lookup failure after commit still reports the publish as successful', r.ok === true && r.notified === false && log.errors.length === 1)
}

globalThis.fetch = realFetch
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
