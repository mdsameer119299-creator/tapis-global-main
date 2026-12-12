import { NextResponse } from 'next/server'
import { notFound } from 'next/navigation'

/** Sample Tracking is OFF unless CRAFTTRACK_SAMPLES_ENABLED is exactly "true".
 * With it off every sample page and API answers 404 and the navigation links
 * are not rendered, so the module can be merged and deployed dark. */
export function isSamplesEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.CRAFTTRACK_SAMPLES_ENABLED === 'true'
}

/** API routes: return this (instead of doing any work) when the flag is off. */
export function samplesDisabledResponse(): NextResponse {
  return NextResponse.json({ ok: false, error: 'Not found.' }, { status: 404 })
}

/** Server-component pages: call first thing. */
export function requireSamplesEnabledOrNotFound(): void {
  if (!isSamplesEnabled()) notFound()
}
