import { readFileSync } from 'fs'
import { resolve } from 'path'

const root = process.cwd()
const client = readFileSync(resolve(root, 'components/tara/Tara.tsx'), 'utf8')
const route = readFileSync(resolve(root, 'app/api/tara/route.ts'), 'utf8')
const leadScoring = readFileSync(resolve(root, 'lib/lead-scoring.ts'), 'utf8')
const analytics = readFileSync(resolve(root, 'lib/analytics.ts'), 'utf8')
let pass = 0, fail = 0
const ok = (name, condition) => { if (condition) { pass++; console.log(`  ok  ${name}`) } else { fail++; console.log(`  FAIL ${name}`) } }

ok('client does not force handoff from needsHandoff', !client.includes("if (needsHandoff(q))"))
ok('client opens the human lead form when API suggests handoff', /handoffSuggested\) openLead\('human'\)/.test(client))
ok('lead form has explicit Back to chat', client.includes('Back to chat'))
ok('successful lead flow has Continue chatting', client.includes('Continue chatting'))
ok('catalogue and human lead modes are distinct', client.includes("type LeadMode = 'catalogue' | 'human' | null"))
ok('company info does not open a lead form', /function showCompanyInfo\(\)[\s\S]*?setLeadMode\(null\)/.test(client))
ok('company info is idempotent', client.includes('companyInfoShown.current'))
ok('only latest discovery cards stay active', client.includes("x.cards ? { ...x, cards: null } : x"))
ok('restart invalidates in-flight requests', /function restart\(\)[\s\S]*?requestId\.current \+= 1/.test(client))
ok('send is locked while busy', client.includes('if (!q || busy) return'))
ok('stale async replies are ignored', client.includes('currentRequest !== requestId.current'))
ok('API handoff message explicitly allows continued chat', HANDOFF_OK(route))
ok('TARA explains sales follow-up by email or WhatsApp', route.includes('follow up by email or WhatsApp') && route.includes('contact details you provide'))
ok('API fallback does not force lead capture', /SAFE_FALLBACK = '[^']*ask your question again/.test(route))
ok('initial experience is chat-first', client.includes("const initialMessages = () => [mk('tara', GREETING)]"))
ok('smart quick actions are present and persistent', client.includes('tara-quick-actions') && client.includes('Rug Size Guide') && client.includes('Track My Order'))
ok('TARA offers direct quote and sample quick actions', client.includes('Request a Quote') && client.includes('Request a Sample'))
ok('quick actions scroll instead of wrapping on mobile', /tara-quick-actions[\s\S]{0,150}overflowX: 'auto'/.test(client))
ok('composer is sticky and prominent', client.includes('tara-sticky-composer') && client.includes('Chat with TARA…'))

function HANDOFF_OK(source) {
  const match = source.match(/const HANDOFF_MSG = '([^']+)'/)
  return Boolean(match && /keep helping|continue chatting/i.test(match[1]))
}

ok('TARA lead form offers optional project qualification fields', ['Company / business name', 'Product / carpet or rug type', 'Approx. size / dimensions', 'Estimated quantity', 'Destination country (if different)', 'Required timeline', 'Sample requirement (if any)'].every((field) => client.includes(field)))
ok('TARA includes project details in enquiry submission', ['company: f.company', 'product: f.product', 'dimensions: f.dimensions', 'quantity: f.quantity', 'destination: f.destination', 'timeline: f.timeline', 'sampleRequirement: f.sampleRequirement'].every((field) => client.includes(field)))
ok('TARA extracts buyer-provided product, dimensions, quantity and destination', ['extractProjectDetails', 'productMatch', 'dimensionMatch', 'quantityMatch', 'destinations'].every((signal) => client.includes(signal)))
ok('TARA pre-fills project fields in the human handoff form', ['ctx.capturedProject?.product', 'ctx.capturedProject?.dimensions', 'ctx.capturedProject?.quantity', 'ctx.capturedProject?.destination'].every((field) => client.includes(field)))
ok('captured details are retained from buyer messages before opening the lead form', client.includes('extractProjectDetails(historyBase)') && client.includes('extractProjectDetails(msgs)'))
ok('handoff preserves details captured from the latest message', client.includes('capturedProject.product || c.capturedProject?.product'))
ok('TARA recognises buyer types from conversation text', client.includes('buyerTypes') && client.includes('capturedProject.buyerType'))
ok('latest buyer message can correct an earlier detected buyer segment', client.includes('latestBuyerText') && client.includes('pattern.test(latestBuyerText)'))
ok('buyer type is editable in the lead form and sent to sales', client.includes('Buyer / business type') && client.includes('buyerType: f.buyerType'))
ok('TARA tracks a conversation start once per chat session', client.includes('conversationStarted.current') && client.includes('EVENTS.taraConversationStarted'))
ok('buyer type detection is sent as non-PII analytics metadata', client.includes('EVENTS.taraBuyerTypeDetected') && analytics.includes('tara_buyer_type_detected'))
ok('product and destination interests are tracked as categorical analytics events', client.includes('EVENTS.taraProductInterest') && client.includes('EVENTS.taraDestinationDetected') && analytics.includes('tara_product_interest') && analytics.includes('tara_destination_detected'))
ok('product capture recognises shaggy, flatweave and wall-to-wall terms', ['shaggy rugs?', 'flatweave rugs?', 'wall[ -]to[ -]wall carpets?'].every((term) => client.includes(term)))

ok('quotation, sample and design intent are retained in TARA context', ['quotationRequested', 'sampleRequested', 'designAvailable'].every((signal) => client.includes(signal)))
ok('quotation, sample and design intent are sent to sales with the enquiry', ['quotationRequested: ctx.quotationRequested', 'sampleRequested: (ctx.sampleRequested', 'designAvailable: ctx.designAvailable', 'Quotation requested:', 'Sample requested:', 'Design available:'].every((signal) => client.includes(signal)))
ok('server-side lead scoring recognises the auto-detected architect and OEM buyer labels', leadScoring.includes('architect / interior designer') && leadScoring.includes('oem / private label buyer'))
ok('server-side lead scoring trusts explicit intent flags from validated enquiry fields', leadScoring.includes("fields.sampleRequested === 'yes'") && leadScoring.includes("fields.quotationRequested === 'yes'"))
ok('server-side scoring does not treat a No intent flag as true', leadScoring.includes("fields.designAvailable === 'yes' || fields.designAvailable === 'true'") && leadScoring.includes("/sample requested:\\s*yes\\b/i.test(summary)"))
ok('server-side lead scoring uses dimensions, quantity, timeline and destination', ['dimensions: fields.dimensions', 'quantity: fields.quantity', 'requiredTimeline: fields.timeline', 'destination: fields.destination || fields.country'].every((field) => leadScoring.includes(field)))

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
