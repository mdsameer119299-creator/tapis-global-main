import { NextResponse } from 'next/server'
import { randomUUID } from 'node:crypto'
import { handleUpload, type HandleUploadBody } from '@vercel/blob/client'
import { prisma } from '@/lib/prisma'
import { requireAdminSession, actorEmail } from '@/lib/crafttrack/require-admin-session'
import { putPrivateMedia, resolveMediaStorage } from '@/lib/crafttrack/media-storage'
import { PHOTO_ALLOWED_TYPES, PHOTO_MAX_BYTES, isPhotoPathForUpdate } from '@/lib/crafttrack/private-photo-upload'

export const runtime = 'nodejs'

const MAX_FILE_BYTES = PHOTO_MAX_BYTES
const ALLOWED_TYPES = PHOTO_ALLOWED_TYPES

type UploadTokenPayload = {
  updateId: string
  mediaId: string
  caption: string | null
  uploadedBy: string
}

/** An error whose message is safe to show to the admin, with the HTTP status to answer with. */
class UploadRequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

export async function POST(request: Request, props: { params: Promise<{ updateId: string }> }) {
  const { updateId } = await props.params

  // Large files use Vercel's signed client-upload flow: bytes travel directly
  // from the browser to the private Blob store, bypassing the 4.5 MB Function
  // request-body limit. Only the small token exchange reaches this route.
  if (request.headers.get('content-type')?.includes('application/json')) {
    let body: HandleUploadBody
    try {
      body = await request.json() as HandleUploadBody
    } catch {
      return NextResponse.json({ error: 'Invalid upload request.' }, { status: 400 })
    }

    // Two events reach this route. 'blob.generate-client-token' comes from the admin's browser and
    // needs an admin session. 'blob.upload-completed' is a webhook from Vercel Blob: it carries no
    // cookie and is authenticated by the SDK, which checks its HMAC signature against the token of
    // the store that issued the upload. Anything else is refused.
    const eventType = (body as { type?: unknown }).type
    let uploadedBy: string | null = null
    if (eventType === 'blob.generate-client-token') {
      const auth = await requireAdminSession()
      if (!auth.ok) return auth.response
      uploadedBy = actorEmail(auth.session)
    } else if (eventType !== 'blob.upload-completed') {
      return NextResponse.json({ error: 'Invalid upload request.' }, { status: 400 })
    }

    // The private store's token must be handed to handleUpload explicitly. Without it the SDK
    // falls back to BLOB_READ_WRITE_TOKEN, which belongs to the existing PUBLIC store: client
    // tokens would then target the wrong store and the completion callback would be verified
    // against the wrong secret.
    const storage = resolveMediaStorage()
    if (!storage.ok || storage.driver !== 'vercel-blob') {
      console.error('[crafttrack] private Blob storage unavailable for direct uploads:', storage.ok ? storage.driver : storage.reason)
      return NextResponse.json({ error: 'Private CraftTrack photo storage is not configured on this environment.' }, { status: 503 })
    }

    try {
      const jsonResponse = await handleUpload({
        token: storage.token,
        request,
        body,
        onBeforeGenerateToken: async (pathname, clientPayload) => {
          if (!uploadedBy) throw new UploadRequestError(401, 'Unauthorized')
          if (!isPhotoPathForUpdate(updateId, pathname)) {
            throw new UploadRequestError(400, 'Invalid photo file name.')
          }

          const update = await prisma.productionUpdate.findUnique({
            where: { id: updateId },
            select: { id: true },
          })
          if (!update) throw new UploadRequestError(404, 'Production update not found.')

          let caption = ''
          if (clientPayload) {
            try {
              const parsed = JSON.parse(clientPayload) as { caption?: unknown }
              if (typeof parsed.caption === 'string') caption = parsed.caption.trim().slice(0, 300)
            } catch {
              throw new UploadRequestError(400, 'Invalid photo caption.')
            }
          }

          const tokenPayload: UploadTokenPayload = {
            updateId,
            mediaId: randomUUID(),
            caption: caption || null,
            uploadedBy,
          }

          return {
            allowedContentTypes: ALLOWED_TYPES,
            maximumSizeInBytes: MAX_FILE_BYTES,
            addRandomSuffix: true,
            tokenPayload: JSON.stringify(tokenPayload),
          }
        },
        onUploadCompleted: async ({ blob, tokenPayload }) => {
          if (!tokenPayload) throw new UploadRequestError(400, 'Missing upload metadata.')
          let metadata: UploadTokenPayload
          try {
            metadata = JSON.parse(tokenPayload) as UploadTokenPayload
          } catch {
            throw new UploadRequestError(400, 'Invalid upload metadata.')
          }
          if (metadata.updateId !== updateId || !metadata.mediaId || !metadata.uploadedBy) {
            throw new UploadRequestError(400, 'Invalid upload metadata.')
          }
          if (!isPhotoPathForUpdate(updateId, blob.pathname)) {
            throw new UploadRequestError(400, 'Uploaded file is outside this update.')
          }

          const update = await prisma.productionUpdate.findUnique({
            where: { id: metadata.updateId },
            select: { id: true },
          })
          if (!update) throw new UploadRequestError(400, 'Production update no longer exists.')

          const existingCount = await prisma.productionUpdateMedia.count({
            where: { updateId: metadata.updateId },
          })

          // Stable ID makes Vercel callback retries idempotent.
          await prisma.productionUpdateMedia.upsert({
            where: { id: metadata.mediaId },
            create: {
              id: metadata.mediaId,
              updateId: metadata.updateId,
              blobPath: blob.pathname,
              caption: metadata.caption,
              sortOrder: existingCount,
              uploadedBy: metadata.uploadedBy,
            },
            update: {},
          })
        },
      })

      return NextResponse.json(jsonResponse)
    } catch (error) {
      console.error('[crafttrack] private production photo upload token/callback failed:', error)
      if (error instanceof UploadRequestError) {
        return NextResponse.json({ error: error.message }, { status: error.status })
      }
      return NextResponse.json({ error: 'Could not prepare the private photo upload.' }, { status: 400 })
    }
  }

  // Keep the existing server-side path for small uploads and the staging
  // Supabase Storage driver. The admin UI uses it for files up to 4 MB and the direct path above
  // for larger ones.
  const auth = await requireAdminSession()
  if (!auth.ok) return auth.response

  const storage = resolveMediaStorage()
  if (!storage.ok) {
    console.error('[crafttrack] private media storage unavailable:', storage.reason)
    return NextResponse.json({ ok: false, error: 'Private CraftTrack photo storage is not configured on this environment.' }, { status: 503 })
  }

  const update = await prisma.productionUpdate.findUnique({ where: { id: updateId }, select: { id: true } })
  if (!update) return NextResponse.json({ ok: false, error: 'Production update not found.' }, { status: 404 })

  const formData = await request.formData().catch(() => null)
  const file = formData?.get('file')
  if (!file || !(file instanceof File)) {
    return NextResponse.json({ ok: false, error: 'Choose an image to upload.' }, { status: 400 })
  }
  const allowedTypes = new Set(ALLOWED_TYPES)
  if (!allowedTypes.has(file.type)) {
    return NextResponse.json({ ok: false, error: 'Use a JPG, PNG, WebP, AVIF or GIF image.' }, { status: 400 })
  }
  if (file.size > MAX_FILE_BYTES) {
    return NextResponse.json({ ok: false, error: 'Each image must be 8MB or smaller.' }, { status: 400 })
  }

  try {
    const blob = await putPrivateMedia(
      storage,
      `crafttrack/production-updates/${update.id}/${randomUUID()}-${file.name.replace(/[^a-zA-Z0-9._-]/g, '-')}`,
      file,
    )
    const captionValue = formData?.get('caption')
    const caption = typeof captionValue === 'string' ? captionValue.trim().slice(0, 300) : ''
    const existingCount = await prisma.productionUpdateMedia.count({ where: { updateId: update.id } })
    const media = await prisma.productionUpdateMedia.create({
      data: {
        updateId: update.id,
        blobPath: blob.pathname,
        caption: caption || null,
        sortOrder: existingCount,
        uploadedBy: actorEmail(auth.session),
      },
    })
    return NextResponse.json({ ok: true, media }, { status: 201 })
  } catch (error) {
    console.error('[crafttrack] private production photo upload failed', error)
    return NextResponse.json({ ok: false, error: 'Could not upload this image.' }, { status: 502 })
  }
}
