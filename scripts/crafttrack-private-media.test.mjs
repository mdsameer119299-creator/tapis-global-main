// Private production-update photo storage: driver selection and media authorization.
// Run: tsx --tsconfig scripts/tsconfig.render.json scripts/crafttrack-private-media.test.mjs
//
// Real route handlers and the real storage module run here. Only the outside world is replaced:
// Prisma, session verification, next/headers, next/server and @vercel/blob are in-memory fakes and
// fetch is stubbed, so no database, Vercel Blob store or Supabase project is ever contacted.

import { createRequire } from 'module'
import { fileURLToPath } from 'url'
import { dirname, resolve } from 'path'
import { readFileSync, existsSync } from 'fs'

const require = createRequire(import.meta.url)
const Module = require('module')
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

let pass = 0, fail = 0
const ok = (name, condition, detail = '') => {
  if (condition) { pass++; console.log(`  ok  ${name}`) }
  else { fail++; console.log(`  FAIL ${name} ${detail}`) }
}

// ---------------------------------------------------------------------------------------------
// In-memory world
// ---------------------------------------------------------------------------------------------
const state = {}
function reset() {
  Object.assign(state, {
    cookies: {},
    sessions: {},
    media: {},
    updates: {},
    created: [],
    blobPuts: [],
    blobGets: [],
    blobGetResult: null,
    blobPutError: null,
    fetchCalls: [],
    fetchHandler: null,
  })
}
reset()

const SERVICE_KEY = 'sbp_service_key_not_a_real_secret_0123456789'
const STAGING_URL = 'https://stagingrefexample.supabase.co'
const BLOB_TOKEN = 'vercel_blob_rw_not_a_real_token'
const BYTES = 'photo-bytes'

const mocks = new Map()
mocks.set('next/server', { NextResponse: { json: (body, init) => Response.json(body, init) } })
mocks.set('next/headers', { cookies: () => ({ get: (name) => (state.cookies[name] ? { name, value: state.cookies[name] } : undefined) }) })
mocks.set('@vercel/blob', {
  put: async (path, file, opts) => {
    if (state.blobPutError) throw state.blobPutError
    state.blobPuts.push({ path, opts })
    return { pathname: path }
  },
  get: async (path, opts) => {
    state.blobGets.push({ path, opts })
    return state.blobGetResult
  },
})
const sessionMock = {
  CUSTOMER_SESSION_COOKIE: 'crafttrack_session',
  ADMIN_SESSION_COOKIE: 'crafttrack_admin_session',
  verifyCustomerSession: async (token) => state.sessions[token]?.type === 'customer' ? state.sessions[token] : null,
  verifyAdminSession: async (token) => state.sessions[token]?.type === 'admin' ? state.sessions[token] : null,
}
mocks.set('@/lib/crafttrack/session', sessionMock)
mocks.set(resolve(ROOT, 'lib/crafttrack/session'), sessionMock)
mocks.set('@/lib/prisma', {
  prisma: {
    productionUpdate: { findUnique: async ({ where }) => state.updates[where.id] ?? null },
    productionUpdateMedia: {
      findUnique: async ({ where }) => state.media[where.id] ?? null,
      count: async () => state.created.length,
      create: async ({ data }) => { const row = { id: `media-${state.created.length + 1}`, ...data }; state.created.push(row); return row },
    },
  },
})

const originalLoad = Module._load
Module._load = function (request, parent, isMain) {
  if (mocks.has(request)) return mocks.get(request)
  if (request.startsWith('.') || request.startsWith('/') || request.startsWith('@/')) {
    try {
      const resolved = Module._resolveFilename(request, parent, isMain).replace(/\.(ts|tsx|js)$/, '')
      if (mocks.has(resolved)) return mocks.get(resolved)
    } catch { /* fall through to the real loader */ }
  }
  return originalLoad.apply(this, arguments)
}

const realFetch = globalThis.fetch
globalThis.fetch = async (url, init = {}) => {
  state.fetchCalls.push({ url: String(url), method: init.method ?? 'GET', headers: init.headers ?? {}, body: init.body })
  if (!state.fetchHandler) throw new Error(`unexpected network call to ${url}`)
  return state.fetchHandler(String(url), init)
}

