// Optional per-item sample photographs, both workflows. Unit tests of the real .ts source against the in-memory fake DB.
//   node scripts/crafttrack-sample-photos.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'module'
import { fileURLToPath } from 'url'
import { dirname, resolve } from 'path'
import { readFileSync, readdirSync, statSync } from 'fs'
import { makeFakeDb } from './crafttrack-samples-fake-db.mjs'

const require = createRequire(import.meta.url)
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const jiti = require('jiti')(fileURLToPath(import.meta.url), { interopDefault: true, alias: { '@': ROOT } })
const { createSampleOrder } = jiti('../lib/crafttrack/samples/sample-creation.ts')
const { advanceSampleStage } = jiti('../lib/crafttrack/samples/sample-stage.ts')
const R = jiti('../lib/crafttrack/samples/sample-records.ts')
const D = jiti('../lib/crafttrack/samples/sample-dispatch.ts')
const V = jiti('../lib/crafttrack/samples/sample-view.ts')
const P = jiti('../lib/crafttrack/samples/photo-rules.ts')
const MS = jiti('../lib/crafttrack/media-storage.ts')

const read = (p) => readFileSync(resolve(ROOT, p), 'utf8')
const NOW = new Date('2026-06-15T05:00:00Z')
const item = (name, qty = 1, type = 'HAND_TUFTED') => ({ sampleType: type, productName: name, specifications: `${name} description`, quantityRequested: qty })
const newSample = (fake, over = {}) => createSampleOrder({ workflow: 'CUSTOMER_REQUEST', customer: { mode: 'new', name: 'Test Buyer', email: 'buyer@example.test' }, items: [item('Rug A', 5)], actor: 'admin@example.test', ...over }, { db: fake.db, now: () => NOW })
const adv = (fake, id, toStage) => advanceSampleStage({ sampleOrderId: id, toStage, actor: 'a' }, { db: fake.db, now: () => NOW })
const photo = (fake, id, itemId, name = 'x') => R.registerSampleMedia({ sampleOrderId: id, target: { kind: 'ITEM_PHOTO', sampleItemId: itemId }, blobPath: `crafttrack/sample-orders/${id}/${name}-${itemId}.jpg`, actor: 'a' }, { db: fake.db })
const dispatch = (fake, id, lines) => D.createSampleDispatch({ sampleOrderId: id, courierName: 'DHL', trackingNumber: 'AWB1', dispatchedAt: NOW, lines, actor: 'a' }, { db: fake.db, now: () => NOW })
const customerView = (fake, sample) => V.getCustomerSampleView({ customerId: fake.tables.orders.find((o) => o.id === sample.id).customerId, sampleNumber: sample.sampleNumber }, { db: fake.db })

// ── file rules: JPG, JPEG, PNG and WebP ───────────────────────────────────────
test('photo rules accept JPG, JPEG, PNG and WebP and reject everything else', () => {
  const f = (name, type, size = 1000) => ({ name, type, size })
  for (const ok of [f('a.jpg', 'image/jpeg'), f('a.JPEG', 'image/jpeg'), f('a.png', 'image/png'), f('a.webp', 'image/webp')]) assert.equal(P.validateSamplePhoto(ok), null, ok.name)
  assert.equal(P.validateSamplePhoto(f('a.jpeg', '')), null, 'blank type with an allowed extension is accepted (some browsers omit the type)')
  for (const bad of [f('a.gif', 'image/gif'), f('a.avif', 'image/avif'), f('a.heic', 'image/heic'), f('a.svg', 'image/svg+xml'), f('a.pdf', 'application/pdf'), f('a.exe', 'application/octet-stream'), f('a.txt', ''), f('a.jpg.exe', '')]) assert.ok(P.validateSamplePhoto(bad), bad.name)
  assert.ok(P.validateSamplePhoto(f('a.jpg', 'image/jpeg', 0)), 'empty file')
  assert.equal(P.validateSamplePhoto(f('a.jpg', 'image/jpeg', P.SAMPLE_PHOTO_MAX_BYTES)), null)
  assert.ok(P.validateSamplePhoto(f('a.jpg', 'image/jpeg', P.SAMPLE_PHOTO_MAX_BYTES + 1)), 'over 8MB')
  assert.deepEqual(P.SAMPLE_PHOTO_ACCEPT.split(',').sort(), ['.jpeg', '.jpg', '.png', '.webp', 'image/jpeg', 'image/png', 'image/webp'].sort())
})

