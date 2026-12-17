import { TARA_GREETING } from './knowledge/personality'
import type { TaraTurn } from './provider'

/**
 * Greetings and small talk for TARA.
 *
 * Pure text logic: no I/O, no state, no randomness and no clock of its own. The chat route calls
 * `smallTalkReply` before the sales and enquiry flow. It returns a short reply only when the WHOLE
 * visitor message is social ("Hi", "Good morning, how are you?", "Thanks", "Bye"). Anything that also
 * carries a buyer request returns null, so the existing sales flow handles it.
 *
 * Tone: polished and approachable, one or two short sentences, no emoji, no exclamation marks.
 * Wording is fixed rather than rotated; a reply only changes when the visitor repeats themselves,
 * so TARA never sends the same message twice in a row.
 */

type Kind = 'greet' | 'time' | 'how' | 'thanks' | 'nice' | 'ack' | 'bye'
export type DayPart = 'morning' | 'afternoon' | 'evening'

export interface SmallTalkOptions {
  /** Part of the day in India Standard Time, only when the visitor is known to be in India. */
  dayPart?: DayPart | null
  /**
   * The next discovery question for a live enquiry (see buildSalesNextStep). When the visitor has already shared a
   * requirement, a greeting says hello and then continues with this instead of a generic "continue" prompt.
   */
  nextStep?: string | null
}

const ADDRESS = '(?: (?:tara|there|team|sir|madam|ma am|everyone|all|again|friend))*'
const PATTERNS: Array<[Kind, RegExp]> = [
  ['time', new RegExp(`^good (morning|afternoon|evening)${ADDRESS}$`)],
  ['bye', new RegExp(`^(?:bye+|goodbye|good bye|bye bye|see you(?: later| soon| tomorrow)?|see ya|talk (?:to you )?(?:later|soon)|speak (?:to you )?(?:later|soon)|take care|have a (?:good|great|nice|lovely|wonderful) (?:day|one|evening|night|weekend)|good ?night|cya|ttyl|that'?s all(?: for now| for today)?|that will be all|that'?s it|nothing else|i'?m done|im done)(?: (?:for now|then|tara|thanks|thank you|for today|everyone))*$`)],
  ['nice', new RegExp(`^(?:nice|good|great|lovely|pleased) to meet you${ADDRESS}(?: too)?$|^(?:nice|pleasure) meeting you${ADDRESS}$|^(?:it'?s )?a pleasure${ADDRESS}$|^pleasure to meet you${ADDRESS}$`)],
  ['thanks', /^(?:(?:ok|okay|sure|alright|great|cool|perfect|fine|got it)(?: then)? )?(?:thank you|thankyou|thanks|thank u|thx|ty|many thanks|much appreciated|appreciate it|i appreciate it|cheers)(?: (?:tara|so much|a lot|very much|again|for (?:your |the )?(?:help|time|information|info|that|reply|response)))*$/],
  ['how', new RegExp(`^(?:how are you(?: doing| today| guys)?|how are u|how r u|how r you|how do you do|how is it going|how'?s it going|hows it going|how'?s everything|how have you been|how'?s your day|how is your day|what'?s up|whats up|wassup|sup)${ADDRESS}$`)],
  ['greet', new RegExp(`^(?:hi+|he+y+a?|hel+o+|hiya|howdy|namaste|salaam|salam|assalamu ?alaikum|greetings|hola)${ADDRESS}$`)],
  ['ack', /^(?:ok+|okay|okk+|kk?|sure|alright|all right|fine|got it|i see|understood|cool|great|perfect|noted|awesome|wonderful|excellent|sounds good|no problem|fair enough)(?: (?:then|tara|great))*$/],
]

const BUYER_INTENT = /\b(rugs?|carpets?|dhurries|dhurrie|kilims?|jute|wool|sisal|viscose|cotton|moq|price|prices|pricing|quote|quotation|samples?|quantity|pieces|pcs|sqm|importer|distributor|wholesaler|hotel|project|orders?|manufactur\w*|custom\w*|size|dimensions?|requirement)\b|\b\d+\s*(?:x|by)\s*\d+/i
const GENERIC_ASK = /how can i (?:help|assist)|what can i help|anything else i can help|anything else you need/i

// Each phrase has a first form and a short follow-up form used only when the previous TARA message already said it.
const ASK: [string, string] = ['How can I help you today?', 'What can I help you with?']
const ASK_CONTEXT: [string, string] = ['Would you like to continue with your requirement?', "I'm here whenever you are ready to continue with your requirement."]
const HOW: [string, string] = ["I'm well, thank you for asking.", "I'm well, thank you."]
const THANKS: [string, string] = ["You're welcome. If you have any other questions about our carpets and rugs, I'm happy to help.", "You're welcome."]
const THANKS_CONTEXT: [string, string] = ["You're welcome. Is there anything you would like to add or change in your requirement?", "Not at all. I'm here whenever you would like to continue with your requirement."]
const NICE: [string, string] = ['Nice to meet you too.', 'Likewise.']
const ACK: [string, string] = ['Certainly. Please let me know if you have any questions.', 'Of course.']
const ACK_CONTEXT: [string, string] = ['Certainly. We can continue with your requirement whenever you are ready.', "Of course. I'm here when you are ready to continue."]
const BYE: [string, string] = ['Thank you for visiting TAPIS GLOBAL. Have a good day, and please come back any time.', 'Goodbye, and take care.']
const BYE_CONTEXT: [string, string] = ['Thank you for visiting TAPIS GLOBAL. Please come back any time to continue with your requirement.', 'Goodbye, and take care.']
const NOTHING_NEW = 'I am here whenever you are ready.'
const NOTHING_NEW_CONTEXT = 'Whenever you are ready, we can continue with your requirement.'

