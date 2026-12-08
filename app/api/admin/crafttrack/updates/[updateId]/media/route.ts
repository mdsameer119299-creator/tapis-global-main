import { NextResponse } from 'next/server'
import { randomUUID } from 'node:crypto'
import { handleUpload, type HandleUploadBody } from '@vercel/blob/client'
import { prisma } from '@/lib/prisma'
import { requireAdminSession, actorEmail } from '@/lib/crafttrack/require-admin-session'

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
        if (
          metadata.updateId !== updateId ||
          !metadata.mediaId ||
          !metadata.uploadedBy
        ) {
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

        // The stable media ID makes Vercel callback retries idempotent.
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