// ── optional: both workflows progress with NO photograph ──────────────────────
test('Ready Sample Dispatch: created and progresses to Dispatched with no photograph on any item', async () => {
  const fake = makeFakeDb()
  const { sample, items } = await newSample(fake, { workflow: 'READY_DISPATCH', items: [item('S1', 2, 'JUTE'), item('S2', 3, 'MATERIAL')] })
  assert.equal(items.length, 2); assert.equal(fake.tables.media.length, 0)
  assert.ok((await adv(fake, sample.id, 'READY_TO_DISPATCH')).ok)
  const d = await dispatch(fake, sample.id, items.map((i, n) => ({ sampleItemId: i.id, quantity: n + 2 })))
  assert.ok(d.ok)
  // The courier receipt is a separate, existing rule (not a sample photograph) and is unchanged.
  assert.equal((await adv(fake, sample.id, 'DISPATCHED')).code, 'COURIER_DOCUMENT_REQUIRED')
  await R.registerSampleMedia({ sampleOrderId: sample.id, target: { kind: 'COURIER_DOCUMENT', dispatchId: d.dispatchId }, blobPath: 'crafttrack/sample-orders/x/slip.jpg', actor: 'a' }, { db: fake.db })
  assert.ok((await adv(fake, sample.id, 'DISPATCHED')).ok)
  assert.equal(fake.tables.media.filter((m) => m.kind === 'ITEM_PHOTO').length, 0, 'finished with zero item photographs')
  const v = await customerView(fake, sample)
  assert.ok(v.items.every((i) => i.photos.length === 0))
})

test('Customer Sample Request: created and progresses to Dispatched with no photograph on any item', async () => {
  const fake = makeFakeDb()
  const { sample, items } = await newSample(fake, { items: [item('Rug A', 5), item('Rug B', 2)] })
  for (const to of ['PREPARATION', 'QUALITY_CHECK']) assert.ok((await adv(fake, sample.id, to)).ok, to)
  assert.ok((await R.recordQualityCheck({ sampleOrderId: sample.id, result: 'PASS', actor: 'a' }, { db: fake.db })).ok)
  for (const to of ['READY_FOR_DISPATCH']) assert.ok((await adv(fake, sample.id, to)).ok, to)
  assert.ok((await dispatch(fake, sample.id, items.map((i) => ({ sampleItemId: i.id, quantity: 1 })))).ok)
  assert.ok((await adv(fake, sample.id, 'DISPATCHED')).ok)
  assert.equal(fake.tables.media.length, 0)
  assert.ok((await customerView(fake, sample)).items.every((i) => i.photos.length === 0))
})

// ── creation returns the item ids in submitted order (used to attach photos right after creating) ──
test('creating an order returns its item ids in the order submitted, in both workflows', async () => {
  for (const workflow of ['READY_DISPATCH', 'CUSTOMER_REQUEST']) {
    const fake = makeFakeDb()
    const created = await newSample(fake, { workflow, items: [item('First'), item('Second'), item('Third'), item('Fourth')] })
    assert.equal(created.items.length, 4)
    const byId = new Map(fake.tables.items.map((i) => [i.id, i.productName]))
    assert.deepEqual(created.items.map((i) => byId.get(i.id)), ['First', 'Second', 'Third', 'Fourth'], workflow)
    assert.equal(new Set(created.items.map((i) => i.id)).size, 4)
  }
})

