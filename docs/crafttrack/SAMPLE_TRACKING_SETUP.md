# Sample Tracking: setup and acceptance

Nothing here has been run against Staging or Production.

## Enabling (in this order, each step needs explicit approval)
1. Run `prisma/manual/crafttrack-sample-tracking-preflight.sql` on Staging (read-only; expect 0 existing sample objects).
2. Apply `prisma/migrations/20261212120000_crafttrack_sample_tracking/migration.sql` to Staging.
3. Run `prisma/manual/crafttrack-sample-tracking-verify.sql` (expect 12 tables, RLS on, no anon/authenticated grants).
4. Set `CRAFTTRACK_SAMPLES_ENABLED=true` for the Preview/Staging environment and redeploy. Default is OFF.
5. Staging email requires a valid `RESEND_API_KEY` (currently invalid; non-production mail is redirected to the sink address).

Rollback: `prisma/manual/20261212120000_crafttrack_sample_tracking.down.sql` (refuses if sample data exists unless explicitly opted in).

## Acceptance walkthrough (Staging, flag ON)
- Admin creates a Customer Sample Request with 2 items: six stages shown; record Pass at Quality Check; dispatch twice (D01, D02); mark both delivered; enable evaluation; customer submits Approved / Not approved.
- Admin creates a Ready Sample Dispatch with 3 items + photos: only three stages shown; attach courier receipt at Dispatched; customer sees courier details and published receipt.
- Over-dispatch is rejected; another customer and order-scope sessions get 404; with the flag OFF every sample URL is 404.

## Tests
`npm run test:crafttrack:samples` (unit + hardening), `npm run test:crafttrack:samples:pg` (throwaway local Postgres), `npm run test:crafttrack` (existing Production Tracking suite).
