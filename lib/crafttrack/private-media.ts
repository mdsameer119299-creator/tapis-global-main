import { getPrivateMedia, resolveMediaStorage } from '@/lib/crafttrack/media-storage'

export async function getCraftTrackPrivateMediaResponse(blobPath: string): Promise<Response> {
  const config = resolveMediaStorage()
  if (!config.ok) {
    console.error('[crafttrack] private media storage unavailable:', config.reason)
    return new Response('Private media storage is not configured.', { status: 503 })
  }

  const media = await getPrivateMedia(config, blobPath)
  if (!media) return new Response('Media not found.', { status: 404 })

  return new Response(media.stream, {
    headers: {
      'Content-Type': media.contentType || 'application/octet-stream',
      'Cache-Control': 'private, no-store, max-age=0',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}
