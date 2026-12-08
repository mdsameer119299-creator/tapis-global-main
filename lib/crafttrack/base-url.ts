import { SEO_BASE_URL } from '@/lib/seo'

/** Origin used for every link inside CraftTrack emails (set-password,
 * dashboard, ...). Production and any run where VERCEL_ENV is unset keep the
 * canonical production origin exactly as before. Vercel Preview/Development
 * builds use their own origin, so a staging email can never send a customer
 * (or tester) to the production website. NEXT_PUBLIC_SITE_URL, when set for
 * that environment, wins over the deployment host. */
export function getCraftTrackBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  if (env.VERCEL_ENV !== 'preview' && env.VERCEL_ENV !== 'development') return SEO_BASE_URL
  const configured = env.NEXT_PUBLIC_SITE_URL?.trim()
  if (configured) return configured.replace(/\/+$/, '')
  if (env.VERCEL_URL) return `https://${env.VERCEL_URL}`
  return 'http://localhost:3000'
}
