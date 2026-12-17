import type { TaraTurn } from './provider'

type Application = 'hotel' | 'home' | 'office' | 'other'

const BUYING_INTENT = /\b(looking for|searching for|need|want|interested in|sourcing|source|require|planning to buy|buying|procure|procurement)\b/i
const PRODUCT = /\b(rugs?|carpets?|floor coverings?)\b/i
const DIRECT_QUESTION = /\b(what|which|why|how|when|where|who|do|does|did|can|could|would|is|are|will|please explain)\b/i
const COMMERCIAL_INTENT = /\b(price|pricing|cost|rate|quote|quotation|moq|minimum order|sample|payment|dispatch|delivery|lead time|production time)\b/i

function applicationOf(text: string): Application | null {
  if (/\b(hotel|hotels|hospitality|resort|guesthouse)\b/i.test(text)) return 'hotel'
  if (/\b(home|homes|homeowner|homeowners|house|apartment|villa|residential|living space|bedrooms?|living rooms?|dining rooms?|nursery)\b/i.test(text)) return 'home'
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

// "two rugs" is a quantity as much as "2 rugs" is. A number word counts only when a unit follows within two
// descriptive words (never across "of": "one of our hotel rooms" is not a quantity).
const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, hundred: 100 }
const NUMBER_WORD_BEFORE_UNIT = new RegExp(`\\b(${Object.keys(NUMBER_WORDS).join('|')})\\b(?=\\s+(?:(?!of\\b)[a-z-]+\\s+){0,2}?(?:${QUANTITY_UNITS})\\b)`, 'gi')
const withDigits = (text: string): string => text.replace(NUMBER_WORD_BEFORE_UNIT, (word) => String(NUMBER_WORDS[word.toLowerCase()]))

// TARA asked how many, and the buyer answered with just a number: "2" means 2 pieces.
const QUANTITY_QUESTION = /\b(how many|quantity|qty|number of (?:pieces|units|rugs|carpets))\b/i
const BARE_NUMBER = /^\s*(?:about|around|approx(?:imately)?|roughly)?\s*(\d[\d,]*)\s*$/i

/** The buyer's own words, with number words as digits and a bare number answer read as a quantity. */
function buyerTexts(turns: TaraTurn[]): string[] {
  const texts: string[] = []
  turns.forEach((turn, i) => {
    if (turn.role !== 'user') return
    let text = turn.content.trim()
    if (!text) return
    const bare = text.match(BARE_NUMBER)
    const previous = turns[i - 1]
    if (bare && previous?.role === 'assistant' && QUANTITY_QUESTION.test(previous.content)) text = `${bare[1]} pieces`
    texts.push(withDigits(text))
  })
  return texts
}

/** The quantity as the buyer gave it, tidied for repeating back: "2 pcs" -> "2 pieces". */
function quantityPhrase(text: string): string | null {
  const described = text.match(DESCRIBED_QUANTITY)
  if (described) {
    const count = Number(described[0].match(/^\d[\d,]*/)![0].replace(/,/g, ''))
    return described[0].replace(/\s+/g, ' ').toLowerCase().replace(/\bpcs?\b/, count === 1 ? 'piece' : 'pieces')
  }
  const labelled = text.match(/\b(?:quantity|qty)\s*[:=-]?\s*(\d[\d,]*)/i)
  return labelled ? `${labelled[1]} pieces` : null
}

/** True when the whole message is only a quantity ("2 pcs", "about 10 pieces"). */
function isBareQuantity(text: string): boolean {
  const phrase = text.match(DESCRIBED_QUANTITY)
  if (!phrase) return false
  const rest = text.replace(phrase[0], '').replace(/\b(?:about|around|approx(?:imately)?|roughly|please|pls|only|just|total)\b/gi, '').replace(/[^a-z0-9]/gi, '')
  return rest === ''
}

const INFORMATION_REQUEST = /\b(tell me|explain|difference|why|how|what|which)\b/i
// Care, fitting, comparison and process questions are knowledge requests even without a question mark.
const INFORMATION_TOPIC = /\b(care|clean(?:ing)?|maintenance|maintain|fitting|install(?:ation|ed)?|differences?|compare|comparison|vs|versus|process|history|meaning|made)\b/i
const ACKNOWLEDGEMENT_OPENER = /^(?:Thank you|Of course|Understood|Certainly|Thanks, that helps|Thanks for the context)\.\s+/

/**
 * Builds the next useful sales-discovery turn when paid AI is unavailable.
 * It deliberately uses the buyer's conversation history, asks one question,
 * and returns null for factual/commercial questions handled by verified
 * knowledge fallbacks. No external calls, model usage, or lead capture.
 *
 * A short answer to TARA's own question ("2 pcs", "two rugs") continues the enquiry even when the buyer never
 * used a buying verb, and a quantity given in answer to TARA is acknowledged before the next question.
 */
