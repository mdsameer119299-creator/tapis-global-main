import { NextResponse } from 'next/server'
import { taraProviderAvailable, taraComplete } from '@/lib/tara/provider'
import { TARA_SYSTEM_PROMPT, retrieveContext, retrievePublicContext, needsHandoff, TARA_CATEGORIES, TARA_MATERIALS } from '@/lib/tara/knowledge'
import { looksInternal, customerSafeReply } from '@/lib/tara/reply-safety'
import { smallTalkReply, istDayPart, visitorInIndia } from '@/lib/tara/small-talk'
import { buildConversationSignals, buildConversationGuidance } from '@/lib/tara/conversation-intelligence'
import { buildRecommendation } from '@/lib/tara/recommend'
import { buildComparison } from '@/lib/tara/compare'
import { buildSalesConversationReply, buildSalesNextStep } from '@/lib/tara/sales-conversation'
import { retrieveArticleContext } from '@/lib/knowledge/content'
import { getClientIp } from '@/lib/enquiry-rate-limit'
import {
  TARA_LIMITS, sanitizeTurns, decide, burst, parseCookies,
  isValidSid, newSessionId, signCounter, verifyCounter,
} from '@/lib/tara/guard'

export const runtime = 'nodejs'

const HANDOFF_MSG = 'I can keep helping you here. For project-specific prices, MOQ, payment terms, samples, quotations or confirmed capabilities, the TAPIS GLOBAL team must confirm the details. Use Talk to the team to send your requirement to our sales team; they can follow up by email or WhatsApp using the contact details you provide. You can also continue chatting with me.'
const QUOTA_MSG = 'We have covered a lot here. You can continue browsing categories and materials, or use Talk to the team if you want the TAPIS GLOBAL team to review your project details.'
// Exact wording is intentional: never invent an answer when nothing verified
// matched — say so plainly and offer the human handoff, then keep the door
// open to continued chat (retains "ask your question again" for that reason). lib/tara/reply-safety.ts keeps an
// identical copy (APPROVED_FALLBACK) so the outbound safety check treats it as approved text; a test keeps them equal.
const SAFE_FALLBACK = 'I could not verify that information from our knowledge base. Let me connect you with our team. In the meantime, please ask your question again or use Talk to the team for project-specific confirmation.'

function leadCaptureReason(message: string): string | null {
  const text = message.toLowerCase()
  if (/\b(moq|minimum order|minimum order quantity)\b/.test(text)) return 'MOQ'
  if (/\b(price|pricing|cost|rate|quotation|quote|how much)\b/.test(text)) return 'pricing and quotation'
  if (/\b(sample|samples)\b/.test(text)) return 'samples'
  if (/\b(production time|production period|manufacturing time|manufacturing period|lead time|turnaround time|dispatch time|dispatch period|delivery time|how long)\b/.test(text)) return 'production timeline'
  return null
}