// ---------------------------------------------------------------------------------------------
// Environment helpers
// ---------------------------------------------------------------------------------------------
const ENV_KEYS = [
  'CRAFTTRACK_MEDIA_DRIVER', 'CRAFTTRACK_PRIVATE_BLOB_READ_WRITE_TOKEN', 'VERCEL_ENV',
  'CRAFTTRACK_STORAGE_SUPABASE_URL', 'CRAFTTRACK_STORAGE_SUPABASE_SERVICE_KEY', 'CRAFTTRACK_STORAGE_SUPABASE_BUCKET',
]
function setEnv(values = {}) {
  for (const key of ENV_KEYS) delete process.env[key]
  Object.assign(process.env, values)
}
const BLOB_ENV = { CRAFTTRACK_PRIVATE_BLOB_READ_WRITE_TOKEN: BLOB_TOKEN }
const SUPABASE_ENV = {
  CRAFTTRACK_MEDIA_DRIVER: 'supabase',
  CRAFTTRACK_STORAGE_SUPABASE_URL: STAGING_URL,
  CRAFTTRACK_STORAGE_SUPABASE_SERVICE_KEY: SERVICE_KEY,
  VERCEL_ENV: 'preview',
}

function blobHasPhoto() {
  state.blobGetResult = { statusCode: 200, stream: new Response(BYTES).body, blob: { contentType: 'image/png' } }
}
function supabaseHasPhoto() {
  state.fetchHandler = async () => new Response(BYTES, { status: 200, headers: { 'content-type': 'image/jpeg' } })
}
function supabaseMissingPhoto() {
  state.fetchHandler = async () => new Response('{"statusCode":"404","error":"not_found"}', { status: 400 })
}
function supabaseUploadOk() {
  state.fetchHandler = async () => new Response('{"Key":"ok"}', { status: 200 })
}

const customerSession = (customerId, orderId) => orderId
  ? { type: 'customer', scope: 'order', customerId, orderId }
  : { type: 'customer', scope: 'account', customerId }

function addMedia(overrides = {}) {
  const media = {
    id: 'media-1',
    blobPath: 'crafttrack/production-updates/update-1/photo.png',
    isPublished: true,
    update: { publishedAt: new Date('2026-12-01T00:00:00Z'), stage: { journey: { order: { id: 'order-A', customerId: 'cust-A' } } } },
    ...overrides,
  }
  state.media[media.id] = media
  return media
}
const loginCustomer = (session) => { state.cookies.crafttrack_session = 'customer-token'; state.sessions['customer-token'] = session }
const loginAdmin = () => { state.cookies.crafttrack_admin_session = 'admin-token'; state.sessions['admin-token'] = { type: 'admin', adminId: 'admin-1', email: 'admin@example.test' } }

const customerRoute = require('../app/api/crafttrack/production-update-media/[mediaId]/route.ts')
const adminReadRoute = require('../app/api/admin/crafttrack/updates/media/[mediaId]/route.ts')
const uploadRoute = require('../app/api/admin/crafttrack/updates/[updateId]/media/route.ts')
let storage = null
try { storage = require('../lib/crafttrack/media-storage.ts') } catch (error) { console.log(`  (media-storage module not loadable yet: ${String(error.message).split('\n')[0]})`) }

const getCustomer = (mediaId = 'media-1') => customerRoute.GET(new Request('http://localhost/x'), { params: { mediaId } })
const getAdmin = (mediaId = 'media-1') => adminReadRoute.GET(new Request('http://localhost/x'), { params: { mediaId } })
function uploadRequest({ type = 'image/png', size = 16, caption } = {}) {
  const form = new FormData()
  form.set('file', new File([new Uint8Array(size)], 'site photo.png', { type }))
  if (caption !== undefined) form.set('caption', caption)
  return uploadRoute.POST(new Request('http://localhost/x', { method: 'POST', body: form }), { params: { updateId: 'update-1' } })
}
const noStorageCalls = () => state.blobGets.length === 0 && state.blobPuts.length === 0 && state.fetchCalls.length === 0