// ── per item, publish-only visibility, replace and remove ─────────────────────
test('each item has its own photograph; the customer sees only photographs the admin published, in both workflows', async () => {
  for (const workflow of ['READY_DISPATCH', 'CUSTOMER_REQUEST']) {
    const fake = makeFakeDb()
    const { sample, items } = await newSample(fake, { workflow, items: [item('A'), item('B'), item('C')] })
    const a = await photo(fake, sample.id, items[0].id), b = await photo(fake, sample.id, items[1].id) // item C: none
    assert.ok(a.ok && b.ok)
    assert.ok((await customerView(fake, sample)).items.every((i) => i.photos.length === 0), `${workflow}: uploaded but unpublished is invisible`)
    await R.setSampleMediaPublished({ sampleOrderId: sample.id, mediaId: a.mediaId, published: true, actor: 'a' }, { db: fake.db })
    const v = await customerView(fake, sample)
    assert.deepEqual(v.items.map((i) => i.photos.length), [1, 0, 0], `${workflow}: only the published photograph of item A`)
    await R.setSampleMediaPublished({ sampleOrderId: sample.id, mediaId: a.mediaId, published: false, actor: 'a' }, { db: fake.db })
    assert.ok((await customerView(fake, sample)).items.every((i) => i.photos.length === 0), `${workflow}: hiding it again`)
  }
})

test('removing an item photograph deletes it, returns its stored path, and it is gone for the customer', async () => {
  for (const workflow of ['READY_DISPATCH', 'CUSTOMER_REQUEST']) {
    const fake = makeFakeDb()
    const { sample, items } = await newSample(fake, { workflow, items: [item('A'), item('B')] })
    const a = await photo(fake, sample.id, items[0].id, 'keep'), b = await photo(fake, sample.id, items[1].id, 'drop')
    for (const m of [a, b]) await R.setSampleMediaPublished({ sampleOrderId: sample.id, mediaId: m.mediaId, published: true, actor: 'a' }, { db: fake.db })
    assert.deepEqual((await customerView(fake, sample)).items.map((i) => i.photos.length), [1, 1])
    const r = await R.removeSampleItemPhoto({ sampleOrderId: sample.id, mediaId: b.mediaId, actor: 'a' }, { db: fake.db })
    assert.ok(r.ok); assert.match(r.blobPath, /drop-/)
    assert.deepEqual((await customerView(fake, sample)).items.map((i) => i.photos.length), [1, 0], `${workflow}: only the removed one disappears`)
    assert.equal(fake.tables.media.length, 1)
    assert.equal((await R.removeSampleItemPhoto({ sampleOrderId: sample.id, mediaId: b.mediaId, actor: 'a' }, { db: fake.db })).code, 'NOT_FOUND', 'second removal')
    // the order itself is unaffected and can still progress
    if (workflow === 'READY_DISPATCH') assert.ok((await adv(fake, sample.id, 'READY_TO_DISPATCH')).ok)
  }
})

