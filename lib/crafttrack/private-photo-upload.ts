// Shared, dependency-free rules for CraftTrack production-update photo uploads.
// Imported by both the admin upload route (server) and the admin panel (browser), so it must stay
// free of server-only modules and must never read environment variables or tokens.

export const PHOTO_MAX_BYTES = 8 * 1024 * 1024
export const PHOTO_ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif']

/**
 * Vercel Functions reject request bodies above 4.5 MB. Files up to this size keep using the
 * existing multipart route (works on the staging Supabase driver too); larger files go straight
 * from the browser to the private Blob store. Kept comfortably below the platform limit to leave
 * room for multipart framing and the caption field.
 */
export const PHOTO_SERVER_UPLOAD_MAX_BYTES = 4_000_000

export function shouldUploadDirectly(fileSizeBytes: number): boolean {
  return fileSizeBytes > PHOTO_SERVER_UPLOAD_MAX_BYTES
}

const photoFolder = (updateId: string) => `crafttrack/production-updates/${updateId}/`

/** Reduces a client-supplied file name to letters, digits, dot, underscore and hyphen. */
export function sanitizePhotoFileName(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() ?? ''
  const cleaned = base
    .replace(/[^A-Za-z0-9._-]/g, '-')
    .replace(/\.{2,}/g, '.')
    .replace(/^\.+/, '')
    .slice(-100)
  return cleaned || 'photo'
}

export function buildPhotoUploadPath(updateId: string, fileName: string): string {
  return `${photoFolder(updateId)}${sanitizePhotoFileName(fileName)}`
}

/**
 * True only for a single, plain file name directly inside this update's own folder. Used to refuse
 * upload tokens, and to refuse completion callbacks, that point anywhere else.
 */
export function isPhotoPathForUpdate(updateId: string, pathname: string): boolean {
  const folder = photoFolder(updateId)
  if (typeof pathname !== 'string' || !pathname.startsWith(folder)) return false
  const name = pathname.slice(folder.length)
  return name.length > 0 && name.length <= 200 && /^[A-Za-z0-9._-]+$/.test(name) && !name.includes('..')
}
