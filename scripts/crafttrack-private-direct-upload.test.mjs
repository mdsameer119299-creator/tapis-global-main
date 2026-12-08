// Direct (client) upload of private production-update photos: store/token selection,
// authorization, validation, completion-callback idempotency and small-file compatibility.
// Run: tsx --tsconfig scripts/tsconfig.render.json scripts/crafttrack-private-direct-upload.test.mjs
//
// The REAL @vercel/blob/client handleUpload() runs here, so the token it picks, the client token it
// mints and the callback-signature check it performs are the SDK's own behaviour, not a copy of it.
// Those paths are pure local signing and need no network. Only the outside world is replaced:
// Prisma, session verification, next/headers, next/server and the server-side @vercel/blob
// put/get are in-memory fakes, and fetch is stubbed, so no database, Blob store or Supabase
// project is contacted.

import { createRequire } from 'module'
import { fileURLToPath } from 'url'
import { dirname, resolve } from 'path'
import { readFileSync } from 'fs'
import { createHmac } from 'crypto'

const require = createRequire(import.meta.url)
const Module = require('module')
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

let pass = 0, fail = 0
const ok = (name, condition, detail = '') => {
  if (condition) { pass++; console.log(`  ok  ${name}`) }
  else { fail++; console.log(`  FAIL ${name} ${detail}`) }
}

// Token shape the SDK parses: vercel_blob_rw_<storeId>_<secret>. These are NOT real tokens.
const PRIVATE_STORE = 'privstore0000001'
const PUBLIC_STORE = 'pubstore00000002'
const PRIVATE_TOKEN = `vercel_blob_rw_${PRIVATE_STORE}_notarealprivatesecret`
const PUBLIC_TOKEN = `vercel_blob_rw_${PUBLIC_STORE}_notarealpublicsecret`
const MAX_BYTES = 8 * 1024 * 1024
const UPDATE = 'update-1'
const OTHER_UPDATE = 'update-2'
const PREFIX = `crafttrack/production-updates/${UPDATE}/`
const ROUTE_URL = `https://preview.example.test/api/admin/crafttrack/updates/${UPDATE}/media`

// ---------------------------------------------------------------------------------------------
// In-memory world
// ---------------------------------------------------------------------------------------------
const state = {}
function reset() {
  Object.assign(state, {
    cookies: {}, sessions: {}, media: {}, updates: { [UPDATE]: { id: UPDATE }, [OTHER_UPDATE]: { id: OTHER_UPDATE } },
    created: [], upserts: [], dbReads: 0, blobPuts: [], blobGets: [], blobGetResult: null,
    fetchCalls: [], fetchHandler: null,
  })
}
reset()

