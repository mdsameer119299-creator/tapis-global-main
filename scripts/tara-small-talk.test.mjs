// scripts/tara-small-talk.test.mjs
// Regression tests for TARA greeting and small-talk handling (tone, context, time of day).
//  - pure behaviour of lib/tara/small-talk.ts
//  - route-level behaviour of POST /api/tara (no database, no AI key, no network)
// Also guards what must NOT change: lead capture, consent, analytics, database, CraftTrack, paid AI.

import { createRequire } from 'module'
import { fileURLToPath } from 'url'
import { dirname, resolve } from 'path'
import { readFileSync } from 'fs'

const require = createRequire(import.meta.url)
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const jiti = require('jiti')(fileURLToPath(import.meta.url), { interopDefault: true, alias: { '@': ROOT } })

let pass = 0, fail = 0
const ok = (n, c, d = '') => { if (c) { pass++; console.log(`  ok  ${n}`) } else { fail++; console.log(`  FAIL ${n} ${d}`) } }

const { smallTalkReply, istDayPart, visitorInIndia } = jiti('../lib/tara/small-talk.ts')
const { TARA_GREETING } = jiti('../lib/tara/knowledge.ts')

const u = (content) => ({ role: 'user', content })
const a = (content) => ({ role: 'assistant', content })
// What the website sends on a fresh chat: TARA's opening message, then the visitor's first message.
const fresh = (text) => [a(TARA_GREETING), u(text)]
// A conversation that did not start with the chat-open message (e.g. the API called directly).
const bare = (text) => [u(text)]
const reply = (turns, options) => smallTalkReply(turns, options)

const PUSHY = /\b(which (carpet|rug)|what are you looking for|choose a carpet|talk to the team|enquiry|quotation|moq|pricing guidance|send (me )?your|lead|form)\b/i
const OVER_ENTHUSIASTIC = /\b(awesome|perfect|amazing|fantastic|wonderful|excellent|delighted|thrilled|super|glad|great|lovely|hey)\b/i
const ASKS_TO_REPEAT = /(please (repeat|re-?enter|tell me again)|tell me (your|what)|what are you looking|which (carpet|rug)|what size|how many)/i
const ctxTurns = [a(TARA_GREETING), u('I need 500 jute rugs, size 5x8 ft, for the USA'), a('Which country will the order be delivered to?'), u('USA'), a('I have the key details to start your enquiry. Would you like me to pass this request to the TAPIS GLOBAL team?')]

// ── 1. Greetings and variations ──────────────────────────────────────────────
for (const g of ['Hi', 'Hello', 'Hey', 'Good morning', 'Good afternoon', 'Good evening', 'How are you?']) {
  const r = reply(fresh(g))
  ok(`greeting "${g}" is recognised`, typeof r === 'string' && r.length > 0)
  ok(`greeting "${g}" gently asks how TARA can help`, /how can i help you today|what can i help you with/i.test(r || ''), r)
  ok(`greeting "${g}" is one short line without a menu, product push or form`, (r || '').length < 130 && !/\n/.test(r || '') && !PUSHY.test(r || ''), r)
}

