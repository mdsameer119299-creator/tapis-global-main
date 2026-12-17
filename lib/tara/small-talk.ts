import { TARA_GREETING } from './knowledge/personality'
import type { TaraTurn } from './provider'

/**
 * Greetings and small talk for TARA.
 *
 * Pure text logic: no I/O, no state. The chat route calls `smallTalkReply` before the
 * sales and enquiry flow. It returns a short, natural reply only when the WHOLE visitor
 * message is social ("Hi", "Good morning, how are you?", "Thanks", "Bye"). Anything that
 * also carries a buyer request returns null, so the existing sales flow handles it.
 */

type Kind = 'greet' | 'time' | 'how' | 'thanks' | 'nice' | 'ack' | 'bye'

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
const GENERIC_ASK = /how can i (?:help|assist)|how may i (?:help|assist)|what can i help|what brings you|anything else i can help|anything else you need/i

const OPENERS = ['Hello!', 'Hi there!', 'Hello, and welcome to TAPIS GLOBAL!', 'Welcome to TAPIS GLOBAL!']
const HOW = ["I'm doing very well, thank you for asking.", "I'm doing great, thank you. I hope you are too.", "I'm good, thank you for asking.", "I'm well, thank you!"]
const ASK = ['How can I help you today?', 'What can I help you with today?', 'How may I assist you?', 'What brings you to TAPIS GLOBAL today?']
const ASK_CONTEXT = [
  'Shall we carry on with your requirement, or is there something else I can help with?',
  'Would you like to continue with your enquiry, or is there anything else you need?',
  "I'm happy to pick up where we left off on your project whenever you're ready.",
  "Is there anything you'd like to add to your requirement?",
]
const THANKS = ["You're welcome! If you have any questions about our carpets and rugs, I'm happy to help.", 'My pleasure! I am here if anything else comes up.', 'Glad I could help! Feel free to ask me anything about our carpets and rugs.', "You're very welcome."]
const THANKS_CONTEXT = ["You're welcome! Is there anything you'd like to add or change on your requirement?", "My pleasure! I'm happy to carry on with your requirement whenever you are.", "Glad to help! Let me know if there's anything else about your project.", "You're very welcome. I'm here whenever you want to continue with your enquiry."]
const NICE = ['Nice to meet you too!', "It's a pleasure to meet you as well!", 'Lovely to meet you too!', 'The pleasure is mine!']
const ACK = ["Great, just let me know whenever you have a question.", "Of course. I'm here if you need anything.", "Sounds good. Feel free to ask whenever you're ready.", "Perfect. I'm here whenever you need me."]
const ACK_CONTEXT = ["Great, we can carry on with your requirement whenever you're ready.", "Sounds good. Let me know how you'd like to continue with your project.", "Of course. I'm here to continue with your enquiry whenever you're ready."]
const BYE = ['Thank you for stopping by. Take care, and welcome back any time.', "Goodbye for now, and have a good day! I'm here whenever you need me.", "Take care! Feel free to come back whenever you'd like help with carpets or rugs."]
const BYE_CONTEXT = ["Take care! Your requirement is noted in this chat, and I'm here whenever you'd like to continue.", "Thank you, and have a good day! Come back any time to continue with your enquiry.", "Goodbye for now. Take care, and welcome back whenever you'd like to carry on with your project."]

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

function pick(options: string[], recent: string[]): string {
  const fresh = options.filter((option) => !recent.some((text) => text.includes(option)))
  return (fresh.length ? fresh : options)[0]
}

const capitalise = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

export function smallTalkReply(turns: TaraTurn[]): string | null {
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
  const timePhrase = found.find((item) => item?.kind === 'time')?.phrase

  const before = turns.slice(0, lastIndex)
  const lastAssistant = [...before].reverse().find((turn) => turn.role === 'assistant')?.content ?? ''
  const recent = before.filter((turn) => turn.role === 'assistant' && turn.content !== TARA_GREETING).slice(-3).map((turn) => turn.content)
  const hasRequirement = before.some((turn) => turn.role === 'user' && BUYER_INTENT.test(turn.content))

  // "Okay" / "Sure" answer a question TARA has just asked; only treat them as small talk
  // when the last assistant message was not a specific question.
  const onlyAck = kinds.size === 1 && kinds.has('ack')
  if (onlyAck && /\?\s*$/.test(lastAssistant.trim()) && !GENERIC_ASK.test(lastAssistant) && lastAssistant !== TARA_GREETING) return null

  const ask = hasRequirement ? pick(ASK_CONTEXT, recent) : pick(ASK, recent)
  if (kinds.has('bye')) return pick(hasRequirement ? BYE_CONTEXT : BYE, recent)
  if (kinds.has('nice')) return `${pick(NICE, recent)} ${ask}`
  if (kinds.has('thanks')) return pick(hasRequirement ? THANKS_CONTEXT : THANKS, recent)
  if (kinds.has('how') || kinds.has('greet') || kinds.has('time')) {
    const opener = kinds.has('time') && timePhrase ? pick([`${capitalise(timePhrase)}!`, `${capitalise(timePhrase)} to you too!`, `A very ${timePhrase} to you!`, `${capitalise(timePhrase)}, and welcome to TAPIS GLOBAL!`], recent) : pick(OPENERS, recent)
    const greeted = kinds.has('greet') || kinds.has('time')
    const how = kinds.has('how') ? pick(HOW, recent) : ''
    return [greeted ? opener : '', how, ask].filter(Boolean).join(' ')
  }
  return pick(hasRequirement ? ACK_CONTEXT : ACK, recent)
}
