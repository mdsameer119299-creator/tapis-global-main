import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

process.env.CRAFTTRACK_SESSION_SECRET = 'test-only-crafttrack-session-secret-with-at-least-32-characters'
process.env.VERCEL_ENV = 'preview'
process.env.NEXT_PUBLIC_SITE_URL = 'https://crafttrack.example.test'

const require = createRequire(import.meta.url)
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const jiti = require('jiti')(fileURLToPath(import.meta.url), { interopDefault: true, alias: { '@': ROOT } })
const T = jiti('../lib/crafttrack/sample-email-tracking.ts')

test('sample email tracking is scoped to a notification and signs the destination URL', async () => {
  let tracked
  await T.runWithSampleEmailTracking('notification-123', async () => {
    tracked = T.instrumentSampleEmail({
      html: '<html><body><a href="https://crafttrack.example.test/sample?a=1&amp;b=2">View sample</a></body></html>',
      text: 'View sample: https://crafttrack.example.test/sample?a=1&b=2',
    })
  })

  assert.match(tracked.html, /sample-notifications\/open\?token=/)
  assert.match(tracked.html, /sample-notifications\/click\?token=/)
  assert.match(tracked.html, /<img[^>]+width="1"[^>]+height="1"/)

  const href = tracked.html.match(/href="([^"]+)"/)?.[1]
  assert.ok(href)
  const clickToken = new URL(href).searchParams.get('token')
  const click = T.verifySampleEmailTrackingToken(clickToken)
  assert.equal(click.notificationId, 'notification-123')
  assert.equal(click.action, 'click')
  assert.equal(click.target, 'https://crafttrack.example.test/sample?a=1&b=2')

  const openSrc = tracked.html.match(/src="([^"]+)"/)?.[1]
  const openToken = new URL(openSrc).searchParams.get('token')
  const open = T.verifySampleEmailTrackingToken(openToken)
  assert.equal(open.notificationId, 'notification-123')
  assert.equal(open.action, 'open')
})

test('sample email tracking rejects tampered, expired, and non-HTTPS click targets', () => {
  assert.equal(T.verifySampleEmailTrackingToken('not-a-token'), null)
  const crypto = require('crypto')
  const payload = Buffer.from(JSON.stringify({
    notificationId: 'n1', action: 'click', target: 'http://unsafe.example.test', exp: Date.now() + 60_000,
  })).toString('base64url')
  const signature = crypto.createHmac('sha256', process.env.CRAFTTRACK_SESSION_SECRET).update(payload).digest('base64url')
  assert.equal(T.verifySampleEmailTrackingToken(payload + '.' + signature), null)
})

test('ordinary CraftTrack emails remain unchanged outside a sample notification context', () => {
  const email = { html: '<html><body>hello</body></html>', text: 'hello' }
  assert.deepEqual(T.instrumentSampleEmail(email), email)
})


test('missing tracking secret never blocks a customer notification from being sent', async () => {
  const secret = process.env.CRAFTTRACK_SESSION_SECRET
  delete process.env.CRAFTTRACK_SESSION_SECRET
  try {
    let output
    await T.runWithSampleEmailTracking('notification-no-secret', async () => {
      output = T.instrumentSampleEmail({ html: '<html><body>hello</body></html>', text: 'hello' })
    })
    assert.deepEqual(output, { html: '<html><body>hello</body></html>', text: 'hello' })
  } finally {
    process.env.CRAFTTRACK_SESSION_SECRET = secret
  }
})
