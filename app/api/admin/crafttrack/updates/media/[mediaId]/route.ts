import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireAdminSession } from '@/lib/crafttrack/require-admin-session'
import { getCraftTrackPrivateMediaResponse } from '@/lib/crafttrack/private-media'

export const runtime = 'nodejs'

export async function GET(_request: Request, props: { params: Promise<{ mediaId: string }> }) {
  const params = await props.params
  const auth = await requireAdminSession()
  if (!auth.ok) return auth.response

  const media = await prisma.productionUpdateMedia.findUnique({
    where: { id: params.mediaId },
    select: { blobPath: true },
  })
  if (!media) return NextResponse.json({ ok: false, error: 'Media not found.' }, { status: 404 })
  return getCraftTrackPrivateMediaResponse(media.blobPath)
}
