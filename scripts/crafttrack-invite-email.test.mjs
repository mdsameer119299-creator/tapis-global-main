// Tests for the CraftTrack client setup/invitation email
// (sendPasswordSetupEmail in lib/crafttrack/notification-email.ts) and the
// shared Resend sender it now uses (lib/crafttrack/resend-email.ts).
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
const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.secret-setup-token.sig'
const LINK = `https://www.tapisglobalinternational.com/crafttrack/set-password?token=${encodeURIComponent(TOKEN)}`
const EXPECTED_FROM = 'TAPIS GLOBAL CraftTrack <notifications@tapisglobalinternational.com>'

const realFetch = globalThis.fetch
const realConsole = { log: console.log, error: console.error, warn: console.warn }

function resetEnv() {
  process.env.RESEND_API_KEY = FAKE_KEY
  // These tests assert real recipients/links, i.e. production behaviour; the
  // staging sink and preview base URL are covered in crafttrack-staging-safety.test.mjs.
  process.env.VERCEL_ENV = 'production'
  delete process.env.CRAFTTRACK_EMAIL_FROM
  // Make sure nothing silently falls back to Gmail SMTP.
  delete process.env.SMTP_HOST
  delete process.env.SMTP_USER
  delete process.env.SMTP_PASS
  delete process.env.SMTP_FROM
  delete process.env.SMTP_FROM_NAME
}

function stubFetch(responder) {
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init, body: init?.body ? JSON.parse(init.body) : null })
    return responder(url, init)
  }
  return calls
}

/** Capture anything the code under test writes to the console. */
function captureConsole() {
  const lines = []
  const grab = (...args) => lines.push(args.map(a => (a instanceof Error ? `${a.message} ${a.stack}` : String(a))).join(' '))
  console.error = grab
  console.warn = grab
  return { lines, restore() { Object.assign(console, realConsole) } }
}

const { sendPasswordSetupEmail, sendWelcomeEmail } = jiti('../lib/crafttrack/notification-email.ts')
const { sendAdminPasswordResetEmail } = jiti('../lib/crafttrack/admin-password-reset-email.ts')
const { applyCraftTrackFooterTypography } = jiti('../lib/crafttrack/resend-email.ts')

const baseInput = {
  customerName: 'Sarah Al Maktoum',
  customerEmail: 'customer@example.com',
  link: LINK,
  hasPassword: false,
}

// ── First-time setup invitation goes through Resend ───────────────────────
{
  resetEnv()
  const calls = stubFetch(() => new Response('{"id":"email_1"}', { status: 200 }))
  await sendPasswordSetupEmail(baseInput)
  const c = calls[0]

  ok('makes exactly one provider call', calls.length === 1)
  ok('calls the Resend emails API', c?.url === 'https://api.resend.com/emails')
  ok('authenticates with RESEND_API_KEY', c?.init.headers.Authorization === `Bearer ${FAKE_KEY}`)
  ok('sends from TAPIS GLOBAL CraftTrack <notifications@…>', c?.body.from === EXPECTED_FROM)
  ok('never sends from the Gmail address', !JSON.stringify(c?.body).includes('gmail.com'))
  ok('sends to the customer only', Array.isArray(c?.body.to) && c.body.to.length === 1 && c.body.to[0] === 'customer@example.com')
  ok('uses the setup subject', c?.body.subject === 'Set up your CraftTrack™ account')
  ok('keeps the personalised greeting (text)', c?.body.text.includes('Dear Sarah Al Maktoum,'))
  ok('keeps the personalised greeting (html)', c?.body.html.includes('Dear Sarah Al Maktoum,'))
  ok('includes the exact secure setup link (text)', c?.body.text.includes(LINK))
  ok('includes the exact secure setup link (html)', c?.body.html.includes(`href="${LINK}"`))
  ok('keeps the 24-hour expiry notice', c?.body.text.includes('expires in 24 hours') && c?.body.html.includes('expires in 24 hours'))
  ok('does not inject hidden markup that Gmail may collapse', !c?.body.html.includes('crafttrack-preheader'))
  ok('renders website footer in larger premium type', c?.body.html.includes('font-size:16px;font-weight:700;letter-spacing:.2px;line-height:1.6;'))
  ok('setup copy uses the CraftTrack™ account wording', c?.body.text.startsWith('Set up your CraftTrack™ account'))
}

// ── Existing-password customers get reset copy, same link ─────────────────
{
  resetEnv()
  const calls = stubFetch(() => new Response('{}', { status: 200 }))
  await sendPasswordSetupEmail({ ...baseInput, hasPassword: true })
  ok('reset variant uses the reset subject', calls[0]?.body.subject === 'Reset your CraftTrack™ password')
  ok('reset variant carries the same link', calls[0]?.body.text.includes(LINK))
}

// ── Customer name is HTML-escaped ─────────────────────────────────────────
{
  resetEnv()
  const calls = stubFetch(() => new Response('{}', { status: 200 }))
  await sendPasswordSetupEmail({ ...baseInput, customerName: '<b>Eve</b> & Co' })
  ok('escapes the customer name in html', calls[0]?.body.html.includes('&lt;b&gt;Eve&lt;/b&gt; &amp; Co') && !calls[0]?.body.html.includes('<b>Eve</b>'))
}

// ── CRAFTTRACK_EMAIL_FROM override is respected (same as admin reset) ──────
{
  resetEnv()
  process.env.CRAFTTRACK_EMAIL_FROM = 'Override <override@tapisglobalinternational.com>'
  const calls = stubFetch(() => new Response('{}', { status: 200 }))
  await sendPasswordSetupEmail(baseInput)
  ok('honours CRAFTTRACK_EMAIL_FROM when set', calls[0]?.body.from === 'Override <override@tapisglobalinternational.com>')
}