test('removal is limited: only ITEM photographs, only this order, never on a closed order', async () => {
  const fake = makeFakeDb()
  const one = await newSample(fake, { workflow: 'READY_DISPATCH', items: [item('A')] })
  const two = await newSample(fake, { workflow: 'READY_DISPATCH', items: [item('B')] })
  const mine = await photo(fake, one.sample.id, one.items[0].id)
  assert.equal((await R.removeSampleItemPhoto({ sampleOrderId: two.sample.id, mediaId: mine.mediaId, actor: 'a' }, { db: fake.db })).code, 'NOT_FOUND', 'another order\'s photograph')
  assert.equal((await R.removeSampleItemPhoto({ sampleOrderId: 'nope', mediaId: mine.mediaId, actor: 'a' }, { db: fake.db })).code, 'NOT_FOUND')
  assert.ok((await adv(fake, one.sample.id, 'READY_TO_DISPATCH')).ok)
  const d = await dispatch(fake, one.sample.id, [{ sampleItemId: one.items[0].id, quantity: 1 }])
  assert.ok(d.ok, 'setup: the dispatch exists')
  const slip = await R.registerSampleMedia({ sampleOrderId: one.sample.id, target: { kind: 'COURIER_DOCUMENT', dispatchId: d.dispatchId }, blobPath: 'crafttrack/sample-orders/x/slip.jpg', actor: 'a' }, { db: fake.db })
  assert.ok(slip.ok, 'setup: the courier receipt is really registered, so the next assertion is meaningful')
  assert.equal((await R.removeSampleItemPhoto({ sampleOrderId: one.sample.id, mediaId: slip.mediaId, actor: 'a' }, { db: fake.db })).code, 'NOT_FOUND', 'a courier receipt is not an item photograph')
  fake.tables.orders.find((o) => o.id === one.sample.id).closedAt = NOW
  assert.equal((await R.removeSampleItemPhoto({ sampleOrderId: one.sample.id, mediaId: mine.mediaId, actor: 'a' }, { db: fake.db })).code, 'CLOSED')
  assert.equal(fake.tables.media.filter((m) => m.kind === 'ITEM_PHOTO').length, 1, 'nothing was deleted')
  assert.equal(fake.tables.media.filter((m) => m.kind === 'COURIER_DOCUMENT').length, 1, 'the courier receipt is untouched')
})

test('replacing = upload the new photograph, then remove the old one; the replacement is private until published', async () => {
  const fake = makeFakeDb()
  const { sample, items } = await newSample(fake, { workflow: 'READY_DISPATCH', items: [item('A')] })
  const old = await photo(fake, sample.id, items[0].id, 'old')
  await R.setSampleMediaPublished({ sampleOrderId: sample.id, mediaId: old.mediaId, published: true, actor: 'a' }, { db: fake.db })
  assert.equal((await customerView(fake, sample)).items[0].photos.length, 1)
  const fresh = await photo(fake, sample.id, items[0].id, 'new')
  assert.ok((await R.removeSampleItemPhoto({ sampleOrderId: sample.id, mediaId: old.mediaId, actor: 'a' }, { db: fake.db })).ok)
  assert.equal(fake.tables.media.length, 1); assert.match(fake.tables.media[0].blobPath, /new-/)
  assert.equal(fake.tables.media[0].isPublished, false)
  assert.equal((await customerView(fake, sample)).items[0].photos.length, 0, 'the new photograph is not visible until the admin publishes it')
  assert.ok(fresh.ok)
})

// ── private file deletion (best effort, never throws) ─────────────────────────
test('deletePrivateMedia: supabase driver sends an authenticated DELETE to the exact object; failures are reported, never thrown', async () => {
  const cfg = { ok: true, driver: 'supabase', baseUrl: 'https://ctzefnrapgupdqhvpzns.supabase.co', serviceKey: 'SERVICE-KEY-FAKE', bucket: 'b' }
  const realFetch = globalThis.fetch
  const calls = []
  try {
    for (const [status, expected] of [[200, true], [404, true], [500, false]]) {
      globalThis.fetch = async (url, init) => { calls.push({ url, init }); return { ok: status >= 200 && status < 300, status } }
      assert.equal(await MS.deletePrivateMedia(cfg, 'crafttrack/sample-orders/o1/a.jpg'), expected, String(status))
    }
    assert.equal(calls[0].url, 'https://ctzefnrapgupdqhvpzns.supabase.co/storage/v1/object/b/crafttrack/sample-orders/o1/a.jpg')
    assert.equal(calls[0].init.method, 'DELETE'); assert.equal(calls[0].init.headers.Authorization, 'Bearer SERVICE-KEY-FAKE')
    const before = calls.length
    assert.equal(await MS.deletePrivateMedia(cfg, '../etc/passwd'), false); assert.equal(await MS.deletePrivateMedia(cfg, 'a//b'), false)
    assert.equal(calls.length, before, 'an unsafe path never reaches the network')
    globalThis.fetch = async () => { throw new Error('network down') }
    assert.equal(await MS.deletePrivateMedia(cfg, 'crafttrack/x.jpg'), false)
  } finally { globalThis.fetch = realFetch }
})

