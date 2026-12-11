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
| Admin login | `admin-login` | 5 per email+IP pair · 10 per IP (IPv6: per /64) · 50 per email (all IPs) |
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

### Degraded mode: Redis missing or unreachable

The limiter never fails open and never takes login down, but **without Redis
the protection is weaker, and the app says so loudly.** Search the Vercel
runtime logs for `[crafttrack][rate-limit]`:

| Log line | Level | Meaning |
|---|---|---|
| `NOT_CONFIGURED` | error in Production, warn elsewhere | No Redis env vars. Per-instance limiter in use. Logged once per instance start. |
| `DEGRADED` | error | Redis errored or timed out (2 s). Logged immediately, then at most once a minute with how many attempts were handled this way. |
| `RECOVERED` | warn | Redis answered again; limits are shared again. |

`getRateLimitStatus()` (`lib/crafttrack/login-rate-limit.ts`) returns
`{ mode, sharedAcrossInstances, degradedDecisions }` for any future health check.

**Implications — read before relying on it:**

- Per-instance counters are **not shared**. An attacker spread over N running
  instances effectively gets about N × the normal attempts per window, and an
  instance's counters vanish on cold start/redeploy. Limits are still enforced
  *per instance*, so brute force remains slow — just not capped globally.
- Attempts counted in memory during an outage are **not** carried into Redis
  afterwards, and a lockout seen on one instance may not exist on another.
- While Redis hangs (rather than refusing connections) each login attempt can
  wait up to 2 s before falling back.
- The 15-minute `Retry-After` shown to a user reflects only the instance that
  answered during an outage.
- Alert on the word `DEGRADED` (and on `NOT_CONFIGURED` in Production). Treat a
  sustained `DEGRADED` as an incident. For a second, platform-level layer you
  can additionally add a Vercel Firewall rate-limit rule on
  `/api/admin/crafttrack/login`.
- Trade-off chosen: fall back to the weaker limiter rather than fail closed,
  because failing closed would let a third-party outage lock the admin out of
  the panel entirely.

### Client identity (IPv6)

IPv4 addresses are used as-is. IPv6 clients are bucketed by their **/64** (one
subscriber normally owns a whole /64, so per-address limits could otherwise be
bypassed by rotating addresses). IPv4-mapped IPv6 collapses to the IPv4
address; anything that is not a valid IP becomes `unknown`, in which case the
IP-wide rule is skipped (the email rules still apply). The address comes from
`x-forwarded-for`, which Vercel sets to the real client IP and overwrites if a
client supplies its own; if the site is ever put behind another proxy/CDN,
revisit `getClientIp`.

### Session creation and counter reset

Counters are cleared only as the **last** step of a login: password verified →
session token signed → cookie set on the response → *then* `succeed()`. If
signing or cookie-setting fails, the attempt is refunded (`abort()`: it gives
back that one attempt only) and earlier failures remain counted, so a broken
session secret cannot be used to wipe brute-force state. Password change clears
its counter only after the new password is stored.

### Duplicate emails (case-variants)

`Customer.email` and `AdminUser.email` are unique **case-sensitively**, so
`Admin@x.com` and `admin@x.com` can both exist. Paths that could create such
rows: the seed script (`ADMIN_SEED_EMAIL` used to be stored as typed — now
trimmed/lower-cased and checked case-insensitively), staff creating customers
with different casing (the create route now rejects case-variants), and the
order-creation customer upsert, which still matches by exact email.

**Policy (fail closed):** logins and admin password-reset requests look the
email up case-insensitively. Exactly one match → used. **Two or more matches →
nobody is authenticated and nothing is sent**: login gets the same generic
"Incorrect email or password." (the attempt still counts), the reset request
gets the usual generic reply, and the server logs
`login refused: N admin accounts match email fingerprint <12 hex>` (customers:
`N customers match …`). The fingerprint is the first 12 hex chars of
`sha256(lowercased email)`; to find the address:
`printf '%s' 'name@example.com' | sha256sum | cut -c1-12`. No address is logged.
The system never picks "the oldest" account on its own.

**Check whether you have duplicates (read-only; run in the Supabase SQL editor):**

```sql
SELECT lower(email) AS email_lc, count(*) AS accounts
FROM crafttrack_admin_users GROUP BY 1 HAVING count(*) > 1;

SELECT lower(email) AS email_lc, count(*) AS accounts
FROM crafttrack_customers GROUP BY 1 HAVING count(*) > 1;
```

**Safe resolution (an operator decision — do it in a maintenance window, after a
backup, ideally rehearsed on staging first):**

1. Decide the canonical account yourself (which one holds the working
   password / has orders) — don't assume the oldest.
2. Admins: delete the extra row (its reset tokens go with it) or change its
   email to something distinct. Customers: re-point the extra row's orders and
   any other referencing rows to the kept customer, then delete the extra row.
3. Prevent recurrence with case-insensitive unique indexes (Prisma's schema
   can't express these; add them as a raw SQL migration *after* the cleanup —
   creation fails harmlessly if duplicates remain):

```sql
CREATE UNIQUE INDEX crafttrack_admin_users_email_lower_key ON crafttrack_admin_users (lower(email));
CREATE UNIQUE INDEX crafttrack_customers_email_lower_key ON crafttrack_customers (lower(email));
```

4. Until then, an affected person is told "Incorrect email or password" —
   recognise it by the `refused: N … match` log line, not by user reports.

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