function segmentsOf(message: string): string[] {
  return message
    .toLowerCase()
    .replace(/[’`]/g, "'")
    .split(/[,.!?;:\n]+|\band\b/)
    .map((part) => part.replace(/[^a-z0-9'\s]/g, ' ').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
}

function classify(segment: string): { kind: Kind; phrase?: string } | null {
  for (const [kind, pattern] of PATTERNS) {
    const match = pattern.exec(segment)
    if (match) return { kind, phrase: kind === 'time' ? `good ${match[1]}` : undefined }
  }
  return null
}

const capitalise = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/** Part of the day in India Standard Time (UTC+05:30, no daylight saving). null = late night, use a neutral greeting. */
export function istDayPart(now: Date): DayPart | null {
  const hour = new Date(now.getTime() + 330 * 60 * 1000).getUTCHours()
  if (hour >= 5 && hour < 12) return 'morning'
  if (hour >= 12 && hour < 17) return 'afternoon'
  if (hour >= 17 && hour < 21) return 'evening'
  return null
}

/** True only when the visitor's country or time zone says India, so an IST greeting is reliable. */
export function visitorInIndia(country: string | null | undefined, timeZone: string | null | undefined): boolean {
  if ((country || '').trim().toUpperCase() === 'IN') return true
  const zone = (timeZone || '').trim()
  return zone === 'Asia/Kolkata' || zone === 'Asia/Calcutta'
}

export function smallTalkReply(turns: TaraTurn[], options: SmallTalkOptions = {}): string | null {
  let lastIndex = -1
  for (let i = turns.length - 1; i >= 0; i--) if (turns[i].role === 'user') { lastIndex = i; break }
  if (lastIndex < 0) return null
  const message = turns[lastIndex].content
  if (BUYER_INTENT.test(message)) return null

  const segments = segmentsOf(message)
  if (segments.length === 0 || segments.length > 4) return null
  const found = segments.map(classify)
  if (found.some((item) => item === null)) return null
  const kinds = new Set(found.map((item) => (item as { kind: Kind }).kind))
  const visitorPhrase = found.find((item) => item?.kind === 'time')?.phrase

  const before = turns.slice(0, lastIndex)
  const lastAssistant = [...before].reverse().find((turn) => turn.role === 'assistant')?.content ?? ''
  // The visitor was just welcomed by the chat-open message, so a first greeting is not welcomed twice.
  const afterOpening = lastAssistant === TARA_GREETING
  const hasRequirement = before.some((turn) => turn.role === 'user' && BUYER_INTENT.test(turn.content))

  // "Okay" / "Sure" answer a question TARA has just asked; only treat them as small talk
  // when the last assistant message was not a specific question.
  const onlyAck = kinds.size === 1 && kinds.has('ack')
  if (onlyAck && /\?\s*$/.test(lastAssistant.trim()) && !GENERIC_ASK.test(lastAssistant)) return null

  // First form unless TARA's previous message already contained it.
  const form = ([first, repeat]: [string, string]) => (lastAssistant.includes(first) ? repeat : first)
  // With a live requirement and a known next step, continue from it rather than asking the visitor to start over.
  const nextStep = options.nextStep?.trim()
  const ask = () => (hasRequirement && nextStep ? nextStep : form(hasRequirement ? ASK_CONTEXT : ASK))

  let text: string
  if (kinds.has('bye')) {
    text = form(hasRequirement ? BYE_CONTEXT : BYE)
  } else if (kinds.has('nice')) {
    text = `${form(NICE)} ${ask()}`
  } else if (kinds.has('thanks')) {
    text = form(hasRequirement ? THANKS_CONTEXT : THANKS)
  } else if (kinds.has('how') || kinds.has('greet') || kinds.has('time')) {
    // The visitor's own "Good morning" is mirrored. Otherwise a time-based greeting is used only when the
    // caller supplied an IST day part for a visitor known to be in India; everything else is neutral.
    const word = visitorPhrase ? capitalise(visitorPhrase) : options.dayPart ? `Good ${options.dayPart}` : 'Hello'
    const greeted = kinds.has('greet') || kinds.has('time')
    const how = kinds.has('how')
    // Welcome only a visitor who has not yet shared a requirement; a returning visitor gets a plain greeting.
    const opener = !greeted ? '' : afterOpening ? `${word}.` : lastAssistant.startsWith(word) ? `${word} again.` : how || hasRequirement ? `${word}.` : `${word}, and welcome to TAPIS GLOBAL.`
    text = [opener, how ? form(HOW) : '', ask()].filter(Boolean).join(' ')
  } else {
    text = form(hasRequirement ? ACK_CONTEXT : ACK)
  }
  // Never send the same message twice in a row.
  return text === lastAssistant ? (hasRequirement ? NOTHING_NEW_CONTEXT : NOTHING_NEW) : text
}
