import type { TaraTurn } from './provider'

type Application = 'hotel' | 'home' | 'office' | 'other'

const BUYING_INTENT = /\b(looking for|searching for|need|want|interested in|sourcing|source|require|planning to buy|buying|procure|procurement)\b/i
const PRODUCT = /\b(rugs?|carpets?|floor coverings?)\b/i
const DIRECT_QUESTION = /\b(what|which|why|how|when|where|who|do|does|did|can|could|would|is|are|will|please explain)\b/i
const COMMERCIAL_INTENT = /\b(price|pricing|cost|rate|quote|quotation|moq|minimum order|sample|payment|dispatch|delivery|lead time|production time)\b/i

function applicationOf(text: string): Application | null {
  if (/\b(hotel|hotels|hospitality|resort|guesthouse)\b/i.test(text)) return 'hotel'
  if (/\b(home|house|apartment|villa|residential|living space)\b/i.test(text)) return 'home'
  if (/\b(office|workspace|commercial office|corporate|showroom|retail store|shop)\b/i.test(text)) return 'office'
  if (/\b(restaurant|school|mosque|hospital|institution|public building|convention centre|airport)\b/i.test(text)) return 'other'
  return null
}

function hasArea(text: string, application: Application): boolean {
  if (application === 'hotel') return /\b(guest rooms?|corridors?|hallways?|lobby|reception|banquet|restaurant|stairs?|conference rooms?)\b/i.test(text)
  if (application === 'home') return /\b(living rooms?|bedrooms?|dining rooms?|hallways?|stairs?|nursery|kids? rooms?|study|home office)\b/i.test(text)
  // The bare word "office" names the application, not the area; only a specific kind of office counts as an area.
  if (application === 'office') return /\b(reception|meeting rooms?|workspaces?|(?:private|executive|open[- ]plan|manager'?s?|director'?s?) offices?|corridors?|lobby|boardroom|conference rooms?)\b/i.test(text)
  return /\b(reception|corridors?|hallways?|lobby|dining|guest areas?|rooms?|stairs?|entrance)\b/i.test(text)
}

function hasDimensions(text: string): boolean {
  const dimensionPair = /\b\d+(?:\.\d+)?\s*(?:ft|feet|foot|in|inch|inches|cm|mm|m|metres?|meters?)\s*(?:x|×|by)\s*\d+(?:\.\d+)?(?:\s*(?:ft|feet|foot|in|inch|inches|cm|mm|m|metres?|meters?))?\b/i
  const singleDimension = /\b\d+(?:\.\d+)?\s*(?:ft|feet|foot|in|inch|inches|cm|mm|m|metres?|meters?)\b/i
  const floorArea = /\b\d+(?:\.\d+)?\s*(?:sqm|sq\s*m|square\s*met(?:er|re)s?|square feet|sq\s*ft)\b/i
  const labelled = /\b(area|dimensions?|measurement)\s*[:=-]/i
  return dimensionPair.test(text) || singleDimension.test(text) || floorArea.test(text) || labelled.test(text)
}

// Words that describe a measurement or size rather than the product being counted.
const MEASURE_WORDS = 'ft|feet|foot|in|inch|inches|cm|mm|m|metres?|meters?|sqm|sq|sqft|square|x|by|star'
const QUANTITY_UNITS = 'pcs?|pieces?|units?|sets?|rooms?|corridors?|rugs?|carpets?|areas?|rolls?'
// A count followed, after up to three descriptive words, by a unit: "500 jute rugs", "200 hand tufted wool carpets".
const DESCRIBED_QUANTITY = new RegExp(`\\b\\d[\\d,]*(?:\\.\\d+)?\\s+(?!(?:${MEASURE_WORDS})\\b)(?:[a-z-]+\\s+){0,3}?(?:${QUANTITY_UNITS})\\b`, 'i')

function hasQuantity(text: string): boolean {
  return /\b(?:around|about|approx(?:imately)?|roughly)?\s*\d[\d,]*(?:\.\d+)?\s*(?:pcs?|pieces?|units?|sets?|rooms?|corridors?|rugs?|carpets?|areas?|rolls?)\b|\b(quantity|qty)\s*[:=-]?\s*\d/i.test(text) || DESCRIBED_QUANTITY.test(text)
}

/**
 * Builds the next useful sales-discovery turn when paid AI is unavailable.
 * It deliberately uses the buyer's conversation history, asks one question,
 * and returns null for factual/commercial questions handled by verified
 * knowledge fallbacks. No external calls, model usage, or lead capture.
 */
export function buildSalesConversationReply(turns: TaraTurn[]): string | null {
  const userTurns = turns.filter((turn) => turn.role === 'user')
  if (userTurns.length === 0) return null

  const history = userTurns.map((turn) => turn.content.trim()).filter(Boolean).join(' ')
  const latest = userTurns[userTurns.length - 1].content.trim()
  if (!history || !latest || !BUYING_INTENT.test(history) || !PRODUCT.test(history)) return null
  const generalHelpRequest = /\b(?:can|could|would) you (?:help|assist|guide|suggest|recommend)\b/i.test(latest)
  if (COMMERCIAL_INTENT.test(latest) || (latest.includes('?') && DIRECT_QUESTION.test(latest) && !generalHelpRequest)) return null

  const application = applicationOf(history)
  if (!application) {
    // If the buyer has already supplied a quantity or dimensions, do not
    // send them backwards to the application question. Ask for the missing
    // specification first (e.g. "500 jute rugs for USA" -> size).
    if (hasQuantity(history) && !hasDimensions(history)) {
      return 'Thank you. What approximate size or dimensions do you need for each rug?'
    }
    return 'Certainly. What kind of space are you sourcing the carpet or rug for — a home, hotel, office or another project?'
  }

  if (!hasArea(history, application)) {
    if (application === 'hotel') return 'Understood. Which part of the hotel is this for — guest rooms, corridors, the lobby or another area?'
    if (application === 'home') return 'Of course. Which room are you furnishing — the living room, bedroom, dining area or somewhere else?'
    if (application === 'office') return 'Thanks, that helps. Is the carpet for the reception, work areas, meeting rooms or another part of the office?'
    return 'Thanks for the context. Which specific area of the project will the carpet or rug be used in?'
  }

  if (!hasDimensions(history)) {
    return 'That gives me a clearer picture. Do you have approximate dimensions or the total floor area? An estimate is perfectly fine.'
  }

  if (!hasQuantity(history)) {
    return application === 'hotel'
      ? 'Thank you. Approximately how many rooms or corridor areas will this cover?'
      : 'Thank you. Approximately how many pieces or separate areas should we allow for?'
  }

  return 'That gives me a useful starting brief. Would you like me to suggest suitable materials and constructions for this area?'
}

/**
 * The next discovery question on its own, without the leading acknowledgement ("Thank you." / "Understood."),
 * so that a greeting can say hello and then continue from what the buyer has already told us.
 */
export function buildSalesNextStep(turns: TaraTurn[]): string | null {
  const reply = buildSalesConversationReply(turns)
  if (!reply) return null
  const match = reply.match(/^[^.?!]+[.!]\s+(\S[\s\S]*)$/)
  return match ? match[1] : null
}
