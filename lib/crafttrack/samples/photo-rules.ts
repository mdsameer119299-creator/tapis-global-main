/** Rules for the OPTIONAL per-item sample photograph, shared by the picker UI and its tests.
 * Photographs are never required: no order, stage move or dispatch depends on one. */

export const SAMPLE_PHOTO_MAX_BYTES = 8 * 1024 * 1024
/** What the file chooser offers: JPG, JPEG, PNG and WebP. */
export const SAMPLE_PHOTO_ACCEPT = '.jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp'
export const SAMPLE_PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const
const EXTENSION = /\.(jpe?g|png|webp)$/i

/** Returns a plain-language reason the file cannot be used, or null when it is fine. The server checks again. */
export function validateSamplePhoto(file: { name: string; type: string; size: number }): string | null {
  const typeOk = (SAMPLE_PHOTO_TYPES as readonly string[]).includes(file.type)
  // Some browsers report an empty type for a valid file, so an allowed extension is accepted when the type is blank.
  const extOk = EXTENSION.test(file.name)
  if (!(typeOk || (file.type === '' && extOk))) return 'Use a JPG, JPEG, PNG or WebP image.'
  if (file.size <= 0) return 'This file is empty.'
  if (file.size > SAMPLE_PHOTO_MAX_BYTES) return 'Each photograph must be 8MB or smaller.'
  return null
}

export type SampleImageFormat = 'jpeg' | 'png' | 'webp'
const MIME_OF: Record<SampleImageFormat, string> = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }

/** Identifies the REAL format from the first bytes of the file (the browser-declared type is only a claim).
 * Returns null for anything that is not a JPEG, PNG or WebP: GIF, AVIF, HEIC, SVG, PDF, HTML, renamed files, etc. */
export function detectSampleImageFormat(head: Uint8Array): SampleImageFormat | null {
  const at = (i: number) => head[i]
  if (head.length >= 3 && at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return 'jpeg'
  if (head.length >= 8 && at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47 && at(4) === 0x0d && at(5) === 0x0a && at(6) === 0x1a && at(7) === 0x0a) return 'png'
  // WebP: "RIFF" <4 byte size> "WEBP"
  if (head.length >= 12 && at(0) === 0x52 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x46 && at(8) === 0x57 && at(9) === 0x45 && at(10) === 0x42 && at(11) === 0x50) return 'webp'
  return null
}

/** The SERVER-side check: the same four formats as the picker, enforced on what was actually uploaded.
 * The declared type, size and file signature must all agree; a blank declared type is accepted only with an allowed
 * extension AND a matching signature. Returns a reason, or null when the file is acceptable. */
export function validateSampleImageUpload(file: { name: string; type: string; size: number }, head: Uint8Array): string | null {
  const basic = validateSamplePhoto(file)
  if (basic) return basic
  const format = detectSampleImageFormat(head)
  if (!format) return 'Use a JPG, JPEG, PNG or WebP image.'
  if (file.type !== '' && file.type !== MIME_OF[format]) return 'Use a JPG, JPEG, PNG or WebP image.'
  return null
}
