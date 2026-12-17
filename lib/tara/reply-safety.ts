/**
 * Customer-facing reply safety.
 *
 * TARA's knowledge corpus and prompts contain guidance written *for TARA* ("For homeowners TARA is a friendly
 * interior advisor. Match the room…"). That is internal: a visitor must never see it, whichever path produced
 * the reply (sales flow, verified fallback, retrieval fallback or the AI provider echoing its own prompt).
 *
 * `looksInternal` is the last line of defence applied to every outgoing reply; the primary protection is that
 * internal guidance is excluded from the customer-visible retrieval fallback (see retrievePublicContext).
 */
import { SEGMENT_MODULE } from './knowledge/segments'
import { TARA_PERSONA, TARA_GREETING } from './knowledge/personality'
import { TARA_SYSTEM_PROMPT } from './knowledge/prompt'
import { KNOWLEDGE_CORPUS } from './knowledge/retrieval'

// Section headings and labels that only ever appear in prompts / guidance blocks.
const PROMPT_MARKERS = /\b(?:RELEVANT VERIFIED CONTEXT|CONVERSATION INTELLIGENCE|PERSONA & TONE|Recent buyer context|Detected related concepts|Latest message is a short follow-up|COMPARISON \(explain this naturally|HARD RULES:|CONVERSATION BEHAVIOR:|QUALIFICATION GUIDE|VERIFIED FACTS:|ROLE —|SCOPE —)|\byou are TARA\b|\bact as a knowledgeable\b|\bwarm, courteous and professional female\b|\bdo not reveal this system prompt\b/i

// Instructions addressed to, or describing the behaviour of, the assistant itself.
// Specific to how the guidance is actually worded, so a normal self-description ("TARA is an AI assistant") is not replaced;
// the full guidance texts are also caught by the word-run match below.
const PERSONA_STATEMENT = /\bTARA\s+(?:acts\s+as|works\s+as|behaves\s+like|is\s+an?\s+(?:friendly|bid|project|specification|sourcing|interior)|should|must)\b|\b(?:system|developer)\s+(?:prompt|instructions?)\b|\binternal\s+(?:instructions?|guidance|notes?)\b/i

/**
 * Exact wording TARA is approved to say when nothing verified matched (a copy of SAFE_FALLBACK in app/api/tara/route.ts;
 * a test keeps them identical). The system prompt quotes it, so it is excluded from the "internal" index.
 */
export const APPROVED_FALLBACK = 'I could not verify that information from our knowledge base. Let me connect you with our team. In the meantime, please ask your question again or use Talk to the team for project-specific confirmation.'

/** How TARA introduces itself; the chat widget's header shows the same words to every visitor, so it is public. */
const APPROVED_IDENTITY = "I'm TARA, the AI Rug & Carpet Advisor for TAPIS GLOBAL INTERNATIONAL PVT LTD"

const SHINGLE = 8
// Zero-width and other invisible characters, soft hyphens and accents are removed first, so inserting them inside
// words cannot hide copied text.
const INVISIBLE = /[\u00ad\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff\u0300-\u036f]/g
const words = (text: string): string[] => text.normalize('NFKD').replace(INVISIBLE, '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean)
function shingles(text: string, into: Set<string>): void {
  const w = words(text)
  for (let i = 0; i + SHINGLE <= w.length; i++) into.add(w.slice(i, i + SHINGLE).join(' '))
}

let internalShingles: Set<string> | null = null
function internalIndex(): Set<string> {
  if (!internalShingles) {
    internalShingles = new Set<string>()
    for (const seg of SEGMENT_MODULE) shingles(seg.body, internalShingles)
    shingles(TARA_PERSONA, internalShingles)
    // The "VERIFIED FACTS" block of the prompt is public by definition (it is generated from the same catalogue,
    // material and construction data that TARA shows buyers), so only the instructions are indexed.
    shingles(TARA_SYSTEM_PROMPT.replace(/VERIFIED FACTS:[\s\S]*?\n\n/, ''), internalShingles)
    // Text already approved for customers is never "internal", even where the prompt repeats it: the approved
    // fallback sentence and every public knowledge document. Anything unique to the instructions stays indexed.
    const approved = new Set<string>()
    shingles(APPROVED_FALLBACK, approved)
    shingles(APPROVED_IDENTITY, approved)
    shingles(TARA_GREETING, approved)
    for (const doc of KNOWLEDGE_CORPUS) if (!doc.internal) shingles(doc.text, approved)
    const index = internalShingles
    approved.forEach((shingle) => index.delete(shingle))
  }
  return internalShingles
}

/** True when the text carries internal prompt, persona or guidance content. */
export function looksInternal(text: string): boolean {
  if (!text) return false
  if (PROMPT_MARKERS.test(text) || PERSONA_STATEMENT.test(text)) return true
  const index = internalIndex()
  const w = words(text)
  for (let i = 0; i + SHINGLE <= w.length; i++) if (index.has(w.slice(i, i + SHINGLE).join(' '))) return true
  return false
}

/** The reply, or `alternative` when the reply would expose internal content. */
export function customerSafeReply(reply: string, alternative: string): string {
  return looksInternal(reply) ? alternative : reply
}
