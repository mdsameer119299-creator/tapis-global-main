// Staging-safety tests: outside production, CraftTrack email never reaches a
// real recipient and every email link uses the deployment's own origin.
// fetch is stubbed throughout - no network, no real email is ever sent.

import { createRequire } from 'module'
import { fileURLToPath } from 'url'
import { dirname, resolve } from 'path'

const require = createRequire(import.meta.url)
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const jiti = require('jiti')(fileURLToPath(import.meta.url), { interopDefault: true, alias: { '@': ROOT } })

let pass = 0, fail = 0
const ok = (n, c, d = '') => { if (c) { pass++; console.log(`  ok  ${n}`) } else { fail++; console.log(`  FAIL ${n} ${d}`) } }

const { resolveRecipient, sendCraftTrackEmail, DEFAULT_EMAIL_SINK } = jiti('../lib/crafttrack/resend-email.ts')
const { getCraftTrackBaseUrl } = jiti('../lib/crafttrack/base-url.ts')
const PROD = 'https://www.tapisglobalinternational.com'
const REAL = 'real.customer@example.com'

console.log('resolveRecipient')
{
  const prod = resolveRecipient(REAL, 'Subject', { VERCEL_ENV: 'production' })
  ok('production: recipient and subject unchanged', prod.to === REAL && prod.subject === 'Subject')
  for (const env of ['preview', 'development', undefined, '', 'staging']) {
    const r = resolveRecipient(REAL, 'Subject', { VERCEL_ENV: env })
    ok(`VERCEL_ENV=${String(env)}: redirected to the sink, never the real recipient`, r.to === DEFAULT_EMAIL_SINK && r.to !== REAL)
    ok(`VERCEL_ENV=${String(env)}: subject names the intended recipient`, r.subject === `[STAGING \u2192 ${REAL}] Subject`)
  }
  const custom = resolveRecipient(REAL, 'S', { VERCEL_ENV: 'preview', CRAFTTRACK_EMAIL_SINK: 'sink@test.invalid' })
  ok('CRAFTTRACK_EMAIL_SINK overrides the default sink', custom.to === 'sink@test.invalid')
  const blank = resolveRecipient(REAL, 'S', { VERCEL_ENV: 'preview', CRAFTTRACK_EMAIL_SINK: '   ' })
  ok('a blank sink override falls back to the default sink', blank.to === DEFAULT_EMAIL_SINK)
}

console.log('sendCraftTrackEmail request body')
{
  const realFetch = globalThis.fetch
  const sent = []
  globalThis.fetch = async (url, init) => { sent.push(JSON.parse(init.body)); return new Response('{}', { status: 200 }) }
  process.env.RESEND_API_KEY = 're_test_not_a_real_key'
  try {
    process.env.VERCEL_ENV = 'preview'
    await sendCraftTrackEmail({ to: REAL, subject: 'Hello', text: 't', html: '<p>h</p>' })
    ok('preview: Resend receives the sink, not the real recipient', sent[0].to.length === 1 && sent[0].to[0] === DEFAULT_EMAIL_SINK)
    ok('preview: the real address never appears in the "to" field', !JSON.stringify(sent[0].to).includes(REAL))
    process.env.VERCEL_ENV = 'production'
    await sendCraftTrackEmail({ to: REAL, subject: 'Hello', text: 't', html: '<p>h</p>' })
    ok('production: Resend receives the real recipient', sent[1].to[0] === REAL && sent[1].subject === 'Hello')
  } finally { globalThis.fetch = realFetch; delete process.env.VERCEL_ENV }
}

console.log('getCraftTrackBaseUrl')
{
  ok('production: canonical production origin', getCraftTrackBaseUrl({ VERCEL_ENV: 'production' }) === PROD)
  ok('unset VERCEL_ENV: unchanged production origin', getCraftTrackBaseUrl({}) === PROD)
  ok('preview: uses the deployment host', getCraftTrackBaseUrl({ VERCEL_ENV: 'preview', VERCEL_URL: 'x-git-feat.vercel.app' }) === 'https://x-git-feat.vercel.app')
  ok('preview: NEXT_PUBLIC_SITE_URL wins, trailing slash removed', getCraftTrackBaseUrl({ VERCEL_ENV: 'preview', VERCEL_URL: 'a.vercel.app', NEXT_PUBLIC_SITE_URL: 'https://staging.example.test//' }) === 'https://staging.example.test')
  ok('preview: never the production origin', !getCraftTrackBaseUrl({ VERCEL_ENV: 'preview', VERCEL_URL: 'a.vercel.app' }).includes('tapisglobalinternational'))
  ok('development without host: localhost', getCraftTrackBaseUrl({ VERCEL_ENV: 'development' }) === 'http://localhost:3000')
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