// ---------------------------------------------------------------------------------------------
console.log('driver selection (resolveMediaStorage)')
{
  const r = (env) => storage ? storage.resolveMediaStorage(env) : { ok: 'module-missing' }
  const unset = r({ CRAFTTRACK_PRIVATE_BLOB_READ_WRITE_TOKEN: BLOB_TOKEN })
  ok('unset driver selects Vercel Blob with the private token', unset.ok === true && unset.driver === 'vercel-blob' && unset.token === BLOB_TOKEN)
  ok('blank driver selects Vercel Blob', r({ CRAFTTRACK_MEDIA_DRIVER: '   ', CRAFTTRACK_PRIVATE_BLOB_READ_WRITE_TOKEN: BLOB_TOKEN }).driver === 'vercel-blob')
  ok('explicit vercel-blob selects Vercel Blob', r({ CRAFTTRACK_MEDIA_DRIVER: 'vercel-blob', CRAFTTRACK_PRIVATE_BLOB_READ_WRITE_TOKEN: BLOB_TOKEN }).driver === 'vercel-blob')
  ok('default driver without a token is "not configured"', r({}).ok === false && r({}).reason === 'not-configured')
  ok('default driver ignores any Supabase settings', r({ ...SUPABASE_ENV, CRAFTTRACK_MEDIA_DRIVER: undefined, CRAFTTRACK_PRIVATE_BLOB_READ_WRITE_TOKEN: BLOB_TOKEN }).driver === 'vercel-blob')
  ok('the public BLOB_READ_WRITE_TOKEN is never used for private media', r({ BLOB_READ_WRITE_TOKEN: 'public-store-token' }).ok === false)

  const sb = r(SUPABASE_ENV)
  ok('supabase driver resolves when explicitly configured for staging', sb.ok === true && sb.driver === 'supabase' && sb.baseUrl === STAGING_URL && sb.serviceKey === SERVICE_KEY)
  ok('supabase bucket defaults to a dedicated private bucket', sb.bucket === 'crafttrack-production-updates')
  ok('supabase bucket can be overridden', r({ ...SUPABASE_ENV, CRAFTTRACK_STORAGE_SUPABASE_BUCKET: 'my-bucket' }).bucket === 'my-bucket')
  ok('supabase driver accepts any non-production VERCEL_ENV (local dev)', r({ ...SUPABASE_ENV, VERCEL_ENV: undefined }).ok === true)
  ok('trailing slash on the project URL is removed', r({ ...SUPABASE_ENV, CRAFTTRACK_STORAGE_SUPABASE_URL: `${STAGING_URL}/` }).baseUrl === STAGING_URL)
  ok('driver name is case- and whitespace-insensitive', r({ ...SUPABASE_ENV, CRAFTTRACK_MEDIA_DRIVER: ' Supabase ' }).driver === 'supabase')
  ok('supabase without a URL is not configured', r({ ...SUPABASE_ENV, CRAFTTRACK_STORAGE_SUPABASE_URL: '' }).ok === false)
  ok('supabase without a service key is not configured', r({ ...SUPABASE_ENV, CRAFTTRACK_STORAGE_SUPABASE_SERVICE_KEY: '' }).ok === false)
  ok('supabase over plain http is refused', r({ ...SUPABASE_ENV, CRAFTTRACK_STORAGE_SUPABASE_URL: 'http://stagingrefexample.supabase.co' }).ok === false)
  ok('a non-Supabase host is refused', r({ ...SUPABASE_ENV, CRAFTTRACK_STORAGE_SUPABASE_URL: 'https://evil.example.com' }).ok === false)
  ok('a look-alike Supabase host is refused', r({ ...SUPABASE_ENV, CRAFTTRACK_STORAGE_SUPABASE_URL: 'https://x.supabase.co.evil.example.com' }).ok === false)
  ok('a URL carrying credentials is refused', r({ ...SUPABASE_ENV, CRAFTTRACK_STORAGE_SUPABASE_URL: 'https://user:pw@stagingrefexample.supabase.co' }).ok === false)
  const prod = r({ ...SUPABASE_ENV, VERCEL_ENV: 'production' })
  ok('supabase driver is refused in the production environment', prod.ok === false && prod.reason === 'supabase-in-production')
  const unknown = r({ CRAFTTRACK_MEDIA_DRIVER: 's3', CRAFTTRACK_PRIVATE_BLOB_READ_WRITE_TOKEN: BLOB_TOKEN })
  ok('an unknown driver fails closed instead of falling back to Vercel Blob', unknown.ok === false && unknown.reason === 'invalid-driver')
}