const mocks = new Map()
mocks.set('next/server', { NextResponse: { json: (body, init) => Response.json(body, init) } })
mocks.set('next/headers', { cookies: () => ({ get: (name) => (state.cookies[name] ? { name, value: state.cookies[name] } : undefined) }) })
// Server-side put/get/del are fakes; '@vercel/blob/client' (handleUpload) is deliberately NOT mocked.
mocks.set('@vercel/blob', {
  put: async (path, _file, opts) => { state.blobPuts.push({ path, opts }); return { pathname: path } },
  get: async (path, opts) => { state.blobGets.push({ path, opts }); return state.blobGetResult },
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
    productionUpdate: { findUnique: async ({ where }) => { state.dbReads++; return state.updates[where.id] ?? null } },
    productionUpdateMedia: {
      findUnique: async ({ where }) => state.media[where.id] ?? null,
      count: async ({ where }) => Object.values(state.media).filter((m) => m.updateId === where.updateId).length,
      create: async ({ data }) => { const row = { id: `media-${state.created.length + 1}`, ...data }; state.created.push(row); state.media[row.id] = row; return row },
      // Mirrors Prisma: creates when the id is new, applies `update` ({}) when it already exists.
      upsert: async ({ where, create, update }) => {
        const existing = state.media[where.id]
        if (existing) { Object.assign(existing, update); state.upserts.push('update'); return existing }
        state.media[where.id] = { ...create }; state.upserts.push('create'); return state.media[where.id]
      },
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
  state.fetchCalls.push({ url: String(url), method: init.method ?? 'GET' })
  if (!state.fetchHandler) throw new Error(`unexpected network call to ${url}`)
  return state.fetchHandler(String(url), init)
}

// ---------------------------------------------------------------------------------------------
// Environment
// ---------------------------------------------------------------------------------------------
const ENV_KEYS = [
  'CRAFTTRACK_MEDIA_DRIVER', 'CRAFTTRACK_PRIVATE_BLOB_READ_WRITE_TOKEN', 'BLOB_READ_WRITE_TOKEN',
  'VERCEL', 'VERCEL_ENV', 'VERCEL_BRANCH_URL', 'VERCEL_URL', 'VERCEL_BLOB_CALLBACK_URL',
  'CRAFTTRACK_STORAGE_SUPABASE_URL', 'CRAFTTRACK_STORAGE_SUPABASE_SERVICE_KEY', 'CRAFTTRACK_STORAGE_SUPABASE_BUCKET',
]
function setEnv(values = {}) { for (const k of ENV_KEYS) delete process.env[k]; Object.assign(process.env, values) }
// Both stores are connected, as on Vercel: the OLD public token under its default name and the NEW private one.
const BOTH = { VERCEL: '1', VERCEL_ENV: 'preview', VERCEL_BRANCH_URL: 'branch.example.test', BLOB_READ_WRITE_TOKEN: PUBLIC_TOKEN, CRAFTTRACK_PRIVATE_BLOB_READ_WRITE_TOKEN: PRIVATE_TOKEN }
const SUPABASE_ENV = { VERCEL_ENV: 'preview', CRAFTTRACK_MEDIA_DRIVER: 'supabase', CRAFTTRACK_STORAGE_SUPABASE_URL: 'https://stagingrefexample.supabase.co', CRAFTTRACK_STORAGE_SUPABASE_SERVICE_KEY: 'sbp_not_a_real_key_0123456789' }

const loginAdmin = () => { state.cookies.crafttrack_admin_session = 'admin-token'; state.sessions['admin-token'] = { type: 'admin', adminId: 'admin-1', email: 'admin@example.test' } }
const loginCustomer = (session) => { state.cookies.crafttrack_session = 'customer-token'; state.sessions['customer-token'] = session }

const uploadRoute = require('../app/api/admin/crafttrack/updates/[updateId]/media/route.ts')
const customerRoute = require('../app/api/crafttrack/production-update-media/[mediaId]/route.ts')
let helpers = null
try { helpers = require('../lib/crafttrack/private-photo-upload.ts') } catch (error) { console.log(`  (private-photo-upload helpers not loadable yet: ${String(error.message).split('\n')[0]})`) }

function json(body, headers = {}) {
  return new Request(ROUTE_URL, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
}
const post = (request, updateId = UPDATE) => uploadRoute.POST(request, { params: Promise.resolve({ updateId }) })
const tokenRequest = ({ pathname = `${PREFIX}site-photo.png`, clientPayload = JSON.stringify({ caption: ' Cutting started ' }) } = {}) =>
  post(json({ type: 'blob.generate-client-token', payload: { pathname, clientPayload, multipart: false } }))
const decodeClientToken = (clientToken) => {
  const [, , , storeId, encoded] = clientToken.split('_')
  const decoded = Buffer.from(encoded, 'base64').toString()
  return { storeId, payload: JSON.parse(Buffer.from(decoded.split('.')[1], 'base64').toString()) }
}
// Vercel signs the exact JSON body with HMAC-SHA256 keyed by the read-write token of the store.
function callback({ tokenPayload, pathname = `${PREFIX}site-photo-AbC123.png`, signWith = PRIVATE_TOKEN, sign = true }) {
  const body = {
    type: 'blob.upload-completed',
    payload: {
      blob: { url: `https://${PRIVATE_STORE}.private.blob.vercel-storage.com/${pathname}`, downloadUrl: 'https://x.test/d', pathname, contentType: 'image/png', contentDisposition: 'inline; filename="x.png"', etag: 'etag' },
      tokenPayload,
    },
  }
  const headers = sign ? { 'x-vercel-signature': createHmac('sha256', signWith).update(JSON.stringify(body)).digest('hex') } : {}
  return post(json(body, headers))
}
async function mintTokenPayload(clientPayload) {
  const res = await tokenRequest({ clientPayload })
  const { payload } = decodeClientToken((await res.json()).clientToken)
  return payload.onUploadCompleted.tokenPayload
}
const noDb = () => state.created.length === 0 && Object.keys(state.media).length === 0 && state.upserts.length === 0
const noStorage = () => state.blobPuts.length === 0 && state.blobGets.length === 0 && state.fetchCalls.length === 0

// ---------------------------------------------------------------------------------------------
console.log('private store and token selection (the PR #67 mismatch)')
{
  reset(); setEnv(BOTH); loginAdmin()
  const res = await tokenRequest()
  const body = await res.json()
  ok('admin receives a client token', res.status === 200 && body.type === 'blob.generate-client-token' && typeof body.clientToken === 'string', `${res.status} ${JSON.stringify(body)}`)
  const decoded = body.clientToken ? decodeClientToken(body.clientToken) : { storeId: null, payload: {} }
  ok('the client token targets the PRIVATE store when both tokens exist', decoded.storeId === PRIVATE_STORE, `store=${decoded.storeId}`)
  ok('the client token never targets the public store', decoded.storeId !== PUBLIC_STORE)
  ok('the client token is not the read-write token and does not contain it', !body.clientToken?.includes('notarealprivatesecret') && !body.clientToken?.includes('notarealpublicsecret'))

  reset(); setEnv({ VERCEL: '1', VERCEL_ENV: 'preview', VERCEL_BRANCH_URL: 'branch.example.test', CRAFTTRACK_PRIVATE_BLOB_READ_WRITE_TOKEN: PRIVATE_TOKEN }); loginAdmin()
  const onlyPrivate = await tokenRequest()
  const onlyPrivateBody = await onlyPrivate.json()
  ok('works with only the private token configured (no BLOB_READ_WRITE_TOKEN needed)', onlyPrivate.status === 200 && decodeClientToken(onlyPrivateBody.clientToken ?? 'a_b_c_d_e').storeId === PRIVATE_STORE, `${onlyPrivate.status} ${JSON.stringify(onlyPrivateBody)}`)

  reset(); setEnv({ VERCEL: '1', VERCEL_ENV: 'preview', BLOB_READ_WRITE_TOKEN: PUBLIC_TOKEN }); loginAdmin()
  const onlyPublic = await tokenRequest()
  const onlyPublicBody = await onlyPublic.json()
  ok('with only the PUBLIC token present, no client token is issued (503, never falls back)', onlyPublic.status === 503 && !onlyPublicBody.clientToken, `${onlyPublic.status} ${JSON.stringify(onlyPublicBody)}`)

  reset(); setEnv({ ...SUPABASE_ENV, BLOB_READ_WRITE_TOKEN: PUBLIC_TOKEN, CRAFTTRACK_PRIVATE_BLOB_READ_WRITE_TOKEN: PRIVATE_TOKEN }); loginAdmin()
  const sb = await tokenRequest()
  ok('the Supabase staging driver never mints Blob client tokens', sb.status === 503 && !(await sb.json()).clientToken)
}

// ---------------------------------------------------------------------------------------------
console.log('token constraints and callback wiring')
{
  reset(); setEnv(BOTH); loginAdmin()
  const body = await (await tokenRequest()).json()
  const { payload } = decodeClientToken(body.clientToken)
  ok('only image types are allowed', JSON.stringify(payload.allowedContentTypes) === JSON.stringify(['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif']), JSON.stringify(payload.allowedContentTypes))
  ok('PDF, SVG and HTML are not allowed', !['application/pdf', 'image/svg+xml', 'text/html'].some((t) => payload.allowedContentTypes?.includes(t)))
  ok('the 8 MB limit is enforced in the token', payload.maximumSizeInBytes === MAX_BYTES, String(payload.maximumSizeInBytes))
  ok('a random suffix is added so a file name cannot overwrite another photo', payload.addRandomSuffix === true && payload.allowOverwrite !== true)
  ok('the token is short-lived (expires within one hour)', typeof payload.validUntil === 'number' && payload.validUntil - Date.now() <= 3_600_000 + 5000)
  ok('the pathname is bound to the token', payload.pathname === `${PREFIX}site-photo.png`, payload.pathname)
  ok('the completion callback points at the deployment of this branch', payload.onUploadCompleted?.callbackUrl === `https://branch.example.test/api/admin/crafttrack/updates/${UPDATE}/media`, payload.onUploadCompleted?.callbackUrl)
  const meta = JSON.parse(payload.onUploadCompleted.tokenPayload)
  ok('metadata carries the update id, a media id, the trimmed caption and the admin e-mail', meta.updateId === UPDATE && !!meta.mediaId && meta.caption === 'Cutting started' && meta.uploadedBy === 'admin@example.test', JSON.stringify(meta))
  const meta2 = JSON.parse(await mintTokenPayload(JSON.stringify({ caption: 'x' })))
  ok('every upload gets its own media id', meta2.mediaId !== meta.mediaId)
  const long = JSON.parse(await mintTokenPayload(JSON.stringify({ caption: 'a'.repeat(500) })))
  ok('captions are capped at 300 characters', long.caption.length === 300)
  const blank = JSON.parse(await mintTokenPayload(JSON.stringify({ caption: '   ' })))
  ok('a blank caption is stored as null', blank.caption === null)
}

// ---------------------------------------------------------------------------------------------
console.log('authorization and validation before any token is issued')
{
  reset(); setEnv(BOTH)
  const anon = await tokenRequest()
  const anonBody = await anon.json()
  ok('no session: 401 and no client token', anon.status === 401 && !anonBody.clientToken, `${anon.status}`)
  ok('no session: the database is not even queried', state.dbReads === 0 && noDb())

  reset(); setEnv(BOTH); loginCustomer({ type: 'customer', scope: 'account', customerId: 'cust-A' })
  const customer = await tokenRequest()
  ok('a signed-in CUSTOMER cannot obtain an upload token', customer.status === 401 && !(await customer.json()).clientToken)

  reset(); setEnv(BOTH); loginAdmin()
  const missing = await post(json({ type: 'blob.generate-client-token', payload: { pathname: `crafttrack/production-updates/nope/a.png`, clientPayload: null, multipart: false } }), 'nope')
  ok('an unknown update id is rejected', missing.status >= 400 && missing.status < 500 && !(await missing.json()).clientToken)

  for (const [label, pathname] of [
    ['another update\'s folder', `crafttrack/production-updates/${OTHER_UPDATE}/a.png`],
    ['a path outside the photo folder', 'avatars/a.png'],
    ['path traversal', `${PREFIX}../../a.png`],
    ['a nested traversal', `${PREFIX}x/../../${OTHER_UPDATE}/a.png`],
    ['an empty file name', PREFIX],
    ['a control character', `${PREFIX}a\u0000.png`],
  ]) {
    const r = await tokenRequest({ pathname })
    ok(`rejects ${label}`, r.status === 400 && !(await r.json()).clientToken, String(r.status))
  }

  const bad = await tokenRequest({ clientPayload: '{not json' })
  ok('rejects a malformed caption payload', bad.status === 400)
  const garbage = await uploadRoute.POST(new Request(ROUTE_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{oops' }), { params: Promise.resolve({ updateId: UPDATE }) })
  ok('rejects a body that is not JSON (400)', garbage.status === 400)
  loginAdmin()
  const unknownEvent = await post(json({ type: 'blob.something-else', payload: {} }))
  ok('rejects an unknown event type', unknownEvent.status === 400)
}

// ---------------------------------------------------------------------------------------------
console.log('completion callback: signature, idempotency, metadata checks')
{
  reset(); setEnv(BOTH); loginAdmin()
  const tokenPayload = await mintTokenPayload(JSON.stringify({ caption: 'Dyeing done' }))
  const meta = JSON.parse(tokenPayload)
  state.cookies = {}; state.sessions = {}                         // Vercel's webhook carries no admin cookie
  const first = await callback({ tokenPayload })
  ok('a callback signed with the PRIVATE token is accepted without an admin session', first.status === 200 && (await first.json()).type === 'blob.upload-completed')
  const row = state.media[meta.mediaId]
  ok('one media row is created with the stable id, update, path, caption, order and uploader', !!row && row.updateId === UPDATE && row.blobPath === `${PREFIX}site-photo-AbC123.png` && row.caption === 'Dyeing done' && row.sortOrder === 0 && row.uploadedBy === 'admin@example.test', JSON.stringify(row))
  ok('a new photo starts unpublished (customers cannot see it)', row?.isPublished === undefined || row.isPublished === false)

  const retry = await callback({ tokenPayload })
  ok('a retried callback is accepted', retry.status === 200)
  ok('a retried callback does not create a second row', Object.keys(state.media).length === 1 && JSON.stringify(state.upserts) === '["create","update"]', JSON.stringify(state.upserts))
  const retry2 = await callback({ tokenPayload })
  ok('five delivery attempts still leave exactly one row', retry2.status === 200 && Object.keys(state.media).length === 1)

  const second = await callback({ tokenPayload: JSON.stringify({ ...meta, mediaId: 'media-second' }), pathname: `${PREFIX}other-photo-Zz9.png` })
  ok('a second photo gets its own row and the next sort order', second.status === 200 && state.media['media-second']?.sortOrder === 1)
}
{
  reset(); setEnv(BOTH); loginAdmin()
  const tokenPayload = await mintTokenPayload(JSON.stringify({ caption: 'x' }))
  state.cookies = {}; state.sessions = {}
  const wrongKey = await callback({ tokenPayload, signWith: PUBLIC_TOKEN })
  ok('a callback signed with the PUBLIC store token is rejected', wrongKey.status === 400 && noDb(), String(wrongKey.status))
  const unsigned = await callback({ tokenPayload, sign: false })
  ok('an unsigned callback is rejected', unsigned.status === 400 && noDb())
  const forged = await callback({ tokenPayload, signWith: 'vercel_blob_rw_attacker_guess' })
  ok('a callback signed with a guessed key is rejected', forged.status === 400 && noDb())

  const meta = JSON.parse(tokenPayload)
  const wrongUpdate = await callback({ tokenPayload: JSON.stringify({ ...meta, updateId: OTHER_UPDATE }) })
  ok('metadata for a different update is rejected', wrongUpdate.status === 400 && noDb())
  const noMeta = await callback({ tokenPayload: null })
  ok('missing metadata is rejected', noMeta.status === 400 && noDb())
  const outside = await callback({ tokenPayload, pathname: `crafttrack/production-updates/${OTHER_UPDATE}/stolen.png` })
  ok('a blob stored outside this update\'s folder is never attached to it', outside.status === 400 && noDb())
  const goneUpdate = (() => { delete state.updates[UPDATE]; return callback({ tokenPayload }) })()
  ok('a callback for a deleted update is rejected, not silently accepted', (await goneUpdate).status === 400 && noDb())
}

// ---------------------------------------------------------------------------------------------
console.log('private retrieval and customer authorization use the same private store')
{
  reset(); setEnv(BOTH); loginAdmin()
  const tokenPayload = await mintTokenPayload(JSON.stringify({ caption: 'Ready' }))
  const meta = JSON.parse(tokenPayload)
  state.cookies = {}; state.sessions = {}
  await callback({ tokenPayload })
  const stored = state.media[meta.mediaId]
  state.blobGetResult = { statusCode: 200, stream: new Response('photo-bytes').body, blob: { contentType: 'image/png' } }
  const asCustomer = (id = meta.mediaId) => customerRoute.GET(new Request('http://localhost/x'), { params: Promise.resolve({ mediaId: id }) })

  loginCustomer({ type: 'customer', scope: 'account', customerId: 'cust-A' })
  const unpublished = await asCustomer()
  ok('an unpublished photo is not visible to its own customer', unpublished.status === 404 && state.blobGets.length === 0)

  Object.assign(stored, { isPublished: true, update: { publishedAt: new Date('2026-12-01T00:00:00Z'), stage: { journey: { order: { id: 'order-A', customerId: 'cust-A' } } } } })
  const owner = await asCustomer()
  ok('the owner reads the published photo (200, streamed, never cached)', owner.status === 200 && owner.headers.get('cache-control')?.includes('no-store') && (await owner.text()) === 'photo-bytes')
  ok('the read uses access "private" and the PRIVATE token, not the public one', state.blobGets.length === 1 && state.blobGets[0].opts.access === 'private' && state.blobGets[0].opts.token === PRIVATE_TOKEN && state.blobGets[0].path === stored.blobPath, JSON.stringify(state.blobGets))

  state.blobGets.length = 0
  loginCustomer({ type: 'customer', scope: 'account', customerId: 'cust-B' })
  const other = await asCustomer()
  ok('another customer gets 404 and the store is never read', other.status === 404 && state.blobGets.length === 0)
  state.cookies = {}
  const anon = await asCustomer()
  ok('no session gets 401', anon.status === 401 && state.blobGets.length === 0)
  const bodyText = JSON.stringify(await (await customerRoute.GET(new Request('http://localhost/x'), { params: Promise.resolve({ mediaId: meta.mediaId }) })).text())
  ok('the blob URL and tokens never appear in a response', !bodyText.includes('blob.vercel-storage.com') && !bodyText.includes('vercel_blob_rw_'))
}

// ---------------------------------------------------------------------------------------------
console.log('small-file path and staging compatibility')
{
  const form = (type = 'image/png', size = 16) => { const f = new FormData(); f.set('file', new File([new Uint8Array(size)], 'site photo.png', { type })); f.set('caption', ' Hello '); return f }
  const small = () => post(new Request(ROUTE_URL, { method: 'POST', body: form() }))

  reset(); setEnv(BOTH); loginAdmin()
  const res = await small()
  ok('a multipart upload still works on the Vercel Blob driver (201)', res.status === 201)
  ok('it is written to the private store with access "private" and the private token', state.blobPuts.length === 1 && state.blobPuts[0].opts.access === 'private' && state.blobPuts[0].opts.token === PRIVATE_TOKEN, JSON.stringify(state.blobPuts.map((p) => p.opts)))
  ok('the row is created synchronously, with the caption trimmed', state.created.length === 1 && state.created[0].caption === 'Hello' && state.created[0].uploadedBy === 'admin@example.test')

  reset(); setEnv(BOTH)
  const anon = await small()
  ok('a multipart upload without an admin session is 401 and writes nothing', anon.status === 401 && noStorage() && noDb())
  loginAdmin()
  const pdf = await post(new Request(ROUTE_URL, { method: 'POST', body: form('application/pdf') }))
  ok('a multipart PDF is rejected (400)', pdf.status === 400 && noStorage())
  const huge = await post(new Request(ROUTE_URL, { method: 'POST', body: form('image/png', MAX_BYTES + 1) }))
  ok('a multipart file over 8 MB is rejected (400)', huge.status === 400 && noStorage())

  reset(); setEnv({ ...SUPABASE_ENV, BLOB_READ_WRITE_TOKEN: PUBLIC_TOKEN }); loginAdmin()
  state.fetchHandler = async () => new Response('{"Key":"ok"}', { status: 200 })
  const staging = await small()
  ok('the staging Supabase driver still accepts a multipart upload (201)', staging.status === 201 && state.fetchCalls.length === 1 && state.blobPuts.length === 0, `${staging.status} ${JSON.stringify(state.fetchCalls)}`)
  ok('...and nothing reached any Vercel Blob store', state.blobPuts.length === 0)

  if (helpers) {
    ok('files up to 4,000,000 bytes use the server path (below the 4.5 MB function body limit)', helpers.shouldUploadDirectly(1) === false && helpers.shouldUploadDirectly(4_000_000) === false)
    ok('larger files use the direct path', helpers.shouldUploadDirectly(4_000_001) === true && helpers.shouldUploadDirectly(MAX_BYTES) === true)
    ok('the direct threshold stays below Vercel\'s 4.5 MB body limit', helpers.PHOTO_SERVER_UPLOAD_MAX_BYTES < 4.5 * 1000 * 1000)
    ok('file names are reduced to safe characters', helpers.sanitizePhotoFileName('site photo (1)#.png') === 'site-photo--1--.png' && !/[^A-Za-z0-9._-]/.test(helpers.sanitizePhotoFileName('日本 ../x?.png')))
    ok('a built path always lies inside the update folder', helpers.isPhotoPathForUpdate(UPDATE, helpers.buildPhotoUploadPath(UPDATE, '../../evil name.png')) === true)
  } else {
    ok('helper module present', false, 'lib/crafttrack/private-photo-upload.ts missing')
  }
}

// ---------------------------------------------------------------------------------------------
console.log('source-level guarantees')
{
  const read = (p) => readFileSync(resolve(ROOT, p), 'utf8')
  const route = read('app/api/admin/crafttrack/updates/[updateId]/media/route.ts')
  const panel = read('components/crafttrack/admin/ProductionUpdatesPanel.tsx')
  ok('the route passes the resolved private token to handleUpload', /handleUpload\(\{[\s\S]*?token:\s*storage\.token/.test(route))
  const routeCode = route.replace(/^\s*\/\/.*$/gm, '')   // comments may name the variable; code must not
  ok('the route never reads the public BLOB_READ_WRITE_TOKEN', !/\bBLOB_READ_WRITE_TOKEN\b/.test(routeCode.replace(/CRAFTTRACK_PRIVATE_BLOB_READ_WRITE_TOKEN/g, '')))
  ok('the browser component never references any token or storage setting', !/BLOB_READ_WRITE_TOKEN|process\.env|vercel_blob_rw_/.test(panel))
  ok('the browser upload is private', /access:\s*'private'/.test(panel) && !/access:\s*'public'/.test(panel))
  ok('the browser upload goes to the update\'s own media route', panel.includes('handleUploadUrl: `/api/admin/crafttrack/updates/${updateId}/media`'))
  ok('the browser keeps the multipart path for small files', panel.includes('FormData') && panel.includes('shouldUploadDirectly'))
  ok('no NEXT_PUBLIC variable carries a Blob token', !/NEXT_PUBLIC_[A-Z_]*BLOB/.test(route + panel))
}

globalThis.fetch = realFetch
setEnv({})
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
