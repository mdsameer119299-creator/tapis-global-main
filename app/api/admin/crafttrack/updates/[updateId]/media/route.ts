import { NextResponse } from 'next/server'
import { randomUUID } from 'node:crypto'
import { prisma } from '@/lib/prisma'
import { requireAdminSession, actorEmail } from '@/lib/crafttrack/require-admin-session'
import { putPrivateMedia, resolveMediaStorage } from '@/lib/crafttrack/media-storage'

export const runtime = 'nodejs'

const MAX_FILE_BYTES = 8 * 1024 * 1024

export async function POST(request: Request, props: { params: Promise<{ updateId: string }> }) {
  const params = await props.params
  const auth = await requireAdminSession()
  if (!auth.ok) return auth.response

  const storage = resolveMediaStorage()
  if (!storage.ok) {
    console.error('[crafttrack] private media storage unavailable:', storage.reason)
    return NextResponse.json({ ok: false, error: 'Private CraftTrack photo storage is not configured on this environment.' }, { status: 503 })
  }

  const update = await prisma.productionUpdate.findUnique({ where: { id: params.updateId }, select: { id: true } })
  if (!update) return NextResponse.json({ ok: false, error: 'Production update not found.' }, { status: 404 })

  const formData = await request.formData().catch(() => null)
  const file = formData?.get('file')
  if (!file || !(file instanceof File)) {
    return NextResponse.json({ ok: false, error: 'Choose an image to upload.' }, { status: 400 })
  }
  const allowedTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif'])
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