// ---------------------------------------------------------------------------------------------
console.log('Vercel Blob driver (default) - behaviour unchanged')
{
  reset(); setEnv(BLOB_ENV); addMedia(); loginCustomer(customerSession('cust-A')); blobHasPhoto()
  const res = await getCustomer()
  ok('customer read streams the private blob', res.status === 200 && (await res.text()) === BYTES)
  ok('read uses access:private with the private token', state.blobGets.length === 1 && state.blobGets[0].opts.access === 'private' && state.blobGets[0].opts.token === BLOB_TOKEN)
  ok('read looks up the stored path', state.blobGets[0]?.path === 'crafttrack/production-updates/update-1/photo.png')
  ok('read never touches the network', state.fetchCalls.length === 0)
  ok('response is private, uncached and nosniff', res.headers.get('Cache-Control') === 'private, no-store, max-age=0' && res.headers.get('X-Content-Type-Options') === 'nosniff' && res.headers.get('Content-Type') === 'image/png')
}
{
  reset(); setEnv({}); addMedia(); loginCustomer(customerSession('cust-A'))
  const res = await getCustomer()
  ok('missing private token -> 503 and no storage call', res.status === 503 && noStorageCalls())
}
{
  reset(); setEnv(BLOB_ENV); addMedia(); loginCustomer(customerSession('cust-A')); state.blobGetResult = { statusCode: 304, stream: null, blob: {} }
  ok('blob not served (non-200) -> 404', (await getCustomer()).status === 404)
  state.blobGetResult = null
  ok('blob missing -> 404', (await getCustomer()).status === 404)
}
{
  reset(); setEnv(BLOB_ENV); state.updates['update-1'] = { id: 'update-1' }; loginAdmin()
  const res = await uploadRequest({ caption: '  Cutting started  ' })
  const body = await res.json()
  ok('upload stores a private blob and a DB row', res.status === 201 && state.blobPuts.length === 1 && state.created.length === 1)
  ok('upload uses access:private with the private token', state.blobPuts[0]?.opts.access === 'private' && state.blobPuts[0]?.opts.token === BLOB_TOKEN)
  ok('upload path is namespaced by update id and sanitised', /^crafttrack\/production-updates\/update-1\/[0-9a-f-]{36}-site-photo\.png$/.test(state.blobPuts[0]?.path))
  ok('DB row keeps the stored pathname, trimmed caption and uploader', state.created[0]?.blobPath === state.blobPuts[0]?.path && state.created[0]?.caption === 'Cutting started' && state.created[0]?.uploadedBy === 'admin@example.test')
  ok('upload response exposes no URL or token', !JSON.stringify(body).includes(BLOB_TOKEN) && !/https?:\/\//.test(JSON.stringify(body)))
  ok('upload never touches the network', state.fetchCalls.length === 0)
}
{
  reset(); setEnv({}); state.updates['update-1'] = { id: 'update-1' }; loginAdmin()
  const res = await uploadRequest()
  const body = await res.json()
  ok('upload without private token -> 503 with the existing message', res.status === 503 && body.error === 'Private CraftTrack photo storage is not configured on this environment.')
  ok('upload without private token stores nothing', noStorageCalls() && state.created.length === 0)
}
{
  reset(); setEnv(BLOB_ENV); state.updates['update-1'] = { id: 'update-1' }; loginAdmin(); state.blobPutError = new Error('blob down')
  const quiet = console.error; console.error = () => {}
  const res = await uploadRequest()
  console.error = quiet
  ok('blob upload failure -> 502 and no DB row', res.status === 502 && state.created.length === 0)
}

// ---------------------------------------------------------------------------------------------
console.log('Supabase Storage driver (staging only)')
{
  reset(); setEnv(SUPABASE_ENV); addMedia(); loginCustomer(customerSession('cust-A')); supabaseHasPhoto()
  const res = await getCustomer()
  ok('customer read streams the photo from Supabase Storage', res.status === 200 && (await res.text()) === BYTES)
  const call = state.fetchCalls[0] ?? { url: '', method: '', headers: {} }
  ok('read is exactly one server-side GET', state.fetchCalls.length === 1 && call.method === 'GET')
  ok('read uses the authenticated (private) object endpoint', call.url === `${STAGING_URL}/storage/v1/object/authenticated/crafttrack-production-updates/crafttrack/production-updates/update-1/photo.png`, call.url)
  ok('read never uses a public object URL', !call.url.includes('/object/public/') && !call.url.includes('/sign/'))
  const headers = new Headers(call.headers)
  ok('read authenticates with the server-side service key only', headers.get('authorization') === `Bearer ${SERVICE_KEY}`)
  ok('response is private, uncached and nosniff', res.headers.get('Cache-Control') === 'private, no-store, max-age=0' && res.headers.get('X-Content-Type-Options') === 'nosniff' && res.headers.get('Content-Type') === 'image/jpeg')
  ok('response carries no service key or Supabase URL', ![...res.headers.values()].some((v) => v.includes(SERVICE_KEY) || v.includes('supabase.co')))
  ok('Vercel Blob is not used when the supabase driver is selected', state.blobGets.length === 0 && state.blobPuts.length === 0)
}
{
  reset(); setEnv(SUPABASE_ENV); addMedia(); loginCustomer(customerSession('cust-A')); supabaseMissingPhoto()
  ok('object missing in Supabase -> 404', (await getCustomer()).status === 404)
  state.fetchHandler = async () => new Response('boom', { status: 500 })
  const quiet = console.error; console.error = () => {}
  let outcome = 'returned'
  try { const res = await getCustomer(); outcome = res.status } catch { outcome = 'threw' }
  console.error = quiet
  ok('Supabase server error never returns image bytes (5xx or error)', outcome === 'threw' || outcome >= 500, String(outcome))
}
{
  reset(); setEnv({ ...SUPABASE_ENV, CRAFTTRACK_STORAGE_SUPABASE_SERVICE_KEY: '' }); addMedia(); loginCustomer(customerSession('cust-A'))
  const res = await getCustomer()
  ok('misconfigured supabase driver -> 503, no storage call and no fallback to Blob', res.status === 503 && noStorageCalls())
}
{
  reset(); setEnv({ ...SUPABASE_ENV, VERCEL_ENV: 'production', ...BLOB_ENV }); addMedia(); loginCustomer(customerSession('cust-A'))
  const res = await getCustomer()
  ok('supabase driver in production -> 503, never reads from Supabase or Blob', res.status === 503 && noStorageCalls())
}
for (const bad of ['../secret.png', 'a/../../b.png', '/abs/path.png', 'a//b.png', 'a b.png', 'a\\b.png', '']) {
  reset(); setEnv(SUPABASE_ENV); addMedia({ blobPath: bad }); loginCustomer(customerSession('cust-A')); supabaseHasPhoto()
  const res = await getCustomer()
  ok(`unsafe stored path ${JSON.stringify(bad)} -> 404 and no fetch`, res.status === 404 && state.fetchCalls.length === 0)
}
{
  reset(); setEnv(SUPABASE_ENV); state.updates['update-1'] = { id: 'update-1' }; loginAdmin(); supabaseUploadOk()
  const res = await uploadRequest({ caption: 'Dyeing done' })
  const body = await res.json()
  const call = state.fetchCalls[0] ?? { url: '', method: '', headers: {} }
  ok('upload creates the DB row', res.status === 201 && state.created.length === 1)
  ok('upload is exactly one server-side POST to the private bucket', state.fetchCalls.length === 1 && call.method === 'POST' && call.url.startsWith(`${STAGING_URL}/storage/v1/object/crafttrack-production-updates/crafttrack/production-updates/update-1/`), call.url)
  ok('upload does not use the public endpoint or upsert', !call.url.includes('/public/') && new Headers(call.headers).get('x-upsert') === 'false')
  const headers = new Headers(call.headers)
  ok('upload authenticates with the service key and sends the image type', headers.get('authorization') === `Bearer ${SERVICE_KEY}` && headers.get('content-type') === 'image/png')
  ok('stored pathname is the object path inside the bucket', state.created[0]?.blobPath === call.url.slice(`${STAGING_URL}/storage/v1/object/crafttrack-production-updates/`.length))
  ok('upload response exposes no URL or service key', !JSON.stringify(body).includes(SERVICE_KEY) && !/https?:\/\//.test(JSON.stringify(body)))
  ok('Vercel Blob is not used when the supabase driver is selected', state.blobPuts.length === 0)
}
{
  reset(); setEnv(SUPABASE_ENV); state.updates['update-1'] = { id: 'update-1' }; loginAdmin()
  state.fetchHandler = async () => new Response('{"error":"nope"}', { status: 403 })
  const quiet = console.error; console.error = () => {}
  const res = await uploadRequest()
  console.error = quiet
  const body = await res.text()
  ok('Supabase upload rejection -> 502, no DB row, no key leaked', res.status === 502 && state.created.length === 0 && !body.includes(SERVICE_KEY))
}
{
  reset(); setEnv({ ...SUPABASE_ENV, CRAFTTRACK_STORAGE_SUPABASE_URL: '' }); state.updates['update-1'] = { id: 'update-1' }; loginAdmin()
  const res = await uploadRequest()
  ok('misconfigured supabase upload -> 503, nothing stored, no fallback to Blob', res.status === 503 && noStorageCalls() && state.created.length === 0)
}

// ---------------------------------------------------------------------------------------------
// Authorization must behave identically for both drivers, and storage must not be touched on denial.
// ---------------------------------------------------------------------------------------------
const DRIVERS = [
  ['vercel-blob', BLOB_ENV, blobHasPhoto],
  ['supabase', SUPABASE_ENV, supabaseHasPhoto],
]
for (const [driver, env, seed] of DRIVERS) {
  console.log(`customer authorization - ${driver}`)
  const scenario = (name, { arrange, expect }) => ({ name, arrange, expect })
  const cases = [
    scenario('no session cookie -> 401', { arrange: () => addMedia(), expect: 401 }),
    scenario('unverifiable session token -> 401', { arrange: () => { addMedia(); state.cookies.crafttrack_session = 'forged' }, expect: 401 }),
    scenario('an admin token in the customer cookie -> 401', { arrange: () => { addMedia(); state.cookies.crafttrack_session = 'admin-token'; state.sessions['admin-token'] = { type: 'admin', adminId: 'a', email: 'a@x.test' } }, expect: 401 }),
    scenario('unknown media id -> 404', { arrange: () => loginCustomer(customerSession('cust-A')), expect: 404 }),
    scenario('unpublished media (isPublished=false) -> 404', { arrange: () => { addMedia({ isPublished: false }); loginCustomer(customerSession('cust-A')) }, expect: 404 }),
    scenario('media of an unpublished/draft update -> 404', { arrange: () => { addMedia({ update: { publishedAt: null, stage: { journey: { order: { id: 'order-A', customerId: 'cust-A' } } } } }); loginCustomer(customerSession('cust-A')) }, expect: 404 }),
    scenario("another customer's account session -> 404", { arrange: () => { addMedia(); loginCustomer(customerSession('cust-B')) }, expect: 404 }),
    scenario("order-scoped session for a different order of the same customer -> 404", { arrange: () => { addMedia(); loginCustomer(customerSession('cust-A', 'order-OTHER')) }, expect: 404 }),
    scenario("another customer's order-scoped session -> 404", { arrange: () => { addMedia(); loginCustomer(customerSession('cust-B', 'order-B')) }, expect: 404 }),
    scenario('order-scoped session for the owning order -> 200', { arrange: () => { addMedia(); loginCustomer(customerSession('cust-A', 'order-A')) }, expect: 200 }),
    scenario('account session of the owning customer -> 200', { arrange: () => { addMedia(); loginCustomer(customerSession('cust-A')) }, expect: 200 }),
  ]
  for (const c of cases) {
    reset(); setEnv(env); seed()
    c.arrange()
    const res = await getCustomer()
    ok(c.name, res.status === c.expect, `got ${res.status}`)
    if (c.expect !== 200) ok(`  denied request never reaches storage (${c.name})`, noStorageCalls())
  }

  console.log(`admin authorization - ${driver}`)
  {
    reset(); setEnv(env); seed(); addMedia()
    const res = await getAdmin()
    ok('admin read without an admin session -> 401 and no storage call', res.status === 401 && noStorageCalls())
  }
  {
    reset(); setEnv(env); seed(); addMedia(); loginCustomer(customerSession('cust-A', 'order-A'))
    const res = await getAdmin()
    ok('a customer session cannot use the admin read route -> 401 and no storage call', res.status === 401 && noStorageCalls())
  }
  {
    reset(); setEnv(env); seed(); loginAdmin()
    const res = await getAdmin('nope')
    ok('admin read of unknown media -> 404', res.status === 404 && noStorageCalls())
  }
  {
    reset(); setEnv(env); seed(); addMedia({ isPublished: false, update: { publishedAt: null, stage: { journey: { order: { id: 'order-A', customerId: 'cust-A' } } } } }); loginAdmin()
    const res = await getAdmin()
    ok('admin can preview draft/unpublished photos', res.status === 200 && (await res.text()) === BYTES)
  }

  console.log(`admin upload authorization - ${driver}`)
  {
    reset(); setEnv(env); seed(); state.updates['update-1'] = { id: 'update-1' }
    const res = await uploadRequest()
    ok('upload without an admin session -> 401, nothing stored', res.status === 401 && noStorageCalls() && state.created.length === 0)
  }
  {
    reset(); setEnv(env); seed(); state.updates['update-1'] = { id: 'update-1' }; loginCustomer(customerSession('cust-A', 'order-A'))
    const res = await uploadRequest()
    ok('a customer session cannot upload -> 401, nothing stored', res.status === 401 && noStorageCalls() && state.created.length === 0)
  }
  {
    reset(); setEnv(env); seed(); loginAdmin()
    const res = await uploadRequest()
    ok('upload to an unknown update -> 404, nothing stored', res.status === 404 && noStorageCalls() && state.created.length === 0)
  }
  {
    reset(); setEnv(env); seed(); state.updates['update-1'] = { id: 'update-1' }; loginAdmin()
    const res = await uploadRequest({ type: 'application/pdf' })
    ok('non-image upload -> 400, nothing stored', res.status === 400 && noStorageCalls() && state.created.length === 0)
  }
  {
    reset(); setEnv(env); seed(); state.updates['update-1'] = { id: 'update-1' }; loginAdmin()
    const res = await uploadRequest({ size: 8 * 1024 * 1024 + 1 })
    ok('upload over 8 MB -> 400, nothing stored', res.status === 400 && noStorageCalls() && state.created.length === 0)
  }
}

// ---------------------------------------------------------------------------------------------
console.log('production paths untouched')
{
  const read = (p) => readFileSync(resolve(ROOT, p), 'utf8')
  for (const p of [
    'app/api/admin/crafttrack/stages/[stageId]/media/route.ts',
    'app/api/admin/crafttrack/journeys/[journeyId]/cover/route.ts',
    'app/api/admin/crafttrack/media/[mediaId]/route.ts',
  ]) {
    if (!existsSync(resolve(ROOT, p))) continue
    const source = read(p)
    ok(`${p} still uses the existing public-store token and not the media driver`, !source.includes('media-storage') && !source.includes('CRAFTTRACK_MEDIA_DRIVER') && !source.includes('CRAFTTRACK_STORAGE_SUPABASE'))
  }
  const storageSource = existsSync(resolve(ROOT, 'lib/crafttrack/media-storage.ts')) ? read('lib/crafttrack/media-storage.ts') : ''
  ok('the media driver module never reads the public BLOB_READ_WRITE_TOKEN', storageSource.length > 0 && !/\bBLOB_READ_WRITE_TOKEN\b/.test(storageSource.replace(/CRAFTTRACK_PRIVATE_BLOB_READ_WRITE_TOKEN/g, '')))
  ok('the media driver module never builds a public or signed object URL', storageSource.length > 0 && !storageSource.includes('/object/public/') && !storageSource.includes('/object/sign/') && !storageSource.includes('createSignedUrl'))
  const { execSync } = require('child_process')
  const hits = execSync(`grep -rln "CRAFTTRACK_STORAGE_SUPABASE" app components lib --include=*.ts --include=*.tsx || true`, { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean)
  ok('service credentials are only referenced by the server-side storage module', hits.length === 1 && hits[0] === 'lib/crafttrack/media-storage.ts', hits.join(','))
  ok('no NEXT_PUBLIC variable carries storage credentials', !/NEXT_PUBLIC_[A-Z_]*(STORAGE|SERVICE)/.test(storageSource))
}

globalThis.fetch = realFetch
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