// ── Failure: missing API key ──────────────────────────────────────────────
{
  resetEnv()
  delete process.env.RESEND_API_KEY
  const calls = stubFetch(() => new Response('{}', { status: 200 }))
  let err = null
  try { await sendPasswordSetupEmail(baseInput) } catch (e) { err = e }
  ok('throws when RESEND_API_KEY is missing', err instanceof Error && err.message === 'CraftTrack Resend configuration is missing')
  ok('makes no provider call without a key', calls.length === 0)
}

// ── Failure: provider rejects the request ─────────────────────────────────
{
  resetEnv()
  stubFetch(() => new Response(JSON.stringify({ message: `bad request for ${LINK}`, key: FAKE_KEY }), { status: 422 }))
  const cap = captureConsole()
  let err = null
  try { await sendPasswordSetupEmail(baseInput) } catch (e) { err = e }
  cap.restore()
  ok('throws on a non-2xx provider response', err instanceof Error)
  ok('error reports only the HTTP status', err?.message === 'CraftTrack email provider returned HTTP 422')
  ok('error message does not contain the setup token', !err?.message.includes(TOKEN) && !err?.message.includes(encodeURIComponent(TOKEN)))
  ok('error message does not contain the API key', !err?.message.includes(FAKE_KEY))
  ok('sender itself logs nothing', cap.lines.length === 0)
}

// ── Failure: network error propagates to the caller ───────────────────────
{
  resetEnv()
  stubFetch(() => { throw new TypeError('fetch failed') })
  let err = null
  try { await sendPasswordSetupEmail(baseInput) } catch (e) { err = e }
  ok('a network failure is surfaced, not swallowed', err instanceof Error && err.message === 'fetch failed')
}

// ── Shared footer typography is enlarged and remains high contrast ─────────
{
  const html = '<div style="font-size:14px;font-weight:700;letter-spacing:.45px;line-height:1.5;color:#2A1D16;">TAPIS GLOBAL INTERNATIONAL PVT LTD</div><a href="https://www.tapisglobalinternational.com" style="color:#80601F;text-decoration:none;font-size:13px;font-weight:600;letter-spacing:.25px;line-height:1.7;">www.tapisglobalinternational.com</a><div style="font-size:11px;font-weight:600;letter-spacing:1.6px;color:#8A7659;line-height:1.6;">CRAFTTRACK</div>'
  const result = applyCraftTrackFooterTypography(html)
  ok('enlarges company legal name', result.includes('font-size:15px;font-weight:700'))
  ok('enlarges website link to 16px bold', result.includes('font-size:16px;font-weight:700'))
  ok('improves CraftTrack footer label contrast and size', result.includes('font-size:12px;font-weight:700') && result.includes('color:#756044'))
}

// ── Welcome messages use distinct subjects to avoid Gmail collapsing resends ──
{
  resetEnv()
  const calls = stubFetch(() => new Response('{}', { status: 200 }))
  await sendWelcomeEmail({ customerName: 'Sarah', customerEmail: 'customer@example.com', setupUrl: LINK, sampleNumber: 'TGI-SMP-2026-0001' })
  ok('welcome subject identifies the sample', calls[0]?.body.subject === 'Welcome to TAPIS GLOBAL CraftTrack™ — TGI-SMP-2026-0001')
  await sendWelcomeEmail({ customerName: 'Sarah', customerEmail: 'customer@example.com', setupUrl: LINK, sampleNumber: 'TGI-SMP-2026-0001', resent: true })
  ok('manual resend gets a distinct subject', calls[1]?.body.subject === 'Your CraftTrack welcome link has been resent — TGI-SMP-2026-0001')
}

// ── Admin password reset still uses the same sender, unchanged payload ────
{
  resetEnv()
  const calls = stubFetch(() => new Response('{}', { status: 200 }))
  const resetUrl = 'https://www.tapisglobalinternational.com/admin/crafttrack/reset-password?token=abc'
  await sendAdminPasswordResetEmail({ to: 'admin@example.com', resetUrl })
  const b = calls[0]?.body
  ok('admin reset: same Resend endpoint', calls[0]?.url === 'https://api.resend.com/emails')
  ok('admin reset: same sender', b?.from === EXPECTED_FROM)
  ok('admin reset: same subject', b?.subject === 'Reset your CraftTrack admin password')
  ok('admin reset: same recipient shape', b?.to.length === 1 && b.to[0] === 'admin@example.com')
  ok('admin reset: link and 30-minute copy unchanged', b?.text.includes(resetUrl) && b?.text.includes('within 30 minutes'))
  ok('admin reset: uses the shared premium TAPIS GLOBAL header and footer', b?.html.includes('TAPIS GLOBAL INTERNATIONAL PVT LTD') && b?.html.includes('www.tapisglobalinternational.com') && b?.html.includes('font-size:15px;font-weight:700'))
  ok('admin reset: HTML uses the secure reset URL', b?.html.includes('href="' + resetUrl + '"'))
  const unsafeUrl = 'https://www.tapisglobalinternational.com/reset?a=1&b=" onmouseover="alert(1)'
  await sendAdminPasswordResetEmail({ to: 'admin@example.com', resetUrl: unsafeUrl })
  const safeHtml = calls[1]?.body.html
  ok('admin reset: escapes URL attributes against HTML injection', safeHtml?.includes('a=1&amp;b=&quot; onmouseover=&quot;alert(1)') && !safeHtml?.includes('href="' + unsafeUrl + '"'))
}

globalThis.fetch = realFetch
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