function commercialNextQuestion(context: string): string {
  const text = context.toLowerCase().replace(/[’']/g, "'")
  const hasProduct = /\b(jute|wool|cotton|viscose|leather|sisal|dhurrie|dhurries|kilim|kilims|hand[\s-]?tufted|hand[\s-]?knotted|coir|rug|rugs|carpet|carpets)\b/.test(text)
  // Recognize common buyer formats, including units on both dimensions.
  const hasDimensions = /\b\d+(?:\.\d+)?\s*(?:ft|feet|foot|in|inch|inches|cm|mm|m|metres?|meters?|')\s*(?:x|×|by)\s*\d+(?:\.\d+)?\s*(?:ft|feet|foot|in|inch|inches|cm|mm|m|metres?|meters?|')?\b|\b\d+(?:\.\d+)?\s*(?:x|×|by)\s*\d+(?:\.\d+)?\s*(?:ft|feet|foot|in|inch|inches|cm|mm|m|metres?|meters?)\b|\b\d+(?:\.\d+)?\s*(?:ft|feet|foot|in|inch|inches|cm|mm|m|metres?|meters?)\b/i.test(text)
  // Approximate counts and product-specific units such as "500 rugs" count too.
  const hasQuantity = /\b(?:around|about|approx(?:imately)?|roughly)?\s*\d[\d,]*(?:\.\d+)?\s*(?:pcs?|pieces?|units?|sets?|rolls?|rugs?|carpets?|mats?|dhurries|kilims|sqm|sq\s*m|square\s*met(?:er|re)s?)\b|\b(quantity|qty)\s*[:=-]?\s*\d/.test(text)
  const hasDestination = /\b(destination|ship to|shipping to|deliver to|delivery to|market is|country is|for the .* market)\b/.test(text) || /\b(india|usa|united states|uk|united kingdom|britain|canada|australia|uae|united arab emirates|dubai|abu dhabi|germany|france|netherlands|holland|italy|spain|saudi arabia|qatar|kuwait|singapore|japan|new zealand|south africa|switzerland|ireland|belgium|sweden|norway|denmark)\b/.test(text)
  if (!hasProduct) return 'Which carpet or rug category are you interested in?'
  if (!hasDimensions) return 'What approximate size or dimensions do you need?'
  if (!hasQuantity) return 'Approximately how many pieces do you need?'
  if (!hasDestination) return 'Which country will the order be delivered to?'
  return 'I have the key details to start your enquiry. Would you like me to pass this request to the TAPIS GLOBAL team?'
}

function verifiedFallback(message: string): string | null {
  const text = message.trim().toLowerCase()

  // Sample requests are captured without promising availability or charges.
  if (/\b(need (?:a )?sample|request (?:a )?sample|sample request|sample before (?:placing )?(?:an )?order|sample for approval|send (?:me )?(?:a )?sample|want (?:a )?sample|sample availability|sample charges|are samples available|is (?:a )?sample available|can (?:i|we) get (?:a )?sample|do you (?:provide|offer|have) samples?|i need (?:a )?samples?|can (?:i|we) request (?:a )?sample)\b/.test(text)) {
    return `Yes, you can request a sample. The sample format, availability, charges and timing depend on the product, material, design and specifications, so our team will confirm them for your project. Use Talk to an Expert or the enquiry form to send us your requirement. It will reach the TAPIS GLOBAL sales team, who can follow up by email or WhatsApp using the contact details you provide. ${commercialNextQuestion(text)}`
  }

  // Commercial details are never guessed. Keep the conversation moving by
  // explaining what determines a quote and asking for the next useful detail.
  if (/\b(price|prices|pricing|cost|rate|quotation|quote|moq|minimum order quantity|minimum order|payment terms|bulk order)\b/.test(text)) {
    return `MOQ and pricing are not fixed for every rug or carpet. They depend on the design, material and fibre grade, construction, quality, size, density, colour details, customisation and total quantity. Our team reviews the specification and confirms the applicable MOQ and quotation. Use Talk to an Expert or the enquiry form to share your requirement with our sales team. They can follow up by email or WhatsApp using the contact details you provide. ${commercialNextQuestion(text)}`
  }

  // Answer specific product-category questions from the verified catalogue registry.
  const genericCategoryTerms = new Set(['rug', 'rugs', 'carpet', 'carpets', 'wool', 'cotton', 'viscose', 'leather', 'sisal', 'jute', 'hotel', 'hospitality', 'commercial', 'premium', 'residential', 'natural fibre', 'natural fiber'])
  const requestedCategories = TARA_CATEGORIES.filter((category) =>
    [category.name, category.slug.replace(/-/g, ' '), ...(category.tags || []).filter((tag) => !genericCategoryTerms.has(tag.toLowerCase()))]
      .some((term) => term.length > 2 && text.includes(term.toLowerCase())),
  )
  if (requestedCategories.length && /\b(do you make|do you manufacture|can you make|can you manufacture|do you have|do you offer|do you supply|can you supply|are you making|available|tell me about|what is|what are)\b/.test(text)) {
    const names = requestedCategories.map((category) => category.name).join(', ')
    const descriptions = requestedCategories.map((category) => category.blurb).join(' ')
    return `Yes, ${names} are included in the TAPIS GLOBAL product range. ${descriptions} We manufacture to buyer specifications. Exact material options, construction, MOQ, sample arrangements, pricing and production schedule are confirmed by the team against your design and quantity. Would you like to share your requirement through Talk to an Expert or the enquiry form?`
  }

  // Give buyers a useful catalogue-level answer even when no AI provider is configured.
  if (/\b(what products|which products|product range|product categories|what categories|which categories|categories (?:do you|does tapis global) (?:offer|make|have|manufacture)|what (?:do|does) (?:you|tapis global) manufacture|types of (?:carpets|rugs)|what kinds of (?:carpets|rugs))\b/.test(text)) {
    const products = TARA_CATEGORIES.map((category) => category.name).join(', ')
    return `TAPIS GLOBAL works across these carpet and rug categories: ${products}. We manufacture to buyer specifications rather than operating as a ready-stock shop. Which category or project are you sourcing for?`
  }

  if (/\b(what materials|which materials|available materials|materials do you use|what fibres|which fibres)\b/.test(text)) {
    const materials = TARA_MATERIALS.map((material) => material.name).join(', ')
    return `Our material options include ${materials}. The best choice depends on the look, feel, application, construction and care requirements. Where will the rug or carpet be used?`
  }

  if (/\b(which material is best|best material|recommend a material|material for my (?:home|room|hotel|office))\b/.test(text)) {
    return 'The right material depends on the space and the look you want. Wool is often considered for a soft, versatile rug; jute for a natural textured look; and viscose or bamboo silk for a decorative sheen. Where will you use the rug — a living room, bedroom, hotel or another space?'
  }

  // Buyer-segment answers use the company's verified buyer list and ask for one
  // practical project detail, without promising unverified capabilities.
  if (/\b(architect|interior designer|hotel|resort|hospitality|importer|importing|distributor|wholesaler|dealer|retailer|builder|developer|oem|private label|institutional|procurement)\b/.test(text)) {
    if (/\b(oem|private label)\b/.test(text)) {
      return 'Yes. TAPIS GLOBAL supports OEM and private-label carpet and rug manufacturing to a buyer’s brief. The team confirms the exact product and production requirements project by project. Are you looking for an existing design to be produced under your brand, or a new custom design?'
    }
    if (/\b(importer|importing|distributor|wholesaler|dealer|retailer)\b/.test(text)) {
      return 'TAPIS GLOBAL works with importers, distributors, wholesalers, dealers and furniture retailers. We manufacture carpets and rugs to buyer specifications rather than supplying from a retail ready-stock range. Which product category are you sourcing, and for which country or market?'
    }
    if (/\b(hotel|resort|hospitality|procurement)\b/.test(text)) {
      return 'TAPIS GLOBAL works with hotels, resorts and hospitality procurement teams on carpet and rug requirements. The suitable construction and specifications depend on the area and expected foot traffic. Is this for guest rooms, corridors, a lobby or another area?'
    }
    if (/\b(architect|interior designer|builder|developer|institutional)\b/.test(text)) {
      return 'TAPIS GLOBAL works with architects, interior designers, builders, developers and institutional buyers on specified carpet and rug projects. We can discuss design, dimensions, material, construction and quantities against your brief. What type of space or project are you specifying for?'
    }
  }

  if (/\b(ready\s*stock|in stock|available stock|stock available|ready-made|readymade)\b/.test(text)) {
    return 'TAPIS GLOBAL INTERNATIONAL PVT LTD primarily manufactures carpets and rugs to order and does not operate as a retail or ready-stock store. We can manufacture according to your required design, size, colours, material, construction and quantity. What type of carpet or rug, approximate size and quantity do you need?'
  }

  if (/\b(how (?:many|much) (?:days|weeks)|how long|lead time|production time|production period|manufacturing time|manufacturing period|turnaround time|dispatch time|dispatch period|delivery time|when (?:will|can).*(?:ready|dispatch))\b/.test(text)) {
    return 'Typical production and dispatch is approximately 3–4 weeks. The actual schedule depends on the design, material, construction, quality, sizes, quantity, sampling and order specifications. The TAPIS GLOBAL team confirms the timeline after reviewing your brief. If you share the product, dimensions and quantity, I can help prepare your enquiry.'
  }

  if (/\b(kilim|kilims|dhurrie|dhurries|durry|durries)\b/.test(text)) {
    return 'Yes, TAPIS GLOBAL INTERNATIONAL PVT LTD supports made-to-order carpet and rug categories including flatwoven products such as kilims and dhurries, subject to the required design, size, colours, material and quantity. Are you sourcing them for a home, retail/wholesale business, hospitality project or another application?'
  }

  if (/\b(difference|different|vs\.?|versus)\b/.test(text) && /\bcarpet(s)?\b/.test(text) && /\brug(s)?\b/.test(text)) {
    return 'The terms carpet and rug are sometimes used interchangeably, but generally a rug is a movable floor covering that covers part of a room, while carpet can also refer to larger floor coverings or wall-to-wall installations. Terminology varies by market and buyer. Are you choosing a floor covering for a particular room or project?'
  }

  if (/\b(custom|customise|customize|made to order|manufacture|manufacturer)\b/.test(text)) {
    return 'Yes. TAPIS GLOBAL INTERNATIONAL PVT LTD is a B2B made-to-order carpet and rug manufacturer. Products can be developed to buyer specifications including design, size, colours, material, fibre quality, construction and quantity. What type of carpet or rug are you looking to manufacture?'
  }

  return null
}

// Resolve common one- or two-word buyer answers against the recent conversation.
// This keeps guided mode conversational instead of returning an unrelated retrieval snippet.
function shortFollowUpFallback(signals: ReturnType<typeof buildConversationSignals>): string | null {
  if (!signals.isShortFollowUp) return null
  const context = signals.recentUserContext
  const latest = signals.latestNormalized

  // Quote/sample qualification is deliberately progressive: inspect buyer
  // messages only (not TARA's own questions) and ask for one missing detail.
  if (/\b(quote|quotation|price|pricing|cost|sample|samples)\b/.test(context)) {
    return commercialNextQuestion(context)
  }

  if (/\b(hotel|hospitality|resort|guest room|lobby|corridor)\b/.test(context) &&
      /\b(guest rooms?|corridors?|lobby|reception|restaurant|banquet|hallways?)\b/.test(latest)) {
    return `Got it — ${latest}. What approximate carpet or rug size and quantity do you need for this area?`
  }

  if (/\b(importer|importing|distributor|wholesaler|dealer|retailer)\b/.test(context)) {
    if (/\b(jute|wool|cotton|viscose|leather|sisal|dhurrie|dhurries|kilim|kilims|hand tufted|hand knotted|coir|rug|rugs|carpet|carpets)\b/.test(latest)) {
      return `Understood — ${latest}. Which country is the destination market, and what approximate quantity are you considering?`
    }
    return `Thanks, noted: ${latest}. Which carpet or rug category are you sourcing, and what approximate quantity do you need?`
  }

  if (/\b(oem|private label)\b/.test(context) && /\b(existing design|new custom design|new design|custom design)\b/.test(latest)) {
    return `Understood — ${latest}. Which product category would you like us to develop or manufacture under your brand?`
  }

  if (/\b(architect|interior designer|builder|developer|institutional)\b/.test(context) &&
      /\b(hotel|resort|office|residential|apartment|villa|lobby|guest room|corridor|living room|bedroom)\b/.test(latest)) {
    return `Got it — ${latest}. Do you have approximate dimensions and quantity for the carpet or rug requirement?`
  }

  return null
}

// Built from retrieved text WITHOUT a model rewriting it, so only public knowledge may be used: guidance written
// for TARA (e.g. the buyer-segment notes) is excluded, and anything that still looks internal is dropped.
function verifiedRetrievalFallback(query: string): string | null {
  const context = retrievePublicContext(query).split('\n').filter((line) => !looksInternal(line)).map((line) => line.trim()).filter(Boolean)
  if (context.length === 0) return null
  const concise = context.slice(0, 2).join(' ')
  return `${concise.slice(0, 700)}${concise.length > 700 ? '…' : ''} If you tell me a little more about what you are looking for, I can narrow this down further.`
}

function withSession(res: NextResponse, sid: string, aiTurns: number): NextResponse {
  const common = { httpOnly: true, sameSite: 'lax' as const, secure: process.env.NODE_ENV === 'production', path: '/', maxAge: 60 * 60 * 24 * 30 }
  res.cookies.set('tara_sid', sid, common)
  res.cookies.set('tara_ai', signCounter(sid, aiTurns), common)
  return res
}

export async function POST(req: Request) {
  const declared = Number(req.headers.get('content-length') || 0)
  if (declared && declared > TARA_LIMITS.maxBodyBytes) {
    return NextResponse.json({ available: true, reply: 'Your message is too large. Please shorten it.' }, { status: 413 })
  }

  const cookies = parseCookies(req.headers.get('cookie'))
  const sid = isValidSid(cookies['tara_sid']) ? cookies['tara_sid'] : newSessionId()
  let aiTurns = verifyCounter(sid, cookies['tara_ai'])

  const ip = getClientIp(req)
  if (burst(`ip:${ip}`) || burst(`sid:${sid}`)) {
    return withSession(NextResponse.json({ available: true, reply: 'You are sending messages quickly — please wait a moment and try again.' }, { status: 429 }), sid, aiTurns)
  }

  let raw: string
  try { raw = await req.text() } catch {
    return withSession(NextResponse.json({ available: true, reply: 'Sorry, I could not read that. Please try again.' }, { status: 400 }), sid, aiTurns)
  }
  if (Buffer.byteLength(raw) > TARA_LIMITS.maxBodyBytes) {
    return withSession(NextResponse.json({ available: true, reply: 'Your message is too large. Please shorten it.' }, { status: 413 }), sid, aiTurns)
  }
  let body: { messages?: unknown }
  try { body = JSON.parse(raw) } catch {
    return withSession(NextResponse.json({ available: true, reply: 'Sorry, I could not read that. Please try again.' }, { status: 400 }), sid, aiTurns)
  }
  const turns = sanitizeTurns(body.messages)
  if (turns.length === 0) {
    return withSession(NextResponse.json({ available: true, reply: 'Please type your question about carpets or rugs.' }, { status: 400 }), sid, aiTurns)
  }

  const lastUser = [...turns].reverse().find((t) => t.role === 'user')?.content ?? ''
  // Greetings and small talk are answered directly (no AI call, no lead prompt); anything that also
  // carries a buyer request returns null and continues into the existing sales flow below.
  // A time-based greeting (IST) is used only when the visitor is known to be in India; otherwise it stays neutral.
  const inIndia = visitorInIndia(req.headers.get('x-vercel-ip-country'), req.headers.get('x-vercel-ip-timezone'))
  // A greeting during a live enquiry continues from what the buyer has already shared (never asks it again):
  // the next step is worked out from the conversation as it stood before the greeting.
  const lastUserIndex = turns.map((t) => t.role).lastIndexOf('user')
  const nextStep = buildSalesNextStep(turns.slice(0, Math.max(lastUserIndex, 0)))
  const smallTalk = smallTalkReply(turns, { dayPart: inIndia ? istDayPart(new Date()) : null, nextStep })
  if (smallTalk) {
    return withSession(NextResponse.json({ available: true, reply: smallTalk, handoffSuggested: false }), sid, aiTurns)
  }

  const decision = decide(needsHandoff(lastUser), aiTurns)
  if (decision === 'handoff') {
    return withSession(NextResponse.json({ available: true, reply: HANDOFF_MSG, handoffSuggested: true, leadCaptureSuggested: true, leadCaptureReason: leadCaptureReason(lastUser) || 'project enquiry' }), sid, aiTurns)
  }
  if (decision === 'quota') {
    return withSession(NextResponse.json({ available: true, reply: QUOTA_MSG, handoffSuggested: true, leadCaptureSuggested: true, leadCaptureReason: leadCaptureReason(lastUser) || 'project enquiry' }), sid, aiTurns)
  }

  const signals = buildConversationSignals(turns)
  // A product comparison, when detected, is answered directly (works even with
  // no AI key). Otherwise fall back to verified answers / retrieval.
  const comparison = buildComparison(signals)
  const salesConversationReply = buildSalesConversationReply(turns)
  const fallbackReply = comparison || salesConversationReply || verifiedFallback(signals.latestNormalized) || shortFollowUpFallback(signals) || verifiedRetrievalFallback(signals.retrievalQuery)
  if (!taraProviderAvailable()) {
    return withSession(NextResponse.json({ available: true, reply: customerSafeReply(fallbackReply || SAFE_FALLBACK, SAFE_FALLBACK), handoffSuggested: false, degraded: true, leadCaptureSuggested: Boolean(leadCaptureReason(lastUser)), leadCaptureReason: leadCaptureReason(lastUser) }), sid, aiTurns)
  }

  // Retrieval prioritizes verified product knowledge (module corpus) BEFORE
  // generic website content — product knowledge is always placed first.
  const moduleContext = retrieveContext(signals.retrievalQuery)
  const articleContext = retrieveArticleContext(signals.retrievalQuery, { maxChars: 1200, maxChunks: 4 })
  const context = [moduleContext, articleContext].filter(Boolean).join('\n')
  const guidance = buildConversationGuidance(signals)
  // Comparison intent takes priority; otherwise offer a recommendation when there's enough signal.
  const recommendation = buildRecommendation(signals)
  const guidanceBlock = comparison
    ? `${guidance}\nCOMPARISON (explain this naturally, in your own words, using these verified points): ${comparison}`
    : recommendation ? `${guidance}\n${recommendation}` : guidance
  const system = `${TARA_SYSTEM_PROMPT}\n\n${guidanceBlock}${context ? `\n\nRELEVANT VERIFIED CONTEXT:\n${context}` : ''}`
  try {
    const completion = await taraComplete(system, turns, TARA_LIMITS.timeoutMs())
    // The model may echo its own prompt or persona text; if it does, the visitor gets the safe reply instead.
    const reply = customerSafeReply(completion, customerSafeReply(fallbackReply || SAFE_FALLBACK, SAFE_FALLBACK))
    aiTurns += 1
    return withSession(NextResponse.json({ available: true, reply, handoffSuggested: false, leadCaptureSuggested: Boolean(leadCaptureReason(lastUser)), leadCaptureReason: leadCaptureReason(lastUser) }), sid, aiTurns)
  } catch (error) {
    console.error('[tara] provider completion failed', error instanceof Error ? error.message : 'unknown provider error')
    return withSession(NextResponse.json({ available: true, reply: customerSafeReply(fallbackReply || SAFE_FALLBACK, SAFE_FALLBACK), handoffSuggested: false, degraded: true, leadCaptureSuggested: Boolean(leadCaptureReason(lastUser)), leadCaptureReason: leadCaptureReason(lastUser) }), sid, aiTurns)
  }
}
