import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { buildMetadata } from '@/lib/metadata'
import { SEO_BASE_URL } from '@/lib/seo'
import {
  webPageSchema,
  breadcrumbSchema,
  faqSchema,
  serviceSchema,
  buildJsonLd,
} from '@/lib/structured-data'
import { getIndiaLocation, getAllIndiaSlugs } from '@/lib/seo-landing'
import LandingPage from '@/components/landing/LandingPage'
import MarketDeepDive from '@/components/landing/MarketDeepDive'

type Props = { params: Promise<{ location: string }> }

export function generateStaticParams() {
  return getAllIndiaSlugs().map((location) => ({ location }))
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const params = await props.params;
  const page = getIndiaLocation(params.location)
  if (!page) return {}
  return buildMetadata({
    title:       page.seoTitle,
    description: page.seoDescription,
    keywords:    page.seoKeywords,
    canonical:   `${SEO_BASE_URL}/india/${page.slug}`,
  })
}

export default async function IndiaLocationPage(props: Props) {
  const params = await props.params;
  const page = getIndiaLocation(params.location)
  if (!page) notFound()

  const url = `${SEO_BASE_URL}/india/${page.slug}`
  // WebPage + BreadcrumbList + FAQPage only. No LocalBusiness schema is emitted
  // for these cities — Tapis Global has no physical location in them (it
  // manufactures in Bhadohi and produces for buyers in the city).
  const PAGE_JSONLD = JSON.stringify(
    buildJsonLd(
      webPageSchema({
        title:       page.seoTitle,
        description: page.seoDescription,
        url,
        imageUrl:    `${SEO_BASE_URL}${page.heroImage}`,
      }),
      breadcrumbSchema([
        { name: 'Home',  url: SEO_BASE_URL },
        { name: 'India', url: `${SEO_BASE_URL}/india` },
        { name: page.label, url },
      ]),
      faqSchema(page.faqs.map((f) => ({ q: f.q, a: f.a }))),
      serviceSchema({ areaName: page.label, areaType: 'City', url }),
    ),
  )

  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: PAGE_JSONLD }} />
      <LandingPage page={page} />
      <MarketDeepDive page={page} />
    </>
  )
}
