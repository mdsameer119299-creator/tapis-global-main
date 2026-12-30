// app/robots.ts
// Next.js App Router auto-generates /robots.txt from this file.

import type { MetadataRoute } from 'next'
import { SEO_BASE_URL } from '@/lib/seo'

// Private paths. A crawler follows only the most specific group that matches it,
// so every named group below must repeat this list.
const PRIVATE_PATHS = ['/api/', '/admin/', '/private/']

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        // Allow all crawlers
        userAgent: '*',
        allow: '/',
        disallow: PRIVATE_PATHS,
      },
      {
        // GPTBot is OpenAI's training crawler (ChatGPT search uses OAI-SearchBot).
        // To opt out of training, replace allow/disallow with: disallow: '/'
        userAgent: 'GPTBot',
        allow: '/',
        disallow: PRIVATE_PATHS,
      },
    ],
    sitemap:  `${SEO_BASE_URL}/sitemap.xml`,
    host:     SEO_BASE_URL,
  }
}
