# CraftTrack private production photo storage

Production-update photos are uploaded to a **private Vercel Blob store**. Do not switch these uploads to public access as a fallback: the customer media endpoint enforces customer/order ownership before streaming the image.

## Required staging setup

1. In the Vercel project connected to the CraftTrack staging deployment, create a separate Blob store with **Private** access.
2. Create a read/write token scoped to that private store.
3. Add the token to the staging environment as `CRAFTTRACK_PRIVATE_BLOB_READ_WRITE_TOKEN`.
4. Redeploy the staging preview after the variable is available.
5. Verify a private photo cannot be opened directly from a public Blob URL and can only be streamed through the authenticated CraftTrack media routes.

Do not copy the production Blob token into staging. Keep the token server-only; never prefix it with `NEXT_PUBLIC_`.

The new production-update media upload route deliberately returns HTTP 503 when the private token is absent. It never falls back to the existing public media store.

## Optional staging driver: private Supabase Storage bucket

By default (`CRAFTTRACK_MEDIA_DRIVER` unset) photos use the private Vercel Blob store described above, and nothing about that behaviour changes. A staging environment can instead keep photos in a **private bucket on its own staging Supabase project**:

| Variable | Value |
| --- | --- |
| `CRAFTTRACK_MEDIA_DRIVER` | `supabase` |
| `CRAFTTRACK_STORAGE_SUPABASE_URL` | The staging project's `https://<ref>.supabase.co` URL |
| `CRAFTTRACK_STORAGE_SUPABASE_SERVICE_KEY` | The staging project's service key, stored as a sensitive, branch-scoped Preview variable |
| `CRAFTTRACK_STORAGE_SUPABASE_BUCKET` | Optional; defaults to `crafttrack-production-updates` |

Rules the code enforces:

- The bucket must be **private** with **no storage policies**. Photos are only ever streamed by the existing authorization-checked routes (customer session, published-only, order ownership); no public or signed URL is ever created.
- The service key is server-only and is never sent to the browser. Never prefix any of these variables with `NEXT_PUBLIC_`.
- The driver is refused when `VERCEL_ENV=production`, and an unrecognised driver value fails closed with HTTP 503 rather than falling back to another store.
- Confirm the staging project reference differs from the production project reference before setting these variables.
- Supabase's Free plan caps a single upload at 50 MB; the application's 8 MB per-image limit still applies.
