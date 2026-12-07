import { get } from '@vercel/blob'

export async function getCraftTrackPrivateMediaResponse(blobPath: string): Promise<Response> {
  const token = process.env.CRAFTTRACK_PRIVATE_BLOB_READ_WRITE_TOKEN
  if (!token) return new Response('Private media storage is not configured.', { status: 503 })

  const result = await get(blobPath, { access: 'private', token })
  if (!result || result.statusCode !== 200) return new Response('Media not found.', { status: 404 })

  return new Response(result.stream, {
    headers: {
      'Content-Type': result.blob.contentType || 'application/octet-stream',
      'Cache-Control': 'private, no-store, max-age=0',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}
