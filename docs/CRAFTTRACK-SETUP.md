# CraftTrack™ Setup

CraftTrack is the only feature in this codebase that needs real backend
infrastructure — a database and file storage. Everything else on the site is
static/content-driven. This doc is the exact, one-time setup needed before
CraftTrack works in any environment (local dev, Vercel preview, or
production).

## 1. Database (Postgres)

Any standard Postgres connection string works. Pick one:

- **Vercel Postgres** (simplest if already on Vercel): Vercel dashboard →
  your project → Storage → Create Database → Postgres. Copy the
  `DATABASE_URL` it generates.
- **Neon** (neon.tech, generous free tier): create a project, copy the
  connection string from the dashboard.
- **Supabase** (supabase.com, free tier): create a project → Settings →
  Database → Connection string (use the "Transaction" pooler string for
  serverless).

Set it as `DATABASE_URL` in `.env.local` (local dev) and in your Vercel
project's Environment Variables (preview + production).

Then run the migration once:
```
npm run db:migrate
```

## 2. Session secret

Generate a random secret and set it as `CRAFTTRACK_SESSION_SECRET`:
```
openssl rand -base64 32
```

## 3. Image storage (Vercel Blob)

Admin-uploaded hero/gallery images need Vercel Blob (Vercel serverless
functions have no persistent filesystem — a local `uploads/` folder does not
survive between requests in production).

Vercel dashboard → your project → Storage → Create Database → Blob. This
auto-populates `BLOB_READ_WRITE_TOKEN` in your project's environment
variables. For local dev, run `vercel env pull .env.local` to pull it down,
or copy it manually from the dashboard.

## 4. Private production-update photo storage

Dated CraftTrack production updates use a **separate private Vercel Blob store**.
Do not reuse the existing public `BLOB_READ_WRITE_TOKEN` for these photos.
Create a Private Blob store, then set its server-only read/write token as
`CRAFTTRACK_PRIVATE_BLOB_READ_WRITE_TOKEN` in the relevant environment.
If this variable is absent, production-update photo uploads intentionally
return HTTP 503 instead of falling back to public storage.

See `docs/CRAFTTRACK-PRIVATE-MEDIA-SETUP.md` for the exact staging checklist.

## 5. First admin account

Set `ADMIN_SEED_EMAIL` and `ADMIN_SEED_PASSWORD` in `.env.local` (a real
email and a strong password you choose — never invented by anyone else),
then run:
```
npm run db:seed
```
This creates exactly one admin account, upserting on email so it's safe to
re-run. Log in at `/admin/crafttrack/login` and change the password from the
admin UI after first login if you want to stop relying on the seed value.

## 5. Verify

```
npx prisma validate
npm run db:generate
npx tsc --noEmit
npm run build
```

## 6. Login rate limiting (Upstash Redis)

Admin login, customer login, order lookup and customer password change are
rate limited. Counters live in **Upstash Redis** so they are shared by every
Vercel instance (an in-process counter is per-instance and is wiped by every
cold start or deploy, which made lockouts appear and disappear at random).

**Setup (once per Vercel project):**

1. Vercel → *Storage* / *Marketplace* → **Upstash for Redis** → create a
   database (the Free plan is enough; see cost below) and connect it to this
   project. The integration injects `KV_REST_API_URL` and `KV_REST_API_TOKEN`
   (a direct Upstash database uses `UPSTASH_REDIS_REST_URL` /
   `UPSTASH_REDIS_REST_TOKEN` — either pair works).
2. Scope the variables per environment. Use a **separate database (or at
   least separate variables) for Preview** if you want Preview tests isolated;
   keys are already prefixed with `VERCEL_ENV`, so Preview and Production
   counters never collide even on one database.
3. Redeploy so the new variables take effect.

Never put the Redis token in the repo or in chat. `KV_REST_API_READ_ONLY_TOKEN`
is not used (the limiter needs writes).

**If Redis is not configured or is unreachable** the app logs a warning and
falls back to a per-instance in-memory limiter. Rate limiting is never turned
off, but its limits are no longer shared across instances until Redis is back.

**Policy** (all windows are 15 minutes, counted from the first attempt; a
lockout therefore lasts at most 15 minutes and blocked requests never extend
it):

| Endpoint | Namespace | Limits |
|---|---|---|
| Admin login | `admin-login` | 5 per email+IP pair · 10 per IP · 50 per email (all IPs) |
| Customer login | `customer-login` | same shape, separate counters |
| Order lookup | `order-lookup` | 5 per order+email pair · 5 per IP |
| Customer password change | `customer-password` | 5 per customer |

A successful login clears the pair/email counters. The per-IP counter only
gets back the attempt that just succeeded, so a valid account cannot be used
to wipe an IP's earlier failures. Attempts that fail because of an
infrastructure error (e.g. database outage) are refunded and never count.
Blocked responses are HTTP 429 with a `Retry-After` header and a message such as
"Too many attempts. Please try again in about 12 minutes."

**Cost:** Upstash Free is $0 (500K commands/month, 256 MB). Each login attempt
uses roughly 1–2 commands, so typical traffic is far below the free quota.
Beyond it, pay-as-you-go is $0.20 per 100K commands. Check
<https://upstash.com/pricing/redis> for current numbers.

**Clearing a stuck lockout** (support use): delete the key in the Upstash
console. Keys look like `ct:rl:<env>:admin-login:pair:<hash>`; identifiers are
SHA-256 hashed, so they are not human-readable. Or simply wait ≤ 15 minutes.

## Environment variable summary

| Variable | Required for | Where to get it |
|---|---|---|
| `DATABASE_URL` | Everything CraftTrack | Vercel Postgres / Neon / Supabase |
| `CRAFTTRACK_SESSION_SECRET` | Login sessions | `openssl rand -base64 32` |
| `BLOB_READ_WRITE_TOKEN` | Existing public admin hero/gallery uploads | Existing Vercel Blob store |
| `CRAFTTRACK_PRIVATE_BLOB_READ_WRITE_TOKEN` | Private dated production-update photos | Separate Private Vercel Blob store |
| `ADMIN_SEED_EMAIL` / `ADMIN_SEED_PASSWORD` | First admin login | You choose these |
| `KV_REST_API_URL` + `KV_REST_API_TOKEN` (or `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN`) | Shared login rate limiting (optional — falls back to per-instance memory) | Vercel Marketplace → Upstash for Redis |

None of these are required for the rest of the site to build or run — every
other page is unaffected if they're absent. Only CraftTrack's own routes
(`/crafttrack/*`, `/admin/crafttrack/*`, `/api/crafttrack/*`,
`/api/admin/crafttrack/*`) need them.
