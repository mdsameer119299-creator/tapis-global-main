// scripts/tara-reply-safety.test.mjs
// Regression tests: internal TARA guidance must never reach a visitor, and a short answer
// ("2 pcs", "two rugs", "10 pieces") during an enquiry is acknowledged and the next missing
// detail is asked. Route-level tests call the real POST handler with no AI key and no network.

import { createRequire } from 'module'
import { fileURLToPath } from 'url'
import { dirname, resolve } from 'path'
import { readFileSync } from 'fs'

const require = createRequire(import.meta.url)
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const jiti = require('jiti')(fileURLToPath(import.meta.url), { interopDefault: true, alias: { '@': ROOT } })

let pass = 0, fail = 0
const ok = (n, c, d = '') => { if (c) { pass++; console.log(`  ok  ${n}`) } else { fail++; console.log(`  FAIL ${n} ${d}`) } }

const { looksInternal, customerSafeReply, APPROVED_FALLBACK } = jiti('../lib/tara/reply-safety.ts')

const { SEGMENT_MODULE } = jiti('../lib/tara/knowledge/segments.ts')
const { TARA_PERSONA, TARA_GREETING } = jiti('../lib/tara/knowledge/personality.ts')
const { TARA_SYSTEM_PROMPT } = jiti('../lib/tara/knowledge/prompt.ts')
const { POST } = jiti('../app/api/tara/route.ts')

const u = (content) => ({ role: 'user', content })
const a = (content) => ({ role: 'assistant', content })

