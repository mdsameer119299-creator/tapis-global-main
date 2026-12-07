'use client'

// Next.js 15 only allows `next/dynamic` with `ssr: false` inside Client
// Components, so the root layout imports these browser-only widgets from here.
import dynamic from 'next/dynamic'

export const Loader = dynamic(() => import('@/components/layout/Loader'), { ssr: false })
export const StickyBar = dynamic(() => import('@/components/layout/StickyBar'), { ssr: false })
export const FloatingWhatsApp = dynamic(() => import('@/components/layout/FloatingWhatsApp'), { ssr: false })
export const Analytics = dynamic(() => import('@/components/analytics/Analytics'), { ssr: false })
export const AttributionInit = dynamic(() => import('@/components/analytics/AttributionInit'), { ssr: false })
export const Consent = dynamic(() => import('@/components/analytics/Consent'), { ssr: false })
export const Tara = dynamic(() => import('@/components/tara/Tara'), { ssr: false })
export const CraftTrackLauncher = dynamic(() => import('@/components/crafttrack/CraftTrackLauncher'), { ssr: false })
