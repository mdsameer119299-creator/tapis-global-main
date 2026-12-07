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
