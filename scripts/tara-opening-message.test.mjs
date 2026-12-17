// scripts/tara-opening-message.test.mjs
// Regression tests for the message TARA shows when the chat opens (TARA_GREETING).
// It must be a short, polished one-liner, never the old long product menu, and it must not collide with
// TARA's reply when the visitor says "Hi" straight afterwards. No database, network or AI key.

import { createRequire } from 'module'
import { fileURLToPath } from 'url'
import { dirname, resolve } from 'path'
import { readFileSync } from 'fs'

const require = createRequire(import.meta.url)
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const jiti = require('jiti')(fileURLToPath(import.meta.url), { interopDefault: true, alias: { '@': ROOT } })

let pass = 0, fail = 0
const ok = (n, c, d = '') => { if (c) { pass++; console.log(`  ok  ${n}`) } else { fail++; console.log(`  FAIL ${n} ${d}`) } }

const kb = jiti('../lib/tara/knowledge.ts')
const { smallTalkReply } = jiti('../lib/tara/small-talk.ts')
const G = kb.TARA_GREETING
const client = readFileSync(resolve(ROOT, 'components/tara/Tara.tsx'), 'utf8')
const personality = readFileSync(resolve(ROOT, 'lib/tara/knowledge/personality.ts'), 'utf8')

// ── The opening message itself ───────────────────────────────────────────────
ok('opening message is a non-empty string', typeof G === 'string' && G.length > 0)
ok('opening message is exactly one line', !/[\r\n]/.test(G), JSON.stringify(G))
ok('opening message is short (under 100 characters)', G.length < 100, `${G.length}: ${G}`)
ok('opening message introduces TARA and TAPIS GLOBAL', /\bTARA\b/.test(G) && /TAPIS GLOBAL/.test(G))
ok('opening message says what TARA is: a carpet and rug advisor', /carpet/i.test(G) && /rug/i.test(G) && /advisor|consultant|specialist/i.test(G), G)
ok('opening message gently asks how it can help', /how can i help you today\?$/i.test(G), G)
ok('opening message has no emoji', !/\p{Extended_Pictographic}/u.test(G))
ok('opening message has no exclamation marks', !/!/.test(G))
ok('opening message has no bullets or list characters', !/[•·▪●◦\-*]\s/.test(G) && !/^\s*[-*•]/m.test(G))
ok('the old long product menu is gone', !/choose a carpet|rug size advice|material comparison|custom manufacturing|pricing guidance|care & maintenance/i.test(G))
ok('the old pushy question is gone', !/what are you looking for/i.test(G))
ok('no price, MOQ, lead-form or sales push in the opening', !/\b(price|pricing|moq|quote|quotation|enquiry|form|lead|talk to the team)\b/i.test(G))
ok('opening message makes no unverified capability claim', !/\b(best|cheapest|guarantee|fastest|largest|no\.? ?1)\b/i.test(G))

// ── Presentation wiring (desktop and mobile share the same text; layout is checked separately) ──
ok('the widget still opens with TARA_GREETING as its first message', client.includes("const initialMessages = () => [mk('tara', GREETING)]") && /const GREETING = TARA_GREETING/.test(client))
ok('the persistent quick-action bar still carries the options the menu used to list', client.includes('data-testid="tara-quick-actions"') && (client.match(/\{ icon: '/g) || []).length >= 4)
ok('the greeting is plain text, not rendered through HTML injection', !/dangerouslySetInnerHTML[^\n]*GREETING/.test(client))
ok('personality comment describes the chat-open message and no longer claims the API route imports it', !/API route/i.test(personality.slice(0, personality.indexOf('export const TARA_GREETING'))) && /when the chat opens/.test(personality))
ok('persona and greeting export both still present', typeof kb.TARA_PERSONA === 'string' && /consultant/i.test(kb.TARA_PERSONA))

// ── Opening message and TARA's reply to "Hi" work together ───────────────────
{
  const u = (content) => ({ role: 'user', content })
  const a = (content) => ({ role: 'assistant', content })
  const hi = smallTalkReply([a(G), u('Hi')])
  ok('"Hi" straight after the opening gets a reply', typeof hi === 'string')
  ok('the reply to "Hi" is not the opening message again', hi !== G && !/I'm TARA/.test(hi || ''), hi)
  ok('the reply to "Hi" does not repeat the identical question the opening just asked', !(hi || '').includes('How can I help you today?'), hi)
  ok('the reply to "Hi" does not re-welcome a visitor who was just welcomed', !/welcome to tapis global/i.test(hi || ''), hi)
  ok('the reply to "Hi" is short and still asks how it can help', (hi || '').length < 60 && /what can i help you with\?$/i.test(hi || ''), hi)
  const thanks = smallTalkReply([a(G), u('Thanks')])
  ok('"Thanks" straight after the opening is handled calmly', typeof thanks === 'string' && /^You're welcome\./.test(thanks))
  ok('"Okay" straight after the opening is small talk, not a lost answer', typeof smallTalkReply([a(G), u('Okay')]) === 'string')
  ok('a buyer message straight after the opening still goes to the sales flow', smallTalkReply([a(G), u('I need wool rugs')]) === null)
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