function compose(turns: TaraTurn[], acknowledge: boolean): string | null {
  const texts = buyerTexts(turns)
  if (texts.length === 0) return null

  const history = texts.join(' ')
  const latest = texts[texts.length - 1]
  const prior = texts.slice(0, -1).join(' ')

  // The very first thing typed is only a quantity ("2 pcs"): take it, and ask what it is for.
  if (texts.length === 1 && isBareQuantity(latest)) {
    return `Understood, ${quantityPhrase(latest)}. What kind of space is this for — a home, hotel, office or another project?`
  }

  const explicitRequest = BUYING_INTENT.test(history) && PRODUCT.test(history)

  // A short answer continues an enquiry that never used a buying verb ("rugs for my home" -> "2 pcs") only when it
  // really is an answer to a question TARA just asked, and never when the conversation is a knowledge question,
  // a pricing/sample/delivery enquiry (those keep their own flows) or the buyer is asking for information.
  const lastUser = turns.map((turn) => turn.role).lastIndexOf('user')
  const asked = turns[lastUser - 1]
  // A bare quantity is a quantity whatever TARA said last; anything else must answer a question TARA asked.
  const answeringQuestion = isBareQuantity(latest) || (asked?.role === 'assistant' && /\?\s*$/.test(asked.content.trim()))
  const shortAnswer = texts.length > 1 && !latest.includes('?') && latest.split(/\s+/).length <= 6
  const informational = INFORMATION_REQUEST.test(latest) || INFORMATION_TOPIC.test(latest)
  const buyerAskedAQuestion = texts.slice(0, -1).some((text) => text.includes('?'))
  const continuingEnquiry = shortAnswer && answeringQuestion && !informational && !buyerAskedAQuestion && !COMMERCIAL_INTENT.test(prior)
    && (applicationOf(prior) !== null || (PRODUCT.test(prior) && isBareQuantity(latest)))
  if (!explicitRequest && !continuingEnquiry) return null

  const generalHelpRequest = /\b(?:can|could|would) you (?:help|assist|guide|suggest|recommend)\b/i.test(latest)
  if (COMMERCIAL_INTENT.test(latest) || (latest.includes('?') && DIRECT_QUESTION.test(latest) && !generalHelpRequest)) return null

  // Only a quantity that answers a question TARA has just asked is acknowledged.
  const answeringTara = acknowledge && turns[turns.length - 1].role === 'user' && asked?.role === 'assistant'
  const quantity = answeringTara ? quantityPhrase(latest) : null
  const reply = (text: string): string => {
    if (!quantity) return text
    const acknowledgement = `Understood, ${quantity}.`
    return ACKNOWLEDGEMENT_OPENER.test(text) ? text.replace(ACKNOWLEDGEMENT_OPENER, `${acknowledgement} `) : `${acknowledgement} ${text}`
  }

  const application = applicationOf(history)
  if (!application) {
    // If the buyer has already supplied a quantity or dimensions, do not
    // send them backwards to the application question. Ask for the missing
    // specification first (e.g. "500 jute rugs for USA" -> size).
    if (hasQuantity(history) && !hasDimensions(history)) {
      return reply('Thank you. What approximate size or dimensions do you need for each rug?')
    }
    return reply('Certainly. What kind of space are you sourcing the carpet or rug for — a home, hotel, office or another project?')
  }

  if (!hasArea(history, application)) {
    if (application === 'hotel') return reply('Understood. Which part of the hotel is this for — guest rooms, corridors, the lobby or another area?')
    if (application === 'home') return reply('Of course. Which room are you furnishing — the living room, bedroom, dining area or somewhere else?')
    if (application === 'office') return reply('Thanks, that helps. Is the carpet for the reception, work areas, meeting rooms or another part of the office?')
    return reply('Thanks for the context. Which specific area of the project will the carpet or rug be used in?')
  }

  if (!hasDimensions(history)) {
    return reply('That gives me a clearer picture. Do you have approximate dimensions or the total floor area? An estimate is perfectly fine.')
  }

  if (!hasQuantity(history)) {
    return reply(application === 'hotel'
      ? 'Thank you. Approximately how many rooms or corridor areas will this cover?'
      : 'Thank you. Approximately how many pieces or separate areas should we allow for?')
  }

  return reply('That gives me a useful starting brief. Would you like me to suggest suitable materials and constructions for this area?')
}

export function buildSalesConversationReply(turns: TaraTurn[]): string | null {
  return compose(turns, true)
}

/**
 * The next discovery question on its own, without the leading acknowledgement ("Thank you." / "Understood."),
 * so that a greeting can say hello and then continue from what the buyer has already told us.
 */
export function buildSalesNextStep(turns: TaraTurn[]): string | null {
  const reply = compose(turns, false)
  if (!reply) return null
  const match = reply.match(/^[^.?!]+[.!]\s+(\S[\s\S]*)$/)
  return match ? match[1] : null
}