// ── UI wiring (static: the screens, routes and rules that implement the requirements) ──
test('UI: every item in the create form has the optional picker with preview, replace, remove and Skip for now', () => {
  const picker = read('components/crafttrack/samples/ItemPhotoPicker.tsx')
  assert.match(picker, /SAMPLE_PHOTO_ACCEPT/); assert.match(picker, /Skip for now/); assert.match(picker, />Replace</); assert.match(picker, />Remove</)
  assert.match(picker, /URL\.createObjectURL/); assert.match(picker, /URL\.revokeObjectURL/); assert.match(picker, /<img /)
  assert.ok(!/\brequired\b/.test(picker.replace(/\/\*[\s\S]*?\*\//g, '')), 'the file input is never required')
  const form = read('components/crafttrack/samples/NewSampleForm.tsx')
  assert.match(form, /<ItemPhotoPicker/); assert.match(form, /photo: File \| null/)
  assert.ok(!/photo.*required|required.*photo/i.test(form), 'the form never requires a photograph')
  assert.match(form, /kind', 'ITEM_PHOTO'/); assert.match(form, /setCreated/, 'a failed upload keeps the created order and offers to open it')
  assert.ok(form.indexOf("fetch('/api/admin/crafttrack/samples'") < form.indexOf("fd.set('kind', 'ITEM_PHOTO')"), 'photos are uploaded only after the order exists')
})

test('UI: the order workspace offers per-item upload, replace and remove (upload first, then remove the old one)', () => {
  const ws = read('components/crafttrack/samples/AdminSampleWorkspace.tsx')
  assert.match(ws, /<ItemPhotoPicker/); assert.match(ws, /Replace current photograph/); assert.match(ws, /Upload this photograph/); assert.match(ws, /'DELETE'/)
  const fn = ws.slice(ws.indexOf('async function uploadItemPhoto'), ws.indexOf('const MediaList'))
  assert.ok(fn.indexOf("'POST'") > -1 && fn.indexOf("'POST'") < fn.indexOf("'DELETE'"), 'POST the new file before deleting the old one')
  assert.match(fn, /if \(!\(await call\([^)]*'POST'[^)]*\)\)\) return/, 'a failed upload stops before anything is removed')
  assert.ok(!/accept="image\/\*"[^>]*ITEM_PHOTO/.test(ws), 'item photographs no longer use the open-ended image/* chooser')
})

test('no code path still requires a sample photograph', () => {
  const walk = (dir) => readdirSync(resolve(ROOT, dir)).flatMap((n) => { const p = `${dir}/${n}`; return statSync(resolve(ROOT, p)).isDirectory() ? walk(p) : [p] })
  const offenders = ['lib/crafttrack', 'app', 'components/crafttrack'].flatMap(walk).filter((f) => /\.(ts|tsx)$/.test(f)).filter((f) => /PHOTO_REQUIRED/.test(read(f)))
  assert.deepEqual(offenders, [])
  const media = read('app/api/admin/crafttrack/samples/[sampleId]/media/[mediaId]/route.ts')
  assert.match(media, /export async function DELETE/); assert.match(media, /adminGate\(\)/)
})

// ── SERVER-side enforcement: exactly JPG, JPEG, PNG and WebP, on the real bytes ─────────────
const bytes = (...b) => Uint8Array.from(b)
const ascii = (s) => [...s].map((c) => c.charCodeAt(0))
const pad = (a, n = 64) => Uint8Array.from([...a, ...new Array(Math.max(0, n - a.length)).fill(0)])
const SIG = {
  jpeg: pad([0xff, 0xd8, 0xff, 0xe0, 0, 16, ...ascii('JFIF')]),
  png: pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, ...ascii('IHDR')]),
  webp: pad([...ascii('RIFF'), 0x24, 0, 0, 0, ...ascii('WEBP'), ...ascii('VP8 ')]),
  gif: pad(ascii('GIF89a')),
  avif: pad([0, 0, 0, 0x1c, ...ascii('ftypavif')]),
  heic: pad([0, 0, 0, 0x18, ...ascii('ftypheic')]),
  pdf: pad(ascii('%PDF-1.7')),
  svg: pad(ascii('<svg xmlns="http://www.w3.org/2000/svg"/>')),
  html: pad(ascii('<html><script>alert(1)</script>')),
  bmp: pad(ascii('BM')),
  exe: pad(ascii('MZ')),
}

