import { NextResponse } from 'next/server'
import { randomUUID } from 'node:crypto'
import { handleUpload, type HandleUploadBody } from '@vercel/blob/client'
import { prisma } from '@/lib/prisma'
import { requireAdminSession, actorEmail } from '@/lib/crafttrack/require-admin-session'
import { putPrivateMedia, resolveMediaStorage } from '@/lib/crafttrack/media-storage'

export const runtime = 'nodejs'

const MAX_FILE_BYTES = 8 * 1024 * 1024
const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif']

type UploadTokenPayload = {
  updateId: string
  mediaId: string
  caption: string | null
  uploadedBy: string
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

    try {
      const jsonResponse = await handleUpload({
        request,
        body,
        onBeforeGenerateToken: async (_pathname, clientPayload) => {
          const auth = await requireAdminSession()
          if (!auth.ok) throw new Error('Your admin session has expired. Sign in again.')

          const storage = resolveMediaStorage()
          if (!storage.ok || storage.driver !== 'vercel-blob') {
            throw new Error('Private Vercel Blob storage is not configured for direct uploads.')
          }

          const update = await prisma.productionUpdate.findUnique({
            where: { id: updateId },
            select: { id: true },
          })
          if (!update) throw new Error('Production update not found.')

          let caption = ''
          if (clientPayload) {
            try {
              const parsed = JSON.parse(clientPayload) as { caption?: unknown }
              if (typeof parsed.caption === 'string') caption = parsed.caption.trim().slice(0, 300)
            } catch {
              throw new Error('Invalid photo caption.')
            }
          }

          const tokenPayload: UploadTokenPayload = {
            updateId,
            mediaId: randomUUID(),
            caption: caption || null,
            uploadedBy: actorEmail(auth.session),
          }

          return {
            allowedContentTypes: ALLOWED_TYPES,
            maximumSizeInBytes: MAX_FILE_BYTES,
            addRandomSuffix: true,
            tokenPayload: JSON.stringify(tokenPayload),
          }
        },
        onUploadCompleted: async ({ blob, tokenPayload }) => {
          if (!tokenPayload) throw new Error('Missing upload metadata.')
          const metadata = JSON.parse(tokenPayload) as UploadTokenPayload
          if (metadata.updateId !== updateId || !metadata.mediaId || !metadata.uploadedBy) {
            throw new Error('Invalid upload metadata.')
          }

          const update = await prisma.productionUpdate.findUnique({
            where: { id: metadata.updateId },
            select: { id: true },
          })
          if (!update) throw new Error('Production update no longer exists.')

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
      const message = error instanceof Error ? error.message : 'Could not prepare the private photo upload.'
      console.error('[crafttrack] private production photo upload token/callback failed:', error)
      return NextResponse.json({ error: message }, { status: 400 })
    }
  }

  // Keep the existing server-side path for small uploads and the staging
  // Supabase Storage driver. The Production admin UI uses the direct path above.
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