// ── 2. Mixed case, punctuation, stretched letters, emoji, addressing TARA ───
for (const g of ['HELLO', 'hElLo!!!', '  hi.  ', 'heyyy', 'hiii', 'Hello,', 'hi 👋', 'Hello TARA', 'hi tara!', 'Good Morning!', 'GOOD EVENING.', 'hello there', 'Hey there!', 'namaste', 'how are you', 'HOW ARE YOU???', 'how r u', "how's it going?", 'hello, how are you?', 'Hi, good morning!']) {
  ok(`variant "${g}" is recognised`, typeof reply(fresh(g)) === 'string')
}
ok('how are you gets a brief personal answer, then the offer to help', /^I'm well, thank you for asking\. What can I help you with\?$/.test(reply(fresh('How are you?')) || ''), reply(fresh('How are you?')))
ok('greeting + how are you answers both in order', /^Hello\. I'm well, thank you for asking\. What can I help you with\?$/.test(reply(fresh('Hello, how are you?')) || ''), reply(fresh('Hello, how are you?')))

// ── 3. Tone: polished, professional, not over-enthusiastic ──────────────────
{
  const inputs = ['Hi', 'Hello', 'Good morning', 'How are you?', 'Hello, how are you?', 'Nice to meet you', 'Thank you', 'Thanks', 'Okay', 'Sure', 'Goodbye', 'Bye', 'Have a good day']
  const all = []
  for (const msg of inputs) {
    all.push(reply(fresh(msg)), reply([a('Hello. How can I help you today?'), u(msg)]))
    if (!/^(okay|sure)$/i.test(msg)) all.push(reply([...ctxTurns, u(msg)])) // after a handoff question, Okay/Sure are answers, not small talk
  }
  const replies = all.filter(Boolean)
  ok('all tone samples produced a reply', replies.length === all.length, `${replies.length}/${all.length}`)
  ok('no emoji in any reply', replies.every((r) => !/\p{Extended_Pictographic}/u.test(r)), replies.find((r) => /\p{Extended_Pictographic}/u.test(r)))
  ok('no exclamation marks in any reply', replies.every((r) => !/!/.test(r)), replies.find((r) => /!/.test(r)))
  ok('no exaggerated enthusiasm or slang in any reply', replies.every((r) => !OVER_ENTHUSIASTIC.test(r)), replies.find((r) => OVER_ENTHUSIASTIC.test(r)))
  ok('every reply is one or two short sentences', replies.every((r) => r.length <= 140 && (r.match(/[.?]/g) || []).length <= 3), replies.find((r) => r.length > 140))
  ok('wording is consistent: the same kind of message gets the same reply, with no random synonyms', reply(fresh('Hi')) === reply(fresh('Hello')) && reply(fresh('Hi')) === reply(fresh('hey!')) && reply(fresh('Thanks')) === reply(fresh('Thank you')))
  ok('replies are deterministic', reply(fresh('Hi')) === reply(fresh('Hi')) && reply([...ctxTurns, u('Thank you')]) === reply([...ctxTurns, u('Thank you')]))
}

// ── 4. Time of day: mirror the visitor, use IST only when it is reliable ────
ok('visitor "Good morning" is mirrored', /^Good morning\. What can I help you with\?$/.test(reply(fresh('Good morning')) || ''), reply(fresh('Good morning')))
ok('without a chat-open message, a mirrored greeting also welcomes the visitor', /^Good morning, and welcome to TAPIS GLOBAL\. How can I help you today\?$/.test(reply(bare('Good morning')) || ''), reply(bare('Good morning')))
ok('visitor "good afternoon!" is mirrored', /^Good afternoon/.test(reply(fresh('good afternoon!')) || ''))
ok('visitor "GOOD EVENING" is mirrored', /^Good evening/.test(reply(fresh('GOOD EVENING')) || ''))
ok('the visitor\'s own greeting wins over the IST clock', /^Good evening/.test(reply(fresh('Good evening'), { dayPart: 'morning' }) || ''))
ok('a plain greeting with no reliable time is neutral', /^Hello\. /.test(reply(fresh('Hi')) || '') && /^Hello\. /.test(reply(fresh('Hi'), { dayPart: null }) || '') && /^Hello, and welcome to TAPIS GLOBAL\./.test(reply(bare('Hi')) || ''))
ok('a plain greeting uses the IST day part when one is supplied', /^Good morning\. /.test(reply(fresh('Hi'), { dayPart: 'morning' }) || '') && /^Good afternoon\. /.test(reply(fresh('Hello'), { dayPart: 'afternoon' }) || '') && /^Good evening\. /.test(reply(fresh('Hey'), { dayPart: 'evening' }) || '') && /^Good morning, and welcome/.test(reply(bare('Hi'), { dayPart: 'morning' }) || ''))
ok('IST 09:00 is morning', istDayPart(new Date('2026-12-17T03:30:00Z')) === 'morning')
ok('IST 05:00 is the start of morning', istDayPart(new Date('2026-12-16T23:30:00Z')) === 'morning')
ok('IST 11:59 is still morning', istDayPart(new Date('2026-12-17T06:29:00Z')) === 'morning')
ok('IST 12:00 is afternoon', istDayPart(new Date('2026-12-17T06:30:00Z')) === 'afternoon')
ok('IST 16:59 is still afternoon', istDayPart(new Date('2026-12-17T11:29:00Z')) === 'afternoon')
ok('IST 17:00 is evening', istDayPart(new Date('2026-12-17T11:30:00Z')) === 'evening')
ok('IST 20:59 is still evening', istDayPart(new Date('2026-12-17T15:29:00Z')) === 'evening')
ok('IST 21:00 is neutral (no time-based greeting late at night)', istDayPart(new Date('2026-12-17T15:30:00Z')) === null)
ok('IST 03:00 is neutral', istDayPart(new Date('2026-12-16T21:30:00Z')) === null)
ok('IST is not shifted by the server time zone (UTC date rollover)', istDayPart(new Date('2026-12-17T20:00:00Z')) === null && istDayPart(new Date('2026-12-17T01:00:00Z')) === 'morning')
ok('visitor in India: country header IN', visitorInIndia('IN', null) === true && visitorInIndia('in', null) === true)
ok('visitor in India: Asia/Kolkata or Asia/Calcutta time zone', visitorInIndia(null, 'Asia/Kolkata') === true && visitorInIndia(null, 'Asia/Calcutta') === true)
ok('visitor elsewhere or unknown is not treated as IST', visitorInIndia('US', 'America/New_York') === false && visitorInIndia(null, null) === false && visitorInIndia('AE', 'Asia/Dubai') === false && visitorInIndia('', '') === false)

// ── 5. Small talk ────────────────────────────────────────────────────────────
for (const [msg, want] of [
  ['Thank you', /^You're welcome\./], ['Thanks!', /^You're welcome\./], ['thank you so much', /^You're welcome\./], ['THX', /^You're welcome\./],
  ['Nice to meet you', /^Nice to meet you too\./], ['Pleased to meet you', /^Nice to meet you too\./],
  ['Goodbye', /thank you for visiting|goodbye|take care/i], ['bye!', /thank you for visiting|goodbye|take care/i], ['See you', /thank you for visiting|goodbye|take care/i], ['Have a good day', /thank you for visiting|good day|take care/i],
]) {
  const r = reply([a('Hello, and welcome to TAPIS GLOBAL. How can I help you today?'), u(msg)])
  ok(`small talk "${msg}" gets a natural reply`, typeof r === 'string' && want.test(r), r)
  ok(`small talk "${msg}" does not push a sale`, !PUSHY.test(r || ''), r)
}
for (const msg of ['Okay', 'ok', 'Sure', 'Alright', 'Got it', 'Cool', 'Great']) {
  const r = reply([a("You're welcome. If you have any other questions about our carpets and rugs, I'm happy to help."), u(msg)])
  ok(`acknowledgement "${msg}" gets a short natural reply`, typeof r === 'string' && r.length < 90 && !PUSHY.test(r), r)
}

// ── 6. "Okay / Sure / Yes" are ANSWERS when TARA just asked a real question ─
ok('"Sure" after a handoff offer is not swallowed as small talk', reply([u('I need 500 jute rugs for USA'), a('I have the key details to start your enquiry. Would you like me to pass this request to the TAPIS GLOBAL team?'), u('Sure')]) === null)
ok('"Okay" after a project question is not swallowed', reply([u('wool rugs'), a('What approximate size or dimensions do you need?'), u('Okay')]) === null)
ok('"Yes" is never small talk', reply(fresh('Yes')) === null)
ok('"No" is never small talk', reply(fresh('No')) === null)
ok('"Okay" after the generic opener is small talk', typeof reply(fresh('Okay')) === 'string')

// ── 7. Genuine buyer messages are NOT small talk (they go to the sales flow) ─
for (const msg of [
  'I need wool rugs', 'Hi, I need 500 jute rugs for USA', 'Hello, what is the MOQ?', 'hey can you send samples', 'Good morning, I want a price for hand tufted carpets',
  'thanks, what is the price?', 'ok what about delivery time', 'Do you make kilims?', 'we are a hotel in Dubai', 'Hi I am an importer', 'hello i am looking for carpets',
  'How are you priced?', 'how much for 10 rugs', 'Tell me about hand knotted rugs', 'What products do you make?', 'MOQ?', 'samples',
]) {
  ok(`buyer message "${msg}" is passed to the existing sales flow`, reply(fresh(msg)) === null)
}

// ── 8. Conversation context ──────────────────────────────────────────────────
{
  for (const msg of ['Hello', 'Hi again', 'Thank you', 'How are you?', 'Okay thanks', 'Nice to meet you', 'Goodbye']) {
    const r = reply([...ctxTurns, u(msg)])
    ok(`with requirements already given, "${msg}" never restarts with "What are you looking for?"`, typeof r === 'string' && !/what are you looking for|how can i help you today|choose a carpet/i.test(r), r)
    ok(`with requirements already given, "${msg}" never asks the visitor to repeat anything`, typeof r === 'string' && !ASKS_TO_REPEAT.test(r), r)
    ok(`with requirements already given, "${msg}" refers back to the requirement`, typeof r === 'string' && /(your (requirement|enquiry|project)|continue|where we left off)/i.test(r), r)
  }
  const none = reply(fresh('Thank you'))
  ok('without prior requirements, thanks does not invent a project', typeof none === 'string' && !/your (requirement|enquiry|project|order)/i.test(none), none)
  ok('a greeting alone, mid-conversation, does not restart discovery', !/how can i help you today/i.test(reply([u('I need wool rugs for a hotel'), a('Is this for guest rooms, corridors, a lobby or an event space?'), u('hello?')]) || ''))
}

// ── 9. Never the same reply twice in a row (a natural follow-up, not synonym churn) ─
{
  const chain = (messages) => {
    const turns = [a(TARA_GREETING)]; const out = []
    for (const m of messages) { turns.push(u(m)); const r = reply(turns); out.push(r); turns.push(a(r)) }
    return out
  }
  for (const [label, msgs] of [['greeting', ['Hi', 'Hello', 'Hey', 'Hi']], ['thanks', ['thanks', 'thank you', 'thanks', 'thank you']], ['how are you', ['how are you', 'how are you doing', 'how are you']], ['okay', ['okay', 'ok', 'sure']], ['nice to meet you', ['nice to meet you', 'nice to meet you']], ['goodbye', ['bye', 'goodbye', 'bye']]]) {
    const out = chain(msgs)
    ok(`repeated ${label}: never an identical reply twice in a row`, out.every((r, i) => typeof r === 'string' && (i === 0 || r !== out[i - 1])), JSON.stringify(out))
  }
  const g = chain(['Hi', 'Hello'])
  ok('the first greeting after the opening is brief and does not re-welcome', g[0] === 'Hello. What can I help you with?', g[0])
  ok('a second greeting is a natural "again" reply, short and professional', /^Hello again\. (How can I help you today|What can I help you with)\?$/.test(g[1] || ''), g[1])
  const t = chain(['thanks', 'thank you'])
  ok('a second thanks gets a brief acknowledgement', t[1] === "You're welcome." || /^Not at all/.test(t[1] || ''), t[1])
  const chainCtx = (messages) => { const turns = [...ctxTurns]; const out = []; for (const m of messages) { turns.push(u(m)); const r = reply(turns); out.push(r); turns.push(a(r)) } return out }
  const c = chainCtx(['Hello', 'Hello', 'Hello'])
  ok('with context, repeated greetings still never repeat and still refer to the requirement', c.every((r, i) => typeof r === 'string' && (i === 0 || r !== c[i - 1]) && /requirement|continue|ready/i.test(r)), JSON.stringify(c))
}

// ── 10. Route-level behaviour (real POST handler, no AI key) ─────────────────
delete process.env.ANTHROPIC_API_KEY
delete process.env.TARA_ENABLE_PAID_AI
let ipCounter = 0
const post = async (messages, headers = {}) => {
  const { POST } = jiti('../app/api/tara/route.ts')
  const req = new Request('http://localhost/api/tara', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.77.${Math.floor(++ipCounter / 250)}.${ipCounter % 250}`, ...headers }, body: JSON.stringify({ messages }) })
  const res = await POST(req)
  return { status: res.status, json: await res.json() }
}
const RealDate = Date
const atUtc = (iso) => { const fixed = new RealDate(iso).getTime(); globalThis.Date = class extends RealDate { constructor(...args) { if (args.length) super(...args); else super(fixed) } static now() { return fixed } } }
const restoreDate = () => { globalThis.Date = RealDate }
{
  let r = await post(fresh('good evening!'))
  ok('route: greeting answered with 200, mirrored and short', r.status === 200 && /^Good evening/.test(r.json.reply) && r.json.reply.length < 130, JSON.stringify(r.json))
  ok('route: greeting does not trigger handoff or lead capture', r.json.handoffSuggested === false && !r.json.leadCaptureSuggested && !r.json.degraded)
  r = await post([a(TARA_GREETING), u('Hello'), a('Hello, and welcome to TAPIS GLOBAL. How can I help you today?'), u('thank you')])
  ok('route: thanks answered as small talk', r.status === 200 && /^You're welcome/.test(r.json.reply) && !r.json.leadCaptureSuggested)
  r = await post(fresh('Hi, I need 500 jute rugs for USA'))
  ok('route: greeting + requirement goes to the sales flow, not small talk', r.status === 200 && !/^hello, and welcome/i.test(r.json.reply) && /size|dimension|piece|jute|quantity|country|deliver/i.test(r.json.reply), JSON.stringify(r.json))
  r = await post([u('I need wool rugs for a hotel'), a('Is this for guest rooms, corridors, a lobby or an event space?'), u('hello?')])
  ok('route: mid-conversation "hello?" does not restart with "What are you looking for?"', r.status === 200 && !/what are you looking for/i.test(r.json.reply), r.json.reply)
  // Regression: a greeting during a live enquiry acknowledges briefly, then continues from the details the buyer already gave.
  const SIZE_Q = 'Thank you. What approximate size or dimensions do you need for each rug?'
  r = await post([u('Hi, I need 500 jute rugs for USA'), a(SIZE_Q), u('Hi')])
  ok('route: mid-conversation "Hi" acknowledges briefly and continues with the next missing detail', r.status === 200 && /^Hello\. /.test(r.json.reply) && /size or dimensions/i.test(r.json.reply) && r.json.reply.length < 140, JSON.stringify(r.json))
  ok('route: mid-conversation "Hi" does not ask again for quantity, destination or application', !/what kind of space|how many|quantity|which country|destination|looking for|would you like to continue/i.test(r.json.reply), r.json.reply)
  ok('route: mid-conversation "Hi" is still answered without AI, handoff or lead capture', r.json.degraded !== true && r.json.handoffSuggested === false && !r.json.leadCaptureSuggested, JSON.stringify(r.json))
  r = await post([u('I need 500 jute rugs for USA'), a(SIZE_Q), u('about 8 ft by 10 ft'), a('Certainly. What kind of space are you sourcing the carpet or rug for — a home, hotel, office or another project?'), u('Good morning')])
  ok('route: after size is given, a greeting moves on to the application and never re-asks size', r.status === 200 && /^Good morning\. /.test(r.json.reply) && /what kind of space/i.test(r.json.reply) && !/size or dimensions|how many|quantity/i.test(r.json.reply), r.json.reply)
  r = await post([u('I need wool rugs for a hotel'), a('Is this for guest rooms, corridors, a lobby or an event space?'), u('hello?')])
  ok('route: "hello?" continues with the pending hotel-area question instead of a generic prompt', r.status === 200 && /^Hello\. /.test(r.json.reply) && /part of the hotel/i.test(r.json.reply), r.json.reply)
  r = await post([u('Hi, I need 500 jute rugs for USA')])
  ok('route: greeting + requirement is answered by the sales flow with the next missing detail', r.status === 200 && !/^hello, and welcome/i.test(r.json.reply) && /size or dimensions/i.test(r.json.reply) && !/what kind of space/i.test(r.json.reply), r.json.reply)
  r = await post([u('I need 500 jute rugs for USA'), a(SIZE_Q), u('thanks')])
  ok('route: thanks mid-conversation is unchanged (no forced question)', r.status === 200 && /^You're welcome\./.test(r.json.reply), r.json.reply)
  r = await post(fresh('What is the price?'))
  ok('route: pricing still suggests lead capture exactly as before', r.json.leadCaptureSuggested === true && /pricing/i.test(r.json.leadCaptureReason || ''), JSON.stringify(r.json))
  r = await post(fresh('can I talk to the team?'))
  ok('route: handoff request still triggers handoff', r.json.handoffSuggested === true && r.json.leadCaptureSuggested === true)
  r = await post(fresh('Hello'))
  ok('route: small talk never reports a degraded or provider response', r.json.degraded !== true)

  // time of day through the real route
  try {
    atUtc('2026-12-17T06:45:00Z') // 12:15 IST
    r = await post(fresh('Hello'), { 'x-vercel-ip-country': 'IN' })
    ok('route: visitor in India at 12:15 IST gets a good-afternoon greeting', /^Good afternoon\. /.test(r.json.reply), r.json.reply)
    r = await post(fresh('Hello'), { 'x-vercel-ip-timezone': 'Asia/Kolkata' })
    ok('route: Asia/Kolkata time zone header is treated as IST', /^Good afternoon\. /.test(r.json.reply), r.json.reply)
    r = await post(fresh('Hello'), { 'x-vercel-ip-country': 'US', 'x-vercel-ip-timezone': 'America/New_York' })
    ok('route: visitor outside India gets a neutral greeting even at 12:15 IST', /^Hello\. /.test(r.json.reply), r.json.reply)
    r = await post(fresh('Hello'))
    ok('route: no location information gives a neutral greeting', /^Hello\. /.test(r.json.reply), r.json.reply)
    r = await post(fresh('Good morning'), { 'x-vercel-ip-country': 'IN' })
    ok('route: the visitor\'s own "Good morning" is mirrored even at 12:15 IST', /^Good morning/.test(r.json.reply), r.json.reply)
    atUtc('2026-12-17T17:30:00Z') // 23:00 IST
    r = await post(fresh('Hello'), { 'x-vercel-ip-country': 'IN' })
    ok('route: visitor in India at 23:00 IST gets a neutral greeting', /^Hello\. /.test(r.json.reply), r.json.reply)
  } finally { restoreDate() }
}

// ── 11. Scope guard: nothing outside TARA greeting behaviour changed ─────────
{
  const route = readFileSync(resolve(ROOT, 'app/api/tara/route.ts'), 'utf8')
  const mod = readFileSync(resolve(ROOT, 'lib/tara/small-talk.ts'), 'utf8')
  ok('small-talk module is pure: no database, network, env, cookies or analytics', !/prisma|fetch\(|process\.env|cookies|document\.|window\.|analytics|nodemailer|resend/i.test(mod))
  ok('small-talk module has no randomness or system clock of its own', !/Math\.random|Date\.now|new Date\(\)/.test(mod))
  ok('route calls the small-talk module before the AI/handoff flow', route.includes("from '@/lib/tara/small-talk'") && route.indexOf('smallTalkReply(') > -1 && route.indexOf('smallTalkReply(') < route.indexOf('needsHandoff(lastUser)'))
  ok('route reads only the two location headers for the greeting', /x-vercel-ip-country/.test(route) && /x-vercel-ip-timezone/.test(route))
  ok('paid AI gating untouched: route has no ANTHROPIC_API_KEY or TARA_ENABLE_PAID_AI handling', !/ANTHROPIC_API_KEY|TARA_ENABLE_PAID_AI/.test(route))
  const provider = readFileSync(resolve(ROOT, 'lib/tara/provider.ts'), 'utf8')
  ok('paid AI still requires explicit opt-in AND key', /TARA_ENABLE_PAID_AI === 'true' && Boolean\(process\.env\.ANTHROPIC_API_KEY\)/.test(provider))
  ok('route still imports nothing from prisma or CraftTrack', !/prisma|crafttrack/i.test(route))
  const personality = readFileSync(resolve(ROOT, 'lib/tara/knowledge/personality.ts'), 'utf8')
  ok('the chat-open message is still exported as TARA_GREETING (covered by tara-opening-message.test.mjs)', personality.includes('export const TARA_GREETING ='))
}

// ── nextStep: a greeting during a live enquiry continues from the buyer's own context ──
{
  const NEXT = 'What approximate size or dimensions do you need for each rug?'
  const live = [u('I need 500 jute rugs for USA'), a('Thank you. ' + NEXT)]
  ok('nextStep: a greeting with a known requirement continues with the supplied next step', reply([...live, u('Hi')], { nextStep: NEXT }) === `Hello. ${NEXT}`, reply([...live, u('Hi')], { nextStep: NEXT }))
  ok('nextStep: the visitor\'s own time greeting is mirrored before the next step', reply([...live, u('Good evening')], { nextStep: NEXT }) === `Good evening. ${NEXT}`)
  ok('nextStep: "how are you" is answered and then the next step follows', reply([...live, u('Hi, how are you?')], { nextStep: NEXT }) === `Hello. I'm well, thank you for asking. ${NEXT}`, reply([...live, u('Hi, how are you?')], { nextStep: NEXT }))
  ok('nextStep: without it, a returning greeting keeps the existing context wording', reply([...live, u('Hi')]) === 'Hello. Would you like to continue with your requirement?')
  ok('nextStep: ignored when there is no earlier requirement (plain greeting unchanged)', reply(fresh('Hi'), { nextStep: NEXT }) === reply(fresh('Hi')) && reply(bare('Hi'), { nextStep: NEXT }) === reply(bare('Hi')))
  ok('nextStep: thanks and goodbye are not turned into questions', reply([...live, u('thanks')], { nextStep: NEXT }) === reply([...live, u('thanks')]) && reply([...live, u('bye')], { nextStep: NEXT }) === reply([...live, u('bye')]))
  ok('nextStep: a greeting that carries a requirement still returns null (sales flow)', reply([u('Hi, I need 500 jute rugs for USA')], { nextStep: NEXT }) === null)
  ok('nextStep: never an exact repeat of the previous assistant message', reply([u('I need rugs'), a('Hello. ' + NEXT), u('Hi')], { nextStep: NEXT }) !== 'Hello. ' + NEXT)
  ok('nextStep: no emoji, no exclamation marks, one short reply', !/[!\p{Extended_Pictographic}]/u.test(reply([...live, u('Hi')], { nextStep: NEXT })) && reply([...live, u('Hi')], { nextStep: NEXT }).length < 100)
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