test('signature detection: only real JPEG, PNG and WebP bytes are recognised', () => {
  assert.equal(P.detectSampleImageFormat(SIG.jpeg), 'jpeg'); assert.equal(P.detectSampleImageFormat(SIG.png), 'png'); assert.equal(P.detectSampleImageFormat(SIG.webp), 'webp')
  for (const k of ['gif', 'avif', 'heic', 'pdf', 'svg', 'html', 'bmp', 'exe']) assert.equal(P.detectSampleImageFormat(SIG[k]), null, k)
  assert.equal(P.detectSampleImageFormat(new Uint8Array()), null); assert.equal(P.detectSampleImageFormat(bytes(0xff, 0xd8)), null, 'truncated JPEG header')
  assert.equal(P.detectSampleImageFormat(pad([...ascii('RIFF'), 0, 0, 0, 0, ...ascii('WAVE')])), null, 'a RIFF container that is not WebP')
})

test('server validation: type, size and signature must agree; spoofed and renamed files are refused', () => {
  const v = (name, type, head, size = 5000) => P.validateSampleImageUpload({ name, type, size }, head)
  assert.equal(v('a.jpg', 'image/jpeg', SIG.jpeg), null); assert.equal(v('a.jpeg', 'image/jpeg', SIG.jpeg), null)
  assert.equal(v('a.png', 'image/png', SIG.png), null); assert.equal(v('a.webp', 'image/webp', SIG.webp), null)
  assert.equal(v('camera.jpg', '', SIG.jpeg), null, 'blank declared type is fine with an allowed extension and a matching signature')
  assert.ok(v('camera.gif', '', SIG.gif), 'blank type + disallowed extension')
  assert.ok(v('camera.jpg', '', SIG.gif), 'blank type + allowed extension but a GIF inside')
  for (const [k, head, type] of [['gif', SIG.gif, 'image/gif'], ['avif', SIG.avif, 'image/avif'], ['heic', SIG.heic, 'image/heic'], ['svg', SIG.svg, 'image/svg+xml'], ['pdf', SIG.pdf, 'application/pdf']]) assert.ok(v(`a.${k}`, type, head), `${k} by its honest type`)
  for (const k of ['gif', 'avif', 'heic', 'pdf', 'svg', 'html', 'bmp', 'exe']) {
    assert.ok(v('photo.jpg', 'image/jpeg', SIG[k]), `a ${k} renamed .jpg and declared image/jpeg`)
    assert.ok(v('photo.png', 'image/png', SIG[k]), `a ${k} renamed .png and declared image/png`)
  }
  assert.ok(v('a.png', 'image/png', SIG.jpeg), 'declared PNG but the bytes are JPEG')
  assert.ok(v('a.webp', 'image/webp', SIG.png), 'declared WebP but the bytes are PNG')
  assert.ok(v('a.jpg', 'image/jpeg', SIG.jpeg, 0), 'empty'); assert.ok(v('a.jpg', 'image/jpeg', SIG.jpeg, P.SAMPLE_PHOTO_MAX_BYTES + 1), 'over 8MB')
})