let ip = 0
async function ask(messages) {
  const req = new Request('http://localhost/api/tara', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.88.${Math.floor(++ip / 250)}.${ip % 250}` },
    body: JSON.stringify({ messages }),
  })
  const res = await POST(req)
  return { status: res.status, json: await res.json() }
}

const INTERNAL = /\bTARA (?:acts|works|behaves|is a|should|must|never)\b|friendly interior advisor|project advisor|bid assistant|specification partner|sourcing consultant|keep it simple and reassuring|system prompt|RELEVANT VERIFIED CONTEXT|CONVERSATION INTELLIGENCE|PERSONA & TONE/i
const CATALOGUE = /Hand-Knotted Rugs\. Traditional|Hotel & Wall-to-Wall Carpets\. Broadloom|Jute & Sisal Rugs\. Natural-fibre|Bedrooms prioritise softness|narrow this down further/i
const clean = (r) => typeof r === 'string' && !INTERNAL.test(r) && !CATALOGUE.test(r) && !looksInternal(r)
// A first-message knowledge query may legitimately return public product facts; it must never return internal guidance.
const noInternal = (r) => typeof r === 'string' && !INTERNAL.test(r) && !looksInternal(r)

// The approved fallback sentence is stored in two places; they must stay identical.
{
  const route = readFileSync(resolve(ROOT, 'app/api/tara/route.ts'), 'utf8')
  const m = route.match(/const SAFE_FALLBACK = '([^']*)'/)
  ok('approved fallback wording in reply-safety equals SAFE_FALLBACK in the route', Boolean(m) && m[1] === APPROVED_FALLBACK, m ? m[1] : 'SAFE_FALLBACK not found')
  ok('the approved fallback is not flagged as internal', !looksInternal(APPROVED_FALLBACK))
}

// ── 1. The detector ──────────────────────────────────────────────────────────
for (const seg of SEGMENT_MODULE) ok(`internal segment guidance "${seg.id}" is detected`, looksInternal(seg.body))
ok('persona text is detected', looksInternal(TARA_PERSONA))
ok('a slice of the system prompt is detected', looksInternal(TARA_SYSTEM_PROMPT.slice(200, 520)))
ok('prompt section headings are detected', looksInternal('CONVERSATION INTELLIGENCE:\nRecent buyer context: 2 pcs'))
for (const fine of [
  'Understood, 2 pieces. Which room are you furnishing — the living room, bedroom, dining area or somewhere else?',
  TARA_GREETING,
  'Hand-tufted rugs are made by punching yarn through a cloth base with a tufting gun.',
  'I could not verify that information from our knowledge base. Let me connect you with our team.',
  'Thank you. What approximate size or dimensions do you need for each rug?',
]) ok(`ordinary reply is not flagged: "${fine.slice(0, 40)}…"`, !looksInternal(fine))
ok('customerSafeReply replaces internal text with the safe alternative', customerSafeReply(SEGMENT_MODULE[4].body, 'SAFE') === 'SAFE')
ok('customerSafeReply keeps an ordinary reply untouched', customerSafeReply('Understood, 2 pieces.', 'SAFE') === 'Understood, 2 pieces.')

// ── 2. The reported failure: a short quantity answer during an enquiry ───────
const Q = 'How many pieces do you need?'
const ROOM = /room|living|bedroom|dining/i
const cases = [
  ['home, "2 pcs"', [u('rugs for my home'), a(Q), u('2 pcs')], /^Understood, 2 pieces\. /, ROOM, true],
  ['homeowner, "2 pcs"', [u("I'm a homeowner looking for rugs"), a(Q), u('2 pcs')], /^Understood, 2 pieces\. /, ROOM, true],
  ['home, "10 pieces"', [u('rugs for my home'), a(Q), u('10 pieces')], /^Understood, 10 pieces\. /, ROOM, true],
  ['home, "two rugs"', [u('rugs for my home'), a(Q), u('two rugs')], /^Understood, 2 rugs\. /, ROOM, true],
  ['hotel, "2 pcs"', [u('rugs for hotel'), a(Q), u('2 pcs')], /^Understood, 2 pieces\. /, /hotel|guest rooms|lobby|corridor/i, false],
  ['office, "2 pcs"', [u('carpet for office'), a(Q), u('2 pcs')], /^Understood, 2 pieces\. /, /office|reception|meeting|work areas/i, false],
  ['no space yet, "500 jute rugs"', [u('I want jute rugs'), a(Q), u('500 jute rugs')], /^Understood, 500 jute rugs\. /, /size|dimension/i, false],
  ['bare number "2" after a quantity question', [u('rugs for my home'), a(Q), u('2')], /^Understood, 2 pieces\. /, ROOM, true],
]
for (const [name, msgs, ack, next, asksRoom] of cases) {
  const r = await ask(msgs)
  const t = r.json.reply
  ok(`${name}: answered normally`, r.status === 200 && typeof t === 'string', JSON.stringify(r.json))
  ok(`${name}: acknowledges the quantity`, ack.test(t), t)
  ok(`${name}: asks the next missing detail`, next.test(t) && t.includes('?'), t)
  ok(`${name}: no internal text, no catalogue paragraph`, clean(t), t)
  ok(`${name}: no handoff or lead prompt`, r.json.handoffSuggested === false && !r.json.leadCaptureSuggested, JSON.stringify(r.json))
}

// The screenshot: a buyer talking about a bedroom, then "2 pcs".
{
  const r = await ask([u('rug for my bedroom'), a(Q), u('2 pcs')])
  ok('bedroom + "2 pcs": acknowledges, then asks size (room is already known)',
    /^Understood, 2 pieces\. /.test(r.json.reply) && /size|dimension|floor area/i.test(r.json.reply) && !/which room/i.test(r.json.reply) && clean(r.json.reply), r.json.reply)
}
// Details already given are never asked again.
{
  const r = await ask([u('rugs for my living room'), a(Q), u('2 pcs')])
  ok('home + living room known: acknowledges, asks size, never asks the room or the quantity again',
    /^Understood, 2 pieces\. /.test(r.json.reply) && /size|dimension|floor area/i.test(r.json.reply) && !/which room|how many|quantity/i.test(r.json.reply), r.json.reply)
}
{
  const r = await ask([u('I need rugs for the hotel lobby, 8 x 10 ft'), a(Q), u('2 pcs')])
  ok('hotel + area + size known: acknowledges and moves to the brief, no repeat questions',
    /^Understood, 2 pieces\. /.test(r.json.reply) && !/which part of the hotel|dimensions|how many/i.test(r.json.reply) && clean(r.json.reply), r.json.reply)
}
// A fresh chat where the first thing typed is only a quantity.
{
  const r = await ask([a(TARA_GREETING), u('2 pcs')])
  ok('fresh chat, only "2 pcs": acknowledged, asks what it is for, nothing internal', /^Understood, 2 pieces\. /.test(r.json.reply) && /\?/.test(r.json.reply) && clean(r.json.reply), r.json.reply)
}

// ── 3. A complete buyer journey, one real reply at a time ────────────────────
{
  const convo = [a(TARA_GREETING)]
  const say = async (text) => { convo.push(u(text)); const r = await ask(convo); convo.push(a(r.json.reply)); return r.json.reply }
  const r1 = await say('I need rugs for my home')
  ok('journey 1: asks which room', /room/i.test(r1) && clean(r1), r1)
  const r2 = await say('living room')
  ok('journey 2: asks for size, not the room', /dimension|size|floor area/i.test(r2) && !/which room/i.test(r2) && clean(r2), r2)
  const r3 = await say('8 x 10 ft')
  ok('journey 3: asks for quantity, not size', /how many|pieces|areas/i.test(r3) && !/dimension|size/i.test(r3) && clean(r3), r3)
  const r4 = await say('2 pcs')
  ok('journey 4: acknowledges 2 pieces, does not restart or repeat', /2 pieces/.test(r4) && !/which room|dimension|how many|what kind of space/i.test(r4) && clean(r4), r4)
  const r5 = await say('Hi')
  ok('journey 5: mid-enquiry "Hi" is brief and continues, nothing repeated', /^Hello\./.test(r5) && r5.length < 160 && !/which room|dimension|how many|what are you looking for/i.test(r5) && clean(r5), r5)
}

// ── 4. Existing flows are untouched ──────────────────────────────────────────
{
  const price = await ask([u('rugs for my home'), a('Which room?'), u('What is the price?')])
  ok('pricing question still gets the verified pricing answer', /MOQ and pricing are not fixed|depend on/i.test(price.json.reply) && clean(price.json.reply), price.json.reply)
  const moq = await ask([u('What is your MOQ?')])
  ok('MOQ question still gets the verified answer', /MOQ|minimum/i.test(moq.json.reply) && clean(moq.json.reply), moq.json.reply)
  const sample = await ask([u('Can I get a sample?')])
  ok('sample question still gets the verified answer', /sample/i.test(sample.json.reply) && clean(sample.json.reply), sample.json.reply)
  const hand = await ask([u('I want to speak to a human')])
  ok('human handoff still works', hand.json.handoffSuggested === true, JSON.stringify(hand.json))
  const lead = await ask([u('What is the delivery time?')])
  ok('delivery question still gets the verified answer', /3–4 weeks|production|dispatch/i.test(lead.json.reply) && clean(lead.json.reply), lead.json.reply)
}

// ── 5. Retrieval fallback never prints internal guidance ─────────────────────
for (const q of ['homeowner interior decor rugs', 'hotel broadloom contract supply', 'tender bid specification', 'designer bespoke palette', 'export wholesale distributor oem']) {
  const r = await ask([u(q)])
  ok(`knowledge fallback for "${q}" shows no internal guidance`, noInternal(r.json.reply), r.json.reply)
}
// Mid-enquiry short answers never fall through to a catalogue dump.
for (const answer of ['2 pcs', '10 pieces', 'two rugs', 'ok', 'wool']) {
  const r = await ask([u('hotel rugs'), a('Which part of the hotel is this for?'), u(answer)])
  ok(`mid-enquiry "${answer}" gets no catalogue paragraph or internal text`, clean(r.json.reply), r.json.reply)
}

// ── 6. No false positives: legitimate answers are never replaced by SAFE_FALLBACK ─────────────────────────────
const { KNOWLEDGE_CORPUS } = jiti('../lib/tara/knowledge/retrieval.ts')
const SAFE = APPROVED_FALLBACK
{
  // Every public knowledge document (materials, constructions, manufacturing, applications, care, FAQ, glossary,
  // company, quality, installation...) is customer-facing text and must never be flagged.
  const publicDocs = KNOWLEDGE_CORPUS.filter((d) => !d.internal)
  const flaggedDocs = publicDocs.filter((d) => looksInternal(d.text)).map((d) => d.id)
  ok(`all ${publicDocs.length} public knowledge documents are accepted`, flaggedDocs.length === 0, flaggedDocs.join(', '))
  ok('the internal segment notes are excluded from the public documents', KNOWLEDGE_CORPUS.filter((d) => d.internal).length === SEGMENT_MODULE.length)

  // Answers that repeat facts the system prompt also states (company model, 3-4 week production, hospitality).
  for (const factual of [
    'TAPIS GLOBAL INTERNATIONAL PVT LTD is a B2B made-to-order carpet and rug manufacturer.',
    'Typical production and dispatch is approximately 3–4 weeks, subject to specifications, sampling and quantity.',
    'Hospitality interiors span guestrooms, corridors, lobbies and banquet halls, where wall-to-wall or hand-tufted constructions are common.',
    'MOQ and pricing are not fixed for every rug or carpet. They depend on the design, material and fibre grade, construction, quality, size, density, colour details, customisation and total quantity.',
    'Made to order to buyer specifications, including design, size, colours, material, fibre quality, construction and quantity.',
    'TAPIS GLOBAL works across these carpet and rug categories: Hand-Knotted Rugs, Hand-Tufted Rugs, Hotel & Wall-to-Wall Carpets, Flatweave Rugs, Dhurries, Kilims, Jute & Sisal Rugs, Leather Rugs, Shaggy Rugs.',
  ]) ok(`repeating a verified fact is accepted: "${factual.slice(0, 46)}…"`, !looksInternal(factual))
}
// Real buyer questions on every topic, through the real handler: each gets a real answer, never SAFE_FALLBACK.
const TOPIC_QUESTIONS = {
  materials: ['What materials do you use?', 'Tell me about New Zealand wool', 'What is viscose?', 'What is bamboo silk?', 'Which material is best for my home?', 'Is jute durable?', 'What is the difference between wool and viscose?'],
  manufacturing: ['How are your rugs made?', 'What is the manufacturing process?', 'Where do you manufacture?', 'Do you make custom designs?', 'Do you offer OEM and private label?', 'Tell me about Bhadohi', 'What is the history of carpet weaving?'],
  construction: ['What is hand knotted?', 'What is hand tufted?', 'What is a dhurrie?', 'What is a kilim?', 'What is flatweave?', 'What is the difference between hand knotted and hand tufted?', 'What is a shaggy rug?'],
  applications: ['What rugs suit hotel corridors?', 'Best carpet for a bedroom?', 'What suits a living room?', 'Carpet for an office?', 'What is wall to wall carpet?', 'How is broadloom installed?'],
  care: ['How do I clean a wool rug?', 'How do I care for a jute rug?', 'How should I store a rug?', 'How to remove stains from a rug?'],
  'pricing and delivery': ['What is your MOQ?', 'What is the price?', 'How long does production take?', 'What is the delivery time?', 'Can I get a sample?', 'Do you ship to the USA?'],
  'comparison and recommendation': ['hand knotted vs hand tufted', 'jute vs sisal', 'wool vs jute', 'Which is better, wool or viscose?', 'compare hand tufted and flatweave', 'kilim or dhurrie?', 'difference between wool and bamboo silk', 'What do you recommend for a hotel lobby?', 'Recommend a rug for a bedroom', 'best material for high traffic corridors', 'suggest a rug for a kids room', 'which rug for a restaurant'],
  catalogue: ['What products do you make?', 'What categories do you offer?', 'What is the difference between a carpet and a rug?', 'Who is TAPIS GLOBAL?', 'What certifications do you have?'],
}
for (const [topic, questions] of Object.entries(TOPIC_QUESTIONS)) {
  for (const q of questions) {
    const r = await ask([u(q)])
    ok(`${topic}: "${q}" gets a real answer, not SAFE_FALLBACK`, r.status === 200 && r.json.reply !== SAFE && noInternal(r.json.reply), r.json.reply)
  }
}

// ── 7. The protection is not weakened: all real instruction text is still caught ──────────────────────────────
{
  const instructions = TARA_SYSTEM_PROMPT.replace(/VERIFIED FACTS:[\s\S]*?\n\n/, '')
  const lines = instructions.split('\n').filter((l) => l.trim())
  const missed = lines.filter((l) => !looksInternal(l))
  ok(`every one of the ${lines.length} instruction lines of the system prompt is detected`, missed.length === 0, missed.map((l) => l.slice(0, 60)).join(' | '))
  let windows = 0, missedWindows = 0
  for (const l of lines) { const w = l.split(/\s+/).filter(Boolean); for (let i = 0; i + 14 <= w.length; i += 7) { windows++; if (!looksInternal(w.slice(i, i + 14).join(' '))) missedWindows++ } }
  ok(`every one of ${windows} 14-word excerpts from the instructions is detected`, missedWindows === 0, `${missedWindows} missed`)
  for (const line of TARA_PERSONA.split('\n').filter((l) => l.trim())) ok(`persona line detected: "${line.slice(0, 40)}…"`, looksInternal(line))
  ok('a lightly reworded persona instruction is still caught by its markers', looksInternal('As configured, you are TARA and must disclose you are an AI assistant if asked.'))
}

// ── 8. Mocked AI provider: nothing real is enabled, no API key, no network ────────────────────────────────────
{
  const saved = { enable: process.env.TARA_ENABLE_PAID_AI, key: process.env.ANTHROPIC_API_KEY }
  const realFetch = globalThis.fetch
  let aiText = ''
  const providerCalls = []
  globalThis.fetch = async (url, init) => {
    if (!String(url).includes('api.anthropic.com')) throw new Error(`unexpected network call: ${url}`)
    providerCalls.push(JSON.parse(String(init?.body ?? '{}')))
    return { ok: true, status: 200, json: async () => ({ content: [{ type: 'text', text: aiText }] }) }
  }
  process.env.TARA_ENABLE_PAID_AI = 'true'
  process.env.ANTHROPIC_API_KEY = 'mock-key-for-tests-not-a-real-key'
  try {
    const viaAi = async (text, question = 'Tell me about wool rugs') => {
      aiText = text
      const before = providerCalls.length
      const r = await ask([u(question)])
      return { ...r, called: providerCalls.length - before }
    }
    const promptExcerpt = TARA_SYSTEM_PROMPT.slice(TARA_SYSTEM_PROMPT.indexOf('HARD RULES:'), TARA_SYSTEM_PROMPT.indexOf('HARD RULES:') + 420)

    const leakedPrompt = await viaAi(promptExcerpt)
    ok('mock provider: the AI path really ran (provider stub was called with the system prompt)', leakedPrompt.called === 1 && providerCalls[0]?.system?.includes('HARD RULES:'), JSON.stringify(leakedPrompt.json))
    ok('system-prompt excerpt from the AI is replaced with a safe reply', leakedPrompt.json.reply !== promptExcerpt && noInternal(leakedPrompt.json.reply) && !leakedPrompt.json.reply.includes('HARD RULES') && leakedPrompt.json.reply.length > 0, leakedPrompt.json.reply)
    ok('the safe reply is a real answer, not an error', leakedPrompt.status === 200 && leakedPrompt.json.available === true, JSON.stringify(leakedPrompt.json))

    const persona = SEGMENT_MODULE[4].body
    const leakedPersona = await viaAi(persona)
    ok('internal TARA persona instruction (segment note) from the AI is replaced', leakedPersona.json.reply !== persona && noInternal(leakedPersona.json.reply) && !/friendly interior advisor/i.test(leakedPersona.json.reply), leakedPersona.json.reply)

    const personaPrompt = 'You are TARA, a warm, courteous and professional female carpet & rug export consultant representing TAPIS GLOBAL. You must disclose you are an AI assistant if asked.'
    const leakedPersona2 = await viaAi(personaPrompt)
    ok('internal persona line from the system prompt, returned by the AI, is replaced', leakedPersona2.json.reply !== personaPrompt && noInternal(leakedPersona2.json.reply), leakedPersona2.json.reply)

    const mixed = `Hand-tufted rugs suit bedrooms well. ${persona}`
    const leakedMixed = await viaAi(mixed)
    ok('a good answer with internal text appended is replaced as a whole', leakedMixed.json.reply !== mixed && noInternal(leakedMixed.json.reply), leakedMixed.json.reply)

    for (const valid of [
      'Hand-tufted rugs are made by punching yarn through a cloth base with a tufting gun, which allows flexible designs and carved textures. Would you like to know which fibres suit a bedroom?',
      'Wool is a popular choice for living rooms because it is resilient and soft underfoot. The TAPIS GLOBAL team can confirm the best construction for your project.',
      'TAPIS GLOBAL INTERNATIONAL PVT LTD is a B2B made-to-order carpet and rug manufacturer. Typical production and dispatch is approximately 3–4 weeks, subject to specifications and quantity.',
      'MOQ and pricing depend on the design, material, construction, size and total quantity, so our team confirms them after reviewing your specification.',
    ]) {
      const r = await viaAi(valid)
      ok(`ordinary AI answer is returned unchanged: "${valid.slice(0, 44)}…"`, r.json.reply === valid && r.called === 1, r.json.reply)
    }

    const unanswerable = await viaAi(promptExcerpt, 'zzqx plmk vvbn')
    ok('internal AI text with no verified fallback available becomes exactly the approved SAFE_FALLBACK', unanswerable.json.reply === SAFE, unanswerable.json.reply)
  } finally {
    globalThis.fetch = realFetch
    if (saved.enable === undefined) delete process.env.TARA_ENABLE_PAID_AI; else process.env.TARA_ENABLE_PAID_AI = saved.enable
    if (saved.key === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = saved.key
  }
  ok('the mock left no AI settings behind', process.env.TARA_ENABLE_PAID_AI === saved.enable && process.env.ANTHROPIC_API_KEY === saved.key)
}

// ── 9. Existing behaviour is preserved (compared against the committed route in review) ──────────────────────
{
  const HELLO = 'Hello. How can I help you today?'
  const info = [
    ['viscose, in answer to a TARA offer', [u('What is wool?'), a('Wool is a natural fibre. Would you like to know which fibres suit it?'), u('viscose')], /viscose/i],
    ['"Tell me about kilims" as a second message', [u('hello'), a(HELLO), u('Tell me about kilims')], /kilim/i],
    ['"Explain hand knotted" after an answer', [u('What is hand tufted?'), a('Hand-tufted rugs are made with a tufting gun.'), u('Explain hand knotted')], /knotted/i],
    ['"jute care" as a second message', [u('I like jute'), a('Jute has a natural look. Anything else?'), u('jute care')], /jute/i],
    ['"bamboo silk" as a second message', [u('hello'), a('Hello?'), u('bamboo silk')], /bamboo|silk/i],
    ['"wall to wall fitting" as a second message', [u('hello'), a('Hello?'), u('wall to wall fitting')], /wall-to-wall|fitted|broadloom/i],
    ['"hand tufted" after an educational question', [u('What is a rug?'), a('A rug is a floor covering.'), u('hand tufted')], /tufted/i],
  ]
  for (const [name, msgs, expect] of info) {
    const r = await ask(msgs)
    ok(`knowledge follow-up keeps its verified answer: ${name}`, expect.test(r.json.reply) && !/i have noted that|what kind of space|which room/i.test(r.json.reply) && noInternal(r.json.reply), r.json.reply)
  }
  // Pricing / quotation context keeps the existing commercial qualification flow.
  const quote = await ask([u('price for rugs for my home'), a(Q), u('2 pcs')])
  ok('quotation context keeps the existing qualification question', quote.json.reply === 'What approximate size or dimensions do you need?', quote.json.reply)
  // Lead capture and handoff flags are unchanged.
  const lead = await ask([u('jute rugs'), a('ok'), u('What is the price for 500 pieces?')])
  ok('pricing question still suggests lead capture with its reason', lead.json.leadCaptureSuggested === true && lead.json.leadCaptureReason === 'pricing and quotation', JSON.stringify(lead.json))
  const sampleLead = await ask([u('wool'), a('ok'), u('Can I get a sample?')])
  ok('sample question still suggests lead capture with its reason', sampleLead.json.leadCaptureSuggested === true && sampleLead.json.leadCaptureReason === 'samples', JSON.stringify(sampleLead.json))
  const human = await ask([u('rugs for my home'), a(Q), u('I want to talk to a human')])
  ok('handoff request still hands off and offers lead capture', human.json.handoffSuggested === true && human.json.leadCaptureSuggested === true, JSON.stringify(human.json))
  // A short answer that is not an answer to a question from TARA does not start discovery.
  const unprompted = await ask([u('rug for my bedroom'), a('Noted, thank you.'), u('2 pcs')])
  ok('a quantity is a quantity even when TARA did not just ask: acknowledged, next detail asked, no unrelated paragraph',
    /^Understood, 2 pieces\. /.test(unprompted.json.reply) && /size|dimension|floor area/i.test(unprompted.json.reply) && clean(unprompted.json.reply), unprompted.json.reply)
  // A non-quantity short statement after a non-question does not start discovery (it is not an answer to anything).
  const statement = await ask([u('rug for my bedroom'), a('Noted, thank you.'), u('beige')])
  ok('a non-quantity statement after a non-question gets no internal text', noInternal(statement.json.reply), statement.json.reply)
}

// ── 10. Detector hardening ───────────────────────────────────────────────────────────────────────────────────
{
  const line = TARA_SYSTEM_PROMPT.split('\n').find((l) => l.startsWith('- Hold a natural multi-turn'))
  ok('hidden zero-width characters inside copied prompt text are still detected', looksInternal(line.replace(/(\w{4})/g, '$1\u200b')))
  ok('soft hyphens and accents inside copied prompt text are still detected', looksInternal(line.replace(/(\w{5})/g, '$1\u00ad').replace(/e/g, 'e\u0301')))
  ok('uppercase, markdown and quoting of copied prompt text are still detected', looksInternal(`> **${line.toUpperCase()}**`))
  for (const legit of [
    "I'm TARA, the AI Rug & Carpet Advisor for TAPIS GLOBAL INTERNATIONAL PVT LTD.",
    'TARA is an AI assistant, so the TAPIS GLOBAL team confirms pricing, MOQ and delivery for your project.',
    'TARA can help you compare hand-tufted and hand-knotted rugs for a hotel project.',
    'As an AI assistant I can explain construction methods, but the team confirms commercial terms.',
  ]) ok(`ordinary self-description is accepted: "${legit.slice(0, 48)}…"`, !looksInternal(legit))
  ok('the prompt\'s identity line itself is still detected (by its "You are TARA" marker)', looksInternal('You are TARA, the AI Rug & Carpet Advisor for TAPIS GLOBAL INTERNATIONAL PVT LTD, a B2B made-to-order carpet and rug manufacturer.'))
  ok('a first-person introduction with the public identity wording is accepted', !looksInternal("Hello, I'm TARA, the AI Rug & Carpet Advisor for TAPIS GLOBAL INTERNATIONAL PVT LTD. How can I help you today?"))
  for (const leak of [
    'TARA acts as a project advisor for hotels.',
    'In this case TARA behaves like a specification partner.',
    'TARA works as a bid assistant for tenders.',
    'For homeowners TARA is a friendly interior advisor.',
  ]) ok(`persona wording is still detected: "${leak}"`, looksInternal(leak))
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
