# CraftTrack "Open detected" — migration and deployment plan

Status: **DRAFT FOR REVIEW. Nothing in this document has been executed.** No step below runs until the owner approves this exact plan.

## 1. Where things stand (as verified on 2026-12-14)

| Item | Finding |
|---|---|
| Production deployment | Vercel `dpl_9Nn4KuVEAkaWHVG8ASNo79VFqQVQ`, READY, target `production`, commit `908e6965c15d518b8de7fb786582cad1b0b3dda3` (PR #84), aliased to `tapisglobalinternational.com` and `www.tapisglobalinternational.com`, no alias error. |
| Migration `20261214200000` in production | **NOT VERIFIED.** The Supabase connector used for this work could reach only the "TAPIS KASA" project, not the production CraftTrack database, so production was not queried. Run the read-only check in 3.1. |
| Risk if `20261214200000` is missing | Production code already selects `lastOpenedAt`, `adminOpenNotifiedAt` (and on `crafttrack_notifications` also `openedAt`, `openCount`). Prisma selects every column of a model, so admin sample pages, the journey API and the open-pixel route would fail with `P2022 column does not exist`. Vercel showed no runtime errors in the first minutes after deploy, which is weak evidence (there may have been no traffic). |
| Known bug in `908e696` | A successful notice to one admin made the whole notice final, so an admin whose email failed (or who was not reached because the process ended) was never retried. Fixed by this change. |

## 2. What this change does

* New table `crafttrack_email_open_deliveries`: one row per (email kind, notification, admin). Unique key prevents a second row; a conditional UPDATE claims a row before sending, so only one request sends it; `SENT` rows are never touched again; `FAILED` rows are retried with back-off (1 min, 5 min, 15 min, 60 min) by any later image request for the same email, at most 5 attempts; a crashed sender's lease expires after 2 minutes.
* `adminOpenNotifiedAt` now means "notice queued for the admins that existed at the time" (set once; legacy opened rows are already marked by `20261214200000`, so no retroactive notices).
* The detected time in the notice is always the first open, so a retried notice is identical to the original.
* Remaining limit: if the process dies after the provider accepted a message and before the row is marked `SENT`, the lease expires and that one admin may get the notice twice.
* RLS enabled and all privileges revoked from PUBLIC, `anon`, `authenticated` on the new table, like every other CraftTrack table. The pixel route uses the server-side Prisma connection only.

Not changed: email delivery to customers, the sample workflow (Approved / Not Approved), the production-order workflow, authentication.

## 3. Release steps (each needs your explicit go)

### 3.1 Read-only check of production (no changes)
```sql
SELECT migration_name, finished_at, rolled_back_at
FROM _prisma_migrations
WHERE migration_name >= '20261214'
ORDER BY migration_name;
```
Expected today: either `20261214100000...` and `20261214200000...` both finished (good), or `20261214200000...` absent (**production admin pages are at risk; apply step 3.3 first**). Also confirm no row has `finished_at IS NULL` (a half-applied migration). Optional column check:
```sql
SELECT table_name, column_name FROM information_schema.columns
WHERE table_name IN ('crafttrack_sample_notifications','crafttrack_notifications')
  AND column_name IN ('openedAt','lastOpenedAt','openCount','adminOpenNotifiedAt') ORDER BY 1,2;
```
Expected: 4 rows for each table (8 in total). If `crafttrack_sample_notifications` shows only `openedAt` and `openCount`, `20261214200000` is missing.

### 3.2 Safety net
Confirm a recent backup / point-in-time recovery point exists for the production project, and note the time.

### 3.3 Apply migrations (production database), BEFORE merging the fix
Both migrations are additive. `20261214230000` needs `20261214200000` first, and `prisma migrate deploy` applies them in order, skipping any already applied.
```
# from a trusted machine, with the production direct connection string in DATABASE_URL (never echoed, never committed)
npx prisma migrate status      # lists pending: expect only 20261214200000 (if missing) and 20261214230000
npx prisma migrate deploy
npx prisma migrate status      # expect: Database schema is up to date
```
The currently deployed code (`908e696`) works with both migrations applied (the new table is simply unused until the fix is deployed).

### 3.4 Merge the fix PR and let Vercel deploy `main`
No migration runs in the Vercel build (`next build` only). Verify the new production deployment is READY on the expected commit and the aliases point to it.

### 3.5 Post-deploy verification (read-only first)
```sql
SELECT status, count(*) FROM crafttrack_email_open_deliveries GROUP BY 1;     -- table exists, readable
SELECT relrowsecurity FROM pg_class WHERE relname = 'crafttrack_email_open_deliveries';   -- expect t
```
Then check Vercel runtime errors for the open route. Any live end-to-end test sends a real email to the admins and therefore needs a separate approval: send one CraftTrack email to an internal address, open it, and expect one "Open detected" email per admin.

### 3.6 Emails opened while `908e696` was live
Rows whose `adminOpenNotifiedAt` was set by the old code may have reached only some admins. Read-only list for review:
```sql
SELECT id, "openedAt", "adminOpenNotifiedAt" FROM crafttrack_sample_notifications
WHERE "adminOpenNotifiedAt" >= '2026-12-14 15:15:00' ORDER BY "openedAt";
SELECT id, "openedAt", "adminOpenNotifiedAt" FROM crafttrack_notifications
WHERE "adminOpenNotifiedAt" >= '2026-12-14 15:15:00' ORDER BY "openedAt";
```
No automatic re-notification is performed for these.

## 4. Rollback
* Code: promote the previous production deployment in Vercel (the previous one is `908e696`'s predecessor `dpl_J5ZpLYHoe72vT3jMmWGnB1FxN8jy`, commit `0551b06`, which does NOT use any of the new columns). Both migrations stay in place harmlessly.
* `20261214230000` (only if required): `DROP TABLE "crafttrack_email_open_deliveries"; DROP TYPE "EmailOpenDeliveryStatus";` — loses only delivery bookkeeping.
* `20261214200000`: dropping its columns loses open counters; not recommended.

## 5. Evidence gathered so far (disposable local PostgreSQL 16 only)
See the PR description for the test matrix. Nothing was run against Supabase, staging or production, and no email left the sandbox.
