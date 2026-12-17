// scripts/tara-small-talk.test.mjs
// Regression tests for TARA greeting and small-talk handling.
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

const { smallTalkReply } = jiti('../lib/tara/small-talk.ts')
const { TARA_GREETING } = jiti('../lib/tara/knowledge.ts')

const u = (content) => ({ role: 'user', content })
const a = (content) => ({ role: 'assistant', content })
// What the website sends on a fresh chat: TARA's opening message, then the visitor's first message.
const fresh = (text) => [a(TARA_GREETING), u(text)]
const reply = (turns) => smallTalkReply(turns)

const PUSHY = /\b(which (carpet|rug)|what are you looking for|choose a carpet|talk to the team|enquiry|quotation|moq|pricing guidance|send (me )?your|lead|form)\b/i

// ── 1. Greetings and variations ──────────────────────────────────────────────
for (const g of ['Hi', 'Hello', 'Hey', 'Good morning', 'Good afternoon', 'Good evening', 'How are you?']) {
  const r = reply(fresh(g))
  ok(`greeting "${g}" is recognised`, typeof r === 'string' && r.length > 0)
  ok(`greeting "${g}" gently asks how TARA can help`, /how can i (help|assist)|how may i (help|assist)|what can i help|what brings you/i.test(r || ''))
  ok(`greeting "${g}" is concise and does not push products or forms`, (r || '').length > 0 && (r || '').length < 220 && !PUSHY.test(r || '') && !/\n/.test(r || ''))
}