test('storeSampleImage (the real upload helper): the four formats are stored; GIF, AVIF and every spoof are refused with 400 BEFORE anything reaches storage', async () => {
  const saved = { ...process.env }, realFetch = globalThis.fetch
  Object.assign(process.env, { CRAFTTRACK_MEDIA_DRIVER: 'supabase', CRAFTTRACK_STORAGE_SUPABASE_URL: 'https://ctzefnrapgupdqhvpzns.supabase.co', CRAFTTRACK_STORAGE_SUPABASE_SERVICE_KEY: 'FAKE-SERVICE-KEY', CRAFTTRACK_STORAGE_SUPABASE_BUCKET: 'fake-bucket' })
  delete process.env.VERCEL_ENV
  const stored = []
  globalThis.fetch = async (url, init) => { stored.push({ url: String(url), method: init?.method }); return { ok: true, status: 200 } }
  try {
    const { storeSampleImage } = jiti('../lib/crafttrack/samples/route-helpers.ts')
    const file = (name, type, head) => new File([head], name, { type })
    for (const [name, type, head] of [['a.jpg', 'image/jpeg', SIG.jpeg], ['a.jpeg', 'image/jpeg', SIG.jpeg], ['a.png', 'image/png', SIG.png], ['a.webp', 'image/webp', SIG.webp]]) {
      const before = stored.length
      const r = await storeSampleImage('order-1', file(name, type, head))
      assert.equal(r.ok, true, `${name} must be accepted`); assert.match(r.blobPath, /^crafttrack\/sample-orders\/order-1\/.+/)
      assert.equal(stored.length, before + 1, `${name} reached storage exactly once`)
    }
    const refused = [['a.gif', 'image/gif', SIG.gif], ['a.avif', 'image/avif', SIG.avif], ['a.heic', 'image/heic', SIG.heic], ['a.svg', 'image/svg+xml', SIG.svg], ['a.pdf', 'application/pdf', SIG.pdf],
      ['renamed.jpg', 'image/jpeg', SIG.gif], ['renamed.png', 'image/png', SIG.avif], ['evil.jpg', 'image/jpeg', SIG.html], ['liar.png', 'image/png', SIG.jpeg], ['blank.jpg', '', SIG.gif], ['empty.jpg', 'image/jpeg', new Uint8Array()]]
    const before = stored.length
    for (const [name, type, head] of refused) {
      const r = await storeSampleImage('order-1', file(name, type, head))
      assert.equal(r.ok, false, `${name} (${type || 'no type'}) must be refused`)
      assert.equal(r.response.status, 400, name); assert.match((await r.response.json()).error, /JPG, JPEG, PNG or WebP|empty/, name)
    }
    assert.equal(stored.length, before, 'not one refused file reached storage')
    assert.equal((await storeSampleImage('order-1', 'not-a-file')).response.status, 400)
    assert.equal((await storeSampleImage('order-1', undefined)).response.status, 400)
    const big = new File([new Uint8Array(P.SAMPLE_PHOTO_MAX_BYTES + 1).fill(0).map((_, i) => (i < SIG.png.length ? SIG.png[i] : 0))], 'big.png', { type: 'image/png' })
    assert.equal((await storeSampleImage('order-1', big)).response.status, 400, 'over 8MB')
  } finally { globalThis.fetch = realFetch; for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved) }
})

test('the old open-ended server allow-list is gone', () => {
  const src = read('lib/crafttrack/samples/route-helpers.ts')
  assert.ok(!/image\/gif|image\/avif|IMAGE_TYPES/.test(src), 'no GIF/AVIF allowance remains in the upload helper')
  assert.match(src, /validateSampleImageUpload/)
  assert.ok(!/image\/gif|image\/avif/.test(read('lib/crafttrack/samples/photo-rules.ts').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')), 'photo-rules never lists GIF/AVIF as allowed')
})
