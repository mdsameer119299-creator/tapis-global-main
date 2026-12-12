// Enquiry email safety: outside Production the public enquiry form must never send SMTP email
// (neither the internal notification nor the customer acknowledgement). nodemailer is replaced
// by a recording fake - no SMTP connection and no network is ever opened.
import { createRequire } from 'module'
import { fileURLToPath } from 'url'
import { dirname, resolve } from 'path'

const require = createRequire(import.meta.url)
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const jiti = require('jiti')(fileURLToPath(import.meta.url), { interopDefault: true, alias: { '@': ROOT } })

let pass = 0, fail = 0
const ok = (n, c, d = '') => { if (c) { pass++; console.log(`  ok  ${n}`) } else { fail++; console.log(`  FAIL ${n} ${d}`) } }

const nodemailer = require('nodemailer')
const transports = []
const sent = []
nodemailer.createTransport = (opts) => {
  transports.push(opts)
  return { sendMail: async (mail) => { sent.push(mail); return { messageId: 'm1', response: '250 ok', accepted: [], rejected: [] } } }
}

const SMTP_PASSWORD = 'smtp-password-should-never-appear'
const SMTP_HOST = 'smtp.secret-host.example'
Object.assign(process.env, { SMTP_HOST, SMTP_USER: 'smtp-user@secret-host.example', SMTP_PASS: SMTP_PASSWORD, SMTP_PORT: '587', ENQUIRY_NOTIFY_EMAIL: 'inbox@company.example' })

const M = jiti('../lib/enquiry-email.ts')
const route = jiti('../app/api/enquiry/route.ts')
const CUSTOMER = 'real.customer@example.com'
const reset = () => { transports.length = 0; sent.length = 0 }
const setEnv = (v) => { if (v === undefined) delete process.env.VERCEL_ENV; else process.env.VERCEL_ENV = v }

let ipn = 0
const post = () => route.POST(new Request('http://localhost/api/enquiry', {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-forwarded-for': `203.0.113.${++ipn}` },
  body: JSON.stringify({ formType: 'contact', fields: { fullName: 'Real Customer', email: CUSTOMER, message: 'Hello' } }),
}))

const logs = []
const keep = { info: console.info, warn: console.warn, error: console.error, log: console.log }
const capture = () => { for (const k of ['info', 'warn', 'error']) console[k] = (...a) => logs.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')) }
const release = () => { Object.assign(console, keep) }

console.log('enquiryEmailEnabled')
ok('production: enabled', M.enquiryEmailEnabled({ VERCEL_ENV: 'production' }) === true)
for (const v of ['preview', 'development', 'staging', '', undefined, 'Production', 'prod']) ok(`VERCEL_ENV=${String(v)}: disabled`, M.enquiryEmailEnabled({ VERCEL_ENV: v }) === false)

console.log('sendEnquiryEmail never sends outside Production')
for (const v of ['preview', 'development', 'staging', undefined]) {
  setEnv(v); reset(); logs.length = 0; capture()
  let res, err
  try { res = await M.sendEnquiryEmail({ formType: 'contact', fields: { fullName: 'Real Customer', email: CUSTOMER }, attachment: { filename: 'a.pdf', content: Buffer.from('x') } }) } catch (e) { err = e }
  release()
  ok(`${String(v)}: no error and no SMTP transport created`, !err && transports.length === 0, String(err))
  ok(`${String(v)}: no mail sent (internal or acknowledgement)`, sent.length === 0)
  ok(`${String(v)}: both results are "skipped"`, res?.internal.status === 'skipped' && res?.acknowledgement.status === 'skipped')
  const text = logs.join('\n')
  ok(`${String(v)}: logs contain no address, SMTP host, user or password`, !text.includes(CUSTOMER) && !text.includes('inbox@company.example') && !text.includes(SMTP_HOST) && !text.includes(SMTP_PASSWORD) && !text.includes('smtp-user'), text)
}
setEnv('preview'); reset()
{
  // missing SMTP config must not turn into an error outside production either
  const saved = process.env.SMTP_HOST; delete process.env.SMTP_HOST
  let err; try { await M.sendEnquiryEmail({ formType: 'contact', fields: { fullName: 'A', email: CUSTOMER } }) } catch (e) { err = e }
  ok('preview without SMTP settings: still no error', !err)
  process.env.SMTP_HOST = saved
}

console.log('POST /api/enquiry outside Production: functional, sends nothing')
for (const v of ['preview', 'development', undefined]) {
  setEnv(v); reset(); logs.length = 0; capture()
  const res = await post(); const body = await res.json()
  release()
  ok(`${String(v)}: responds 200 ok:true with emailSuppressed`, res.status === 200 && body.ok === true && body.emailSuppressed === true, JSON.stringify(body))
  ok(`${String(v)}: no SMTP transport, no mail`, transports.length === 0 && sent.length === 0)
  const text = logs.join('\n')
  ok(`${String(v)}: logs contain no address or SMTP secrets`, !text.includes(CUSTOMER) && !text.includes(SMTP_PASSWORD) && !text.includes(SMTP_HOST), text)
}
{
  setEnv('preview'); reset()
  const res = await route.POST(new Request('http://localhost/api/enquiry', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.9' }, body: JSON.stringify({ formType: 'contact', fields: { fullName: '' } }) }))
  ok('preview: invalid submissions are still rejected with 400', res.status === 400 && sent.length === 0)
}

console.log('Production behaviour is unchanged')
{
  setEnv('production'); reset()
  const res = await post(); const body = await res.json()
  ok('production: responds ok without the suppression flag', res.status === 200 && body.ok === true && body.emailSuppressed === undefined, JSON.stringify(body))
  ok('production: SMTP transport created with the configured settings', transports.length === 1 && transports[0].host === SMTP_HOST)
  ok('production: internal notification sent to the company inbox', sent.some((m) => [].concat(m.to).includes('inbox@company.example')))
  ok('production: acknowledgement sent to the customer', sent.some((m) => m.to === CUSTOMER))
}
setEnv(undefined)

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