// ── 2. Mixed case, punctuation, stretched letters, emoji, addressing TARA ───
for (const g of ['HELLO', 'hElLo!!!', '  hi.  ', 'heyyy', 'hiii', 'Hello,', 'hi 👋', 'Hello TARA', 'hi tara!', 'Good Morning!', 'GOOD EVENING.', 'hello there', 'Hey there!', 'namaste', 'how are you', 'HOW ARE YOU???', 'how r u', "how's it going?", 'hello, how are you?', 'Hi, good morning!']) {
  ok(`variant "${g}" is recognised`, typeof reply(fresh(g)) === 'string')
}
ok('time-of-day greeting is mirrored', /good morning/i.test(reply(fresh('Good morning')) || ''))
ok('good afternoon is mirrored', /good afternoon/i.test(reply(fresh('good afternoon!')) || ''))
ok('good evening is mirrored', /good evening/i.test(reply(fresh('GOOD EVENING')) || ''))
ok('how are you gets a natural personal answer first', /(doing (very )?(well|great|good)|i'?m (well|good|great|doing))/i.test(reply(fresh('How are you?')) || ''))
ok('greeting + how are you answers both', /(hello|hi|hey)/i.test(reply(fresh('Hello, how are you?')) || '') && /(doing (very )?(well|great|good)|i'?m (well|good|great))/i.test(reply(fresh('Hello, how are you?')) || ''))

// ── 3. Small talk ────────────────────────────────────────────────────────────
for (const [msg, want] of [
  ['Thank you', /welcome|pleasure|glad/i], ['Thanks!', /welcome|pleasure|glad/i], ['thank you so much', /welcome|pleasure|glad/i], ['THX', /welcome|pleasure|glad/i],
  ['Nice to meet you', /nice to meet you|pleasure|lovely to meet/i], ['Pleased to meet you', /nice to meet you|pleasure|lovely to meet/i],
  ['Goodbye', /bye|take care|good day|speak soon|welcome back/i], ['bye!', /bye|take care|good day|speak soon|welcome back/i], ['See you', /bye|take care|good day|speak soon|welcome back/i], ['Have a good day', /thank|you too|good day|take care/i],
]) {
  const r = reply([a('Hello! How can I help you today?'), u(msg)])
  ok(`small talk "${msg}" gets a natural reply`, typeof r === 'string' && want.test(r), r)
  ok(`small talk "${msg}" does not push a sale`, !PUSHY.test(r || ''), r)
}
for (const msg of ['Okay', 'ok', 'Sure', 'Alright', 'Got it', 'Cool', 'Great']) {
  const r = reply([a('You are welcome! Is there anything else I can help with?'), u(msg)])
  ok(`acknowledgement "${msg}" gets a short natural reply`, typeof r === 'string' && r.length < 200 && !PUSHY.test(r), r)
}

// ── 4. "Okay / Sure / Yes" are ANSWERS when TARA just asked a real question ─
ok('"Sure" after a handoff offer is not swallowed as small talk', reply([u('I need 500 jute rugs for USA'), a('I have the key details to start your enquiry. Would you like me to pass this request to the TAPIS GLOBAL team?'), u('Sure')]) === null)
ok('"Okay" after a project question is not swallowed', reply([u('wool rugs'), a('What approximate size or dimensions do you need?'), u('Okay')]) === null)
ok('"Yes" is never small talk', reply(fresh('Yes')) === null)
ok('"No" is never small talk', reply(fresh('No')) === null)
ok('"Okay" after the generic opener is small talk', typeof reply(fresh('Okay')) === 'string')

// ── 5. Genuine buyer messages are NOT small talk (they go to the sales flow) ─
for (const msg of [
  'I need wool rugs', 'Hi, I need 500 jute rugs for USA', 'Hello, what is the MOQ?', 'hey can you send samples', 'Good morning, I want a price for hand tufted carpets',
  'thanks, what is the price?', 'ok what about delivery time', 'Do you make kilims?', 'we are a hotel in Dubai', 'Hi I am an importer', 'hello i am looking for carpets',
  'How are you priced?', 'how much for 10 rugs', 'Tell me about hand knotted rugs', 'What products do you make?', 'MOQ?', 'samples',
]) {
  ok(`buyer message "${msg}" is passed to the existing sales flow`, reply(fresh(msg)) === null)
}

// ── 6. Conversation context ──────────────────────────────────────────────────
{
  const ctx = [a(TARA_GREETING), u('I need 500 jute rugs, size 5x8 ft, for the USA'), a('Which country will the order be delivered to?'), u('USA'), a('I have the key details to start your enquiry. Would you like me to pass this request to the TAPIS GLOBAL team?')]
  for (const msg of ['Hello', 'Hi again', 'Thank you', 'How are you?', 'Okay thanks']) {
    const r = reply([...ctx, u(msg)])
    ok(`with requirements already given, "${msg}" never restarts with "What are you looking for?"`, typeof r === 'string' && !/what are you looking for|how can i help (you )?today|choose a carpet/i.test(r), r)
    ok(`with requirements already given, "${msg}" refers back to the project`, typeof r === 'string' && /(your (requirement|enquiry|project|order|rugs?)|where we left off|what we were|carry on|continue)/i.test(r), r)
  }
  const none = reply(fresh('Thank you'))
  ok('without prior requirements, thanks does not invent a project', typeof none === 'string' && !/your (requirement|enquiry|project|order)/i.test(none), none)
}

// ── 7. No repetition in consecutive messages ─────────────────────────────────
{
  const first = reply(fresh('Hi'))
  const second = reply([a(TARA_GREETING), u('Hi'), a(first), u('Hello')])
  ok('second greeting is not word-for-word the same as the first', typeof second === 'string' && second !== first, `${first} // ${second}`)
  const third = reply([a(TARA_GREETING), u('Hi'), a(first), u('Hello'), a(second), u('Hey')])
  ok('third greeting differs from the previous two', typeof third === 'string' && third !== second && third !== first, `${first} // ${second} // ${third}`)
  const t1 = reply([a('Hello!'), u('thanks')]); const t2 = reply([a('Hello!'), u('thanks'), a(t1), u('thank you')])
  ok('repeated thanks are not answered identically', typeof t2 === 'string' && t1 !== t2)
  const h1 = reply(fresh('how are you')); const h2 = reply([a(TARA_GREETING), u('how are you'), a(h1), u('how are you doing')])
  ok('repeated "how are you" is not answered identically', typeof h2 === 'string' && h1 !== h2)
  ok('a greeting never repeats the long opening menu', !/choose a carpet|rug size advice|material comparison/i.test(first || ''))
  ok('the question to ask how to help is not repeated in two consecutive replies', !(/how can i (help|assist)/i.test(first || '') && /how can i (help|assist)/i.test(second || '') && first === second))
}

// ── 8. Route-level behaviour (real POST handler, no AI key) ──────────────────
delete process.env.ANTHROPIC_API_KEY
delete process.env.TARA_ENABLE_PAID_AI
let ipCounter = 0
const post = async (messages) => {
  const { POST } = jiti('../app/api/tara/route.ts')
  const req = new Request('http://localhost/api/tara', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.77.${Math.floor(++ipCounter / 250)}.${ipCounter % 250}` }, body: JSON.stringify({ messages }) })
  const res = await POST(req)
  return { status: res.status, json: await res.json() }
}
{
  let r = await post(fresh('good evening!'))
  ok('route: greeting answered with 200 and a short natural reply', r.status === 200 && /good evening/i.test(r.json.reply) && r.json.reply.length < 220, JSON.stringify(r.json))
  ok('route: greeting does not trigger handoff or lead capture', r.json.handoffSuggested === false && !r.json.leadCaptureSuggested && !r.json.degraded)
  r = await post([a(TARA_GREETING), u('Hello'), a('Hello! How can I help you today?'), u('thank you')])
  ok('route: thanks answered as small talk', r.status === 200 && /welcome|pleasure|glad/i.test(r.json.reply) && !r.json.leadCaptureSuggested)
  r = await post(fresh('Hi, I need 500 jute rugs for USA'))
  ok('route: greeting + requirement goes to the sales flow, not small talk', r.status === 200 && !/^(hello|hi|hey)[!, ]*(there)?[!. ]*how can i/i.test(r.json.reply) && /size|dimension|piece|jute|quantity|country|deliver/i.test(r.json.reply), JSON.stringify(r.json))
  r = await post([u('I need wool rugs for a hotel'), a('Is this for guest rooms, corridors, a lobby or an event space?'), u('hello?')])
  ok('route: mid-conversation "hello?" does not restart with "What are you looking for?"', r.status === 200 && !/what are you looking for/i.test(r.json.reply), r.json.reply)
  r = await post(fresh('What is the price?'))
  ok('route: pricing still suggests lead capture exactly as before', r.json.leadCaptureSuggested === true && /pricing/i.test(r.json.leadCaptureReason || ''), JSON.stringify(r.json))
  r = await post(fresh('can I talk to the team?'))
  ok('route: handoff request still triggers handoff', r.json.handoffSuggested === true && r.json.leadCaptureSuggested === true)
  r = await post(fresh('Hello'))
  ok('route: small talk never calls the paid provider (no degraded flag, no AI turn consumed)', r.json.degraded !== true)
}

// ── 9. Scope guard: nothing outside TARA greeting behaviour changed ──────────
{
  const route = readFileSync(resolve(ROOT, 'app/api/tara/route.ts'), 'utf8')
  const mod = readFileSync(resolve(ROOT, 'lib/tara/small-talk.ts'), 'utf8')
  ok('small-talk module is pure: no database, network, env, cookies or analytics', !/prisma|fetch\(|process\.env|cookies|document\.|window\.|analytics|nodemailer|resend/i.test(mod))
  ok('route calls the small-talk module before the AI/handoff flow', route.includes("from '@/lib/tara/small-talk'") && route.indexOf('smallTalkReply(') > -1 && route.indexOf('smallTalkReply(') < route.indexOf('needsHandoff(lastUser)'))
  ok('paid AI gating untouched: route has no ANTHROPIC_API_KEY or TARA_ENABLE_PAID_AI handling', !/ANTHROPIC_API_KEY|TARA_ENABLE_PAID_AI/.test(route))
  const provider = readFileSync(resolve(ROOT, 'lib/tara/provider.ts'), 'utf8')
  ok('paid AI still requires explicit opt-in AND key', /TARA_ENABLE_PAID_AI === 'true' && Boolean\(process\.env\.ANTHROPIC_API_KEY\)/.test(provider))
  ok('route still imports nothing from prisma or CraftTrack', !/prisma|crafttrack/i.test(route))
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
