'use client'

import Image from 'next/image'
import { useEffect, useRef, useState } from 'react'
import { EVENTS, trackEvent } from '@/lib/analytics'
import { captureAttribution } from '@/lib/attribution'
import { readConsent } from '@/lib/consent'
import { scoreLead } from '@/lib/lead-scoring'
import { submitEnquiry } from '@/lib/submit-enquiry'
import { TARA_MATERIALS, TARA_CONSTRUCTIONS, COMPANY_FACTS, TARA_GREETING } from '@/lib/tara/knowledge'
import { CRAFTTRACK_OPEN_EVENT } from '@/lib/crafttrack/events'

const NAVY = '#0e1b2e', NAVY_SOFT = '#14263d', GOLD = '#c9a24b', INK_ON_NAVY = '#e9eef5'
type CardKind = 'materials' | 'constructions' | null
type LeadMode = 'catalogue' | 'human' | null
interface Msg { id: number; role: 'tara' | 'user'; text: string; cards?: CardKind }
let uid = 0
const mk = (role: Msg['role'], text: string, cards: CardKind = null): Msg => ({ id: ++uid, role, text, cards })
// Single source of truth (lib/tara/knowledge/personality.ts) — also used by
// the API route's greeting-detection reply, so there is exactly one greeting.
const GREETING = TARA_GREETING
const initialMessages = () => [mk('tara', GREETING)]

let taraActivitySessionId: string | null = null

function getTaraActivitySessionId(): string {
  if (taraActivitySessionId) return taraActivitySessionId
  try {
    const saved = sessionStorage.getItem('tgi_tara_activity_sid')
    if (saved && /^[a-f0-9]{32}$/.test(saved)) taraActivitySessionId = saved
  } catch { /* session storage may be unavailable */ }
  if (!taraActivitySessionId) {
    taraActivitySessionId = crypto.randomUUID().replace(/-/g, '')
    try { sessionStorage.setItem('tgi_tara_activity_sid', taraActivitySessionId) } catch { /* best effort */ }
  }
  return taraActivitySessionId
}

function trackTaraActivity(type: string, metadata: Record<string, string> = {}): Promise<void> {
  if (typeof window === 'undefined' || readConsent() !== 'granted') return Promise.resolve()
  return fetch('/api/tara/track', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type, pagePath: window.location.pathname, metadata, analyticsConsent: 'granted', sessionId: getTaraActivitySessionId() }), keepalive: true }).then(() => undefined).catch(() => undefined)
}

type QuickAction = { icon: string; label: string } & (
  | { kind: 'message'; message: string }
  | { kind: 'catalogue' }
  | { kind: 'human' }
  | { kind: 'crafttrack' }
)
// Replaces the old pre-chat suggestion chips + separate footer buttons with
// one persistent, always-visible set — also doubles as "suggested next
// steps" after any reply, not just before the first message.
const QUICK_ACTIONS: QuickAction[] = [
  { icon: '📐', label: 'Rug Size Guide', kind: 'message', message: 'What size rug should I choose for my space?' },
  { icon: '🧶', label: 'Compare Materials', kind: 'message', message: 'Which material is best for me?' },
  { icon: '🎨', label: 'Design Ideas', kind: 'message', message: 'Show me some design ideas for my project.' },
  { icon: '🏨', label: 'Hospitality Solutions', kind: 'message', message: 'I need carpets for a hotel or hospitality project.' },
  { icon: '🏠', label: 'Residential Rugs', kind: 'message', message: 'I need a rug for my home.' },
  { icon: '📝', label: 'Request a Quote', kind: 'message', message: 'I would like a quotation for my carpet or rug requirement.' },
  { icon: '🧪', label: 'Request a Sample', kind: 'message', message: 'I would like to request a sample. Please guide me.' },
  { icon: '📦', label: 'Request Catalogue', kind: 'catalogue' },
  { icon: '💬', label: 'Talk to an Expert', kind: 'human' },
  { icon: '🚚', label: 'Track My Order', kind: 'crafttrack' },
]

type CapturedProjectDetails = { product: string; dimensions: string; quantity: string; destination: string; buyerType: string }

function extractProjectDetails(messages: Msg[]): CapturedProjectDetails {
  const userMessages = messages.filter((message) => message.role === 'user').map((message) => message.text)
  const buyerText = userMessages.join(' | ')
  const latestBuyerText = userMessages[userMessages.length - 1] || ''
  const text = buyerText.toLowerCase()
  const productMatch = buyerText.match(/\b(hand[ -]?tufted (?:rugs?|carpets?)|hand[ -]?knotted (?:rugs?|carpets?)|wall[ -]to[ -]wall carpets?|flatweave rugs?|jute(?: and| &)? sisal rugs?|jute (?:rugs?|carpets?)|sisal rugs?|leather (?:rugs?|carpets?)|shaggy (?:rugs?|carpets?)|area rugs?|wool rugs?|cotton rugs?|viscose rugs?|dhurries?|dhurries|dhurry|durries?|durry|kilims?|coir mats?|rugs?|carpets?)\b/i)
  const dimensionMatch = buyerText.match(/\b\d+(?:\.\d+)?\s*(?:ft|feet|foot|in|inch|inches|cm|mm|m|metres?|meters?|')\s*(?:x|×|by)\s*\d+(?:\.\d+)?\s*(?:ft|feet|foot|in|inch|inches|cm|mm|m|metres?|meters?|')?\b|\b\d+(?:\.\d+)?\s*(?:x|×|by)\s*\d+(?:\.\d+)?\s*(?:ft|feet|foot|in|inch|inches|cm|mm|m|metres?|meters?)\b|\b\d+(?:\.\d+)?\s*(?:ft|feet|foot|in|inch|inches|cm|mm|m|metres?|meters?)\b/i)
  const quantityMatch = buyerText.match(/\b(?:around|about|approx(?:imately)?|roughly)?\s*\d[\d,]*(?:\.\d+)?\s*(?:pcs?|pieces?|units?|sets?|rolls?|rugs?|carpets?|mats?|dhurries|kilims)\b/i) || buyerText.match(/\b(?:quantity|qty)\s*[:=-]?\s*\d[\d,]*/i)
  const destinations: Array<[RegExp, string]> = [
    [/\b(dubai|abu dhabi|uae|united arab emirates)\b/i, 'United Arab Emirates'],
    [/\b(usa|united states)\b/i, 'United States'], [/\b(uk|united kingdom|britain)\b/i, 'United Kingdom'],
    [/\b(india)\b/i, 'India'], [/\b(canada)\b/i, 'Canada'], [/\b(australia)\b/i, 'Australia'],
    [/\b(germany)\b/i, 'Germany'], [/\b(france)\b/i, 'France'], [/\b(netherlands|holland)\b/i, 'Netherlands'],
    [/\b(italy)\b/i, 'Italy'], [/\b(spain)\b/i, 'Spain'], [/\b(saudi arabia)\b/i, 'Saudi Arabia'],
    [/\b(qatar)\b/i, 'Qatar'], [/\b(kuwait)\b/i, 'Kuwait'], [/\b(singapore)\b/i, 'Singapore'],
    [/\b(japan)\b/i, 'Japan'], [/\b(new zealand)\b/i, 'New Zealand'], [/\b(south africa)\b/i, 'South Africa'],
  ]
  const buyerTypes: Array<[RegExp, string]> = [
    [/\b(importer|importing company|import house)\b/i, 'Importer'],
    [/\b(wholesaler|wholesale buyer)\b/i, 'Wholesaler'],
    [/\b(distributor|distribution company)\b/i, 'Distributor'],
    [/\b(carpet dealer|rug dealer|dealer)\b/i, 'Carpet dealer'],
    [/\b(retailer|retail store|shop owner)\b/i, 'Furniture retailer'],
    [/\b(architect|interior designer|interior design firm)\b/i, 'Architect / interior designer'],
    [/\b(hotel|resort|hospitality|hotel procurement)\b/i, 'Hotel / resort'],
    [/\b(builder|developer|real estate)\b/i, 'Builder / developer'],
    [/\b(oem|private label|own brand)\b/i, 'OEM / private label buyer'],
    [/\b(institution|institutional|government procurement)\b/i, 'Institutional buyer'],
    [/\b(sourcing company|buying house|sourcing agent)\b/i, 'Sourcing company'],
  ]
  const buyerType = buyerTypes.find(([pattern]) => pattern.test(latestBuyerText))?.[1] || buyerTypes.find(([pattern]) => pattern.test(text))?.[1] || ''
  return { product: productMatch?.[0] || '', dimensions: dimensionMatch?.[0] || '', quantity: quantityMatch?.[0]?.trim() || '', destination: destinations.find(([pattern]) => pattern.test(text))?.[1] || '', buyerType }
}

export default function Tara() {
  const [open, setOpen] = useState(false), [msgs, setMsgs] = useState<Msg[]>([]), [input, setInput] = useState('')
  const [busy, setBusy] = useState(false), [aiOn, setAiOn] = useState<boolean | null>(null), [leadMode, setLeadMode] = useState<LeadMode>(null)
  const [leadOffer, setLeadOffer] = useState<{ reason: string; question: string } | null>(null)
  const [ctx, setCtx] = useState<{ categories: string[]; materials: string[]; constructions: string[]; handoffReason?: string; quotationRequested?: boolean; sampleRequested?: boolean; designAvailable?: boolean; capturedProject?: CapturedProjectDetails }>({ categories: [], materials: [], constructions: [] })
  const scrollRef = useRef<HTMLDivElement>(null), initialized = useRef(false), requestId = useRef(0), companyInfoShown = useRef(false), conversationStarted = useRef(false)

  useEffect(() => { if (open && !initialized.current) { initialized.current = true; setMsgs(initialMessages()) } }, [open])
  useEffect(() => { scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' }) }, [msgs, leadMode])
  // Lets CSS reposition/hide WhatsApp & CraftTrack's floating buttons while
  // TARA is open on mobile, where TARA's panel fills the full viewport width
  // and would otherwise sit under their higher z-index buttons (see globals.css).
  useEffect(() => { document.body.dataset.taraOpen = open ? 'true' : 'false'; return () => { document.body.dataset.taraOpen = 'false' } }, [open])
  function openWidget() { setOpen(true); trackEvent(EVENTS.taraOpen, { source: typeof window !== 'undefined' ? window.location.pathname : undefined }); trackTaraActivity('widget_open') }
  function closeWidget() { setOpen(false); trackEvent(EVENTS.taraClose); trackTaraActivity('widget_close') }
  function restart() { conversationStarted.current = false; requestId.current += 1; setBusy(false); setAiOn(null); setInput(''); setLeadMode(null); setLeadOffer(null); setCtx({ categories: [], materials: [], constructions: [], quotationRequested: false, sampleRequested: false, designAvailable: false }); companyInfoShown.current = false; initialized.current = true; setMsgs(initialMessages()) }
  function pushTara(text: string, cards: CardKind = null) { setMsgs((m) => { const last = m[m.length - 1]; return last && last.role === 'tara' && last.text === text ? m : [...m, mk('tara', text, cards)] }) }
  function addChoice(userText: string, taraText: string, cards: CardKind = null) { setMsgs((m) => [...m.map((x) => x.cards ? { ...x, cards: null } : x), mk('user', userText), mk('tara', taraText, cards)]) }
  function chooseMaterial(id: string, name: string) { setCtx((c) => ({ ...c, materials: Array.from(new Set([...c.materials, id])) })); trackEvent(EVENTS.taraMaterialSelected, { material: id }); const mat = TARA_MATERIALS.find((x) => x.id === id); addChoice(name, `${name} — ${mat?.notes ?? ''} Typical use: ${mat?.applications ?? ''} Would you like to compare constructions, or tell me about your project?`, 'constructions') }
  function chooseConstruction(id: string, name: string) { setCtx((c) => ({ ...c, constructions: Array.from(new Set([...c.constructions, id])) })); const con = TARA_CONSTRUCTIONS.find((x) => x.id === id); addChoice(name, `${name} — ${con?.notes ?? ''} Tell me about the space, sizes, quantity, design direction or timeline and I can continue helping you.`) }
  function openLead(mode: Exclude<LeadMode, null>, intent?: string) { if (leadMode === mode) return; setLeadOffer(null); setLeadMode(mode); const reason = mode === 'catalogue' ? 'catalogue' : (intent || 'human'); trackTaraActivity('lead_form_opened', { reason }); const capturedProject = extractProjectDetails(msgs); setCtx((c) => ({ ...c, capturedProject: { product: capturedProject.product || c.capturedProject?.product || '', dimensions: capturedProject.dimensions || c.capturedProject?.dimensions || '', quantity: capturedProject.quantity || c.capturedProject?.quantity || '', destination: capturedProject.destination || c.capturedProject?.destination || '', buyerType: capturedProject.buyerType || c.capturedProject?.buyerType || '' }, handoffReason: reason })); trackEvent(EVENTS.taraHandoffRequested, { source: reason }); trackEvent(EVENTS.taraLeadCaptureStart) }
  function showCompanyInfo() { setLeadMode(null); if (companyInfoShown.current) return; companyInfoShown.current = true; pushTara(`${COMPANY_FACTS.identity} ${COMPANY_FACTS.locations} I can also answer general questions about our carpet and rug categories, materials and manufacturing knowledge.`) }
  function runQuickAction(qa: QuickAction) {
    trackEvent(EVENTS.taraQuickAction, { action: qa.label })
    if (qa.kind === 'catalogue') return openLead('catalogue')
    if (qa.kind === 'human') return openLead('human')
    if (qa.kind === 'crafttrack') { window.dispatchEvent(new CustomEvent(CRAFTTRACK_OPEN_EVENT)); return }
    send(qa.message)
  }

  async function send(text: string) {
    const q = text.trim(); if (!q || busy) return
    setInput(''); setLeadMode(null); setLeadOffer(null); setBusy(true); void trackTaraActivity('message_sent')
    const userMsg = mk('user', q), historyBase = [...msgs, userMsg]
    const normalized = q.toLowerCase()
    const quotationSignal = /\b(quote|quotation|quotations)\b/.test(normalized)
    const sampleSignal = /\b(samples?)\b/.test(normalized)
    const designSignal = /\b(my design|our design|own design|design file|artwork ready|design is ready|have the design)\b/.test(normalized)
    const capturedProject = extractProjectDetails(historyBase)
    if (!conversationStarted.current) { conversationStarted.current = true; trackEvent(EVENTS.taraConversationStarted, { source: typeof window !== 'undefined' ? window.location.pathname : undefined }); await trackTaraActivity('conversation_started') }
    if (capturedProject.buyerType && capturedProject.buyerType !== ctx.capturedProject?.buyerType) { trackEvent(EVENTS.taraBuyerTypeDetected, { buyer_type: capturedProject.buyerType }); trackTaraActivity('buyer_type_detected', { buyer_type: capturedProject.buyerType }) }
    if (capturedProject.product && capturedProject.product !== ctx.capturedProject?.product) { trackEvent(EVENTS.taraProductInterest, { category: capturedProject.product }); trackTaraActivity('product_interest', { category: capturedProject.product }) }
    if (capturedProject.destination && capturedProject.destination !== ctx.capturedProject?.destination) { trackEvent(EVENTS.taraDestinationDetected, { destination: capturedProject.destination }); trackTaraActivity('destination_detected', { destination: capturedProject.destination }) }
    setCtx((current) => ({ ...current, capturedProject: { product: capturedProject.product || current.capturedProject?.product || '', dimensions: capturedProject.dimensions || current.capturedProject?.dimensions || '', quantity: capturedProject.quantity || current.capturedProject?.quantity || '', destination: capturedProject.destination || current.capturedProject?.destination || '', buyerType: capturedProject.buyerType || current.capturedProject?.buyerType || '' }, quotationRequested: current.quotationRequested || quotationSignal, sampleRequested: current.sampleRequested || sampleSignal, designAvailable: current.designAvailable || designSignal }))
    setMsgs((m) => [...m.map((x) => x.cards ? { ...x, cards: null } : x), userMsg]); trackEvent(EVENTS.taraMessageSent)
    const currentRequest = ++requestId.current
    try {
      const history = historyBase.filter((m) => m.text).slice(-10).map((m) => ({ role: m.role === 'tara' ? 'assistant' : 'user', content: m.text }))
      const res = await fetch('/api/tara', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messages: history }) })
      const data = (await res.json()) as { available?: boolean; reply?: string | null; handoffSuggested?: boolean; leadCaptureSuggested?: boolean; leadCaptureReason?: string }
      if (currentRequest !== requestId.current) return
      setAiOn(Boolean(data.available)); if (data.available && data.reply) { pushTara(data.reply); if (data.handoffSuggested && !data.leadCaptureSuggested) openLead('human'); else if (data.leadCaptureSuggested || data.handoffSuggested) { setLeadOffer({ reason: data.leadCaptureReason || 'project enquiry', question: q }); trackTaraActivity('lead_offer_shown', { reason: data.leadCaptureReason || 'project enquiry' }) } } else pushTara('I can still help you explore materials and constructions, or you can keep asking questions.', 'materials')
    } catch { if (currentRequest === requestId.current) pushTara('I had trouble responding just now. Please try your question again, or explore materials below.', 'materials') }
    finally { if (currentRequest === requestId.current) setBusy(false) }
  }

  if (!open) return <button onClick={openWidget} aria-label="Open TARA, the TAPIS AI Rug and Carpet Advisor" style={{ position: 'fixed', left: 20, bottom: 'calc(20px + env(safe-area-inset-bottom, 0px))', zIndex: 700, background: NAVY, color: GOLD, border: `1px solid ${GOLD}`, borderRadius: 999, padding: '9px 16px 9px 9px', fontSize: 15, fontWeight: 600, boxShadow: '0 8px 30px rgba(0,0,0,0.35)', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 9 }}><Image src="/images/tara-avatar.webp" alt="" width={34} height={34} style={{ borderRadius: '50%' }} />Ask TARA</button>
  return <div role="dialog" aria-label="TARA — AI Rug and Carpet Advisor" data-clarity-mask="true" style={{ position: 'fixed', left: 0, bottom: 0, zIndex: 800, width: 'min(440px, 100vw)', height: 'min(660px, 100dvh)', display: 'flex', flexDirection: 'column', background: NAVY, color: INK_ON_NAVY, boxShadow: '0 18px 60px rgba(0,0,0,0.55)', borderRadius: 18, border: `1px solid ${NAVY_SOFT}`, marginLeft: 12, marginRight: 12, marginTop: 12, marginBottom: 'calc(12px + env(safe-area-inset-bottom, 0px))', maxWidth: 'calc(100vw - 24px)', maxHeight: 'calc(100dvh - 24px - env(safe-area-inset-bottom, 0px))', overflow: 'hidden' }}>
    <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '14px 16px', borderBottom: `1px solid ${NAVY_SOFT}`, background: '#101f34' }}><Image src="/images/tara-avatar.webp" alt="TARA AI Rug and Carpet Advisor" width={52} height={52} priority style={{ borderRadius: '50%', border: `2px solid ${GOLD}` }} /><div style={{ flex: 1, minWidth: 0 }}><div style={{ fontWeight: 800, fontSize: 18 }}>TARA</div><div style={{ fontSize: 12.5, color: GOLD }}>AI Rug &amp; Carpet Advisor</div><div style={{ fontSize: 10.5, opacity: 0.68, marginTop: 2 }}>for TAPIS GLOBAL INTERNATIONAL PVT LTD</div></div><button onClick={restart} aria-label="Restart conversation" style={hdrBtn}>↺</button><button onClick={() => setOpen(false)} aria-label="Minimize" style={hdrBtn}>—</button><button onClick={closeWidget} aria-label="Close" style={hdrBtn}>✕</button></div>
    <div ref={scrollRef} style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 16, display: 'flex', flexDirection: 'column', gap: 11 }}>
      {msgs.map((m) => <div key={m.id} style={{ display: 'flex', alignItems: 'flex-end', gap: 8, justifyContent: m.role === 'user' ? 'flex-end' : 'flex-start' }}>{m.role === 'tara' && <Image src="/images/tara-avatar.webp" alt="" width={28} height={28} style={{ borderRadius: '50%', flexShrink: 0 }} />}<div style={{ maxWidth: '84%' }}><div style={{ background: m.role === 'user' ? GOLD : NAVY_SOFT, color: m.role === 'user' ? NAVY : INK_ON_NAVY, padding: '10px 13px', borderRadius: m.role === 'user' ? '14px 14px 4px 14px' : '14px 14px 14px 4px', fontSize: 14.5, lineHeight: 1.55, whiteSpace: 'pre-line' }}>{m.text}</div>{m.cards === 'materials' && <Chips>{TARA_MATERIALS.map((x) => <Chip key={x.id} label={x.name} onClick={() => chooseMaterial(x.id, x.name)} />)}</Chips>}{m.cards === 'constructions' && <Chips>{TARA_CONSTRUCTIONS.map((x) => <Chip key={x.id} label={x.name} onClick={() => chooseConstruction(x.id, x.name)} />)}</Chips>}</div></div>)}
      {busy && <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, opacity: 0.6, paddingLeft: 36 }}><span className="tara-typing-dots" aria-hidden="true"><span /><span /><span /></span>TARA is typing…</div>}{leadOffer && !leadMode && <div style={{ background: '#1b3049', border: `1px solid ${GOLD}`, borderRadius: 12, padding: 12, marginLeft: 36 }}><div style={{ fontSize: 13, lineHeight: 1.5, marginBottom: 9 }}>Would you like our sales team to check this for your exact requirements? Share a few details and we can follow up with a project-specific answer about {leadOffer.reason}.</div><button type="button" onClick={() => openLead('human', leadOffer.reason)} style={{ background: GOLD, color: NAVY, border: 0, borderRadius: 8, padding: '9px 12px', fontWeight: 700, cursor: 'pointer', fontSize: 12.5 }}>Get a project-specific answer</button></div>}{leadMode && <LeadForm mode={leadMode} ctx={ctx} messages={msgs} onClose={() => setLeadMode(null)} onDone={() => setLeadMode(null)} />}
    </div>
    <div data-testid="tara-sticky-composer" style={{ flexShrink: 0, borderTop: `1px solid ${NAVY_SOFT}`, padding: 11, background: '#0b1728' }}>
      <form onSubmit={(e) => { e.preventDefault(); send(input) }} style={{ display: 'flex', gap: 8, marginBottom: 9 }}><input autoFocus value={input} onChange={(e) => setInput(e.target.value)} placeholder="Chat with TARA…" aria-label="Message TARA" maxLength={2000} style={{ flex: 1, minWidth: 0, background: NAVY_SOFT, color: INK_ON_NAVY, border: `1px solid ${GOLD}`, borderRadius: 12, padding: '11px 12px', fontSize: 14 }} /><button type="submit" disabled={busy} aria-label="Send message" style={{ flexShrink: 0, background: GOLD, color: NAVY, border: 'none', borderRadius: 12, padding: '0 17px', fontWeight: 800, cursor: 'pointer' }}>Send</button></form>
      <div data-testid="tara-quick-actions" style={{ display: 'flex', gap: 6, overflowX: 'auto', WebkitOverflowScrolling: 'touch', paddingBottom: 2, scrollbarWidth: 'none' }}>
        {QUICK_ACTIONS.map((qa) => <button key={qa.label} type="button" onClick={() => runQuickAction(qa)} style={{ flexShrink: 0, display: 'flex', alignItems: 'center', gap: 6, background: 'transparent', color: GOLD, border: `1px solid ${GOLD}`, borderRadius: 999, padding: '6px 12px', fontSize: 12.5, whiteSpace: 'nowrap', cursor: 'pointer' }}><span aria-hidden="true">{qa.icon}</span>{qa.label}</button>)}
      </div>
      {aiOn === false && <div style={{ fontSize: 11, opacity: 0.5, marginTop: 6 }}>Guided mode — you can keep browsing and chatting.</div>}
    </div>
  </div>
}

const hdrBtn: React.CSSProperties = { background: 'transparent', border: 'none', color: INK_ON_NAVY, fontSize: 16, cursor: 'pointer', opacity: 0.75, width: 28, height: 28 }
function Chips({ children }: { children: React.ReactNode }) { return <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>{children}</div> }
function Chip({ label, onClick }: { label: string; onClick: () => void }) { return <button type="button" onClick={onClick} style={{ background: 'transparent', color: GOLD, border: `1px solid ${GOLD}`, borderRadius: 999, padding: '6px 11px', fontSize: 12.5, cursor: 'pointer' }}>{label}</button> }
function LeadForm({ mode, ctx, messages, onClose, onDone }: { mode: Exclude<LeadMode, null>; ctx: { categories: string[]; materials: string[]; constructions: string[]; handoffReason?: string; quotationRequested?: boolean; sampleRequested?: boolean; designAvailable?: boolean; capturedProject?: CapturedProjectDetails }; messages: Msg[]; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ name: '', email: '', country: '', location: '', mobile: '', buyerType: ctx.capturedProject?.buyerType || '', company: '', product: ctx.capturedProject?.product || '', dimensions: ctx.capturedProject?.dimensions || '', quantity: ctx.capturedProject?.quantity || '', destination: ctx.capturedProject?.destination || '', timeline: '', sampleRequirement: ctx.sampleRequested ? 'Sample requested' : '', consent: false }), [err, setErr] = useState<string | null>(null), [state, setState] = useState<'idle' | 'sending' | 'done'>( 'idle' )
  async function submit(e: React.FormEvent) { e.preventDefault(); if (!f.name.trim() || !f.email.trim() || !f.country.trim() || !f.mobile.trim()) { setErr('Name, email, country and phone/WhatsApp are required.'); return }; if (!f.consent) { setErr('Please confirm that we may share these details and the recent chat with our sales team.'); return }; setErr(null); setState('sending'); trackEvent(EVENTS.taraLeadCaptureSubmit, { buyer_type: f.buyerType || undefined }); const attribution = captureAttribution(); const score = scoreLead({ businessEmail: f.email, company: f.company, buyerType: f.buyerType, productInterests: [...ctx.categories, ...(f.product ? [f.product] : [])], materialInterests: ctx.materials, constructionInterests: ctx.constructions, dimensions: f.dimensions, quantity: f.quantity, requiredTimeline: f.timeline, destination: f.destination || f.country, designAvailable: Boolean(ctx.designAvailable), sampleRequested: Boolean(ctx.sampleRequested || f.sampleRequirement), quotationRequested: Boolean(ctx.quotationRequested), handoffRequested: true, sourcePath: attribution.landing_page }); const conversationSummary = messages.slice(-8).map((m) => `${m.role === 'user' ? 'Buyer' : 'TARA'}: ${m.text}`).join('\n').slice(0, 6000); const lastQuestion = [...messages].reverse().find((m) => m.role === 'user')?.text || '';  const fields: Record<string, string> = { name: f.name, email: f.email, mobile: f.mobile, country: f.country, location: f.location, consent: 'yes', analyticsConsent: readConsent() || 'unknown', analyticsSessionId: readConsent() === 'granted' ? getTaraActivitySessionId() : '', question: lastQuestion, conversationSummary, inquiryType: ctx.handoffReason || mode, buyerType: f.buyerType || 'Not specified', company: f.company, product: f.product, dimensions: f.dimensions, quantity: f.quantity, destination: f.destination, timeline: f.timeline, sampleRequirement: f.sampleRequirement, quotationRequested: ctx.quotationRequested ? 'yes' : 'no', sampleRequested: (ctx.sampleRequested || Boolean(f.sampleRequirement)) ? 'yes' : 'no', designAvailable: ctx.designAvailable ? 'yes' : 'no', leadSource: 'TARA', taraSummary: `Request: ${mode} | Buyer type: ${f.buyerType || 'Not specified'} | Quotation requested: ${ctx.quotationRequested ? 'Yes' : 'No'} | Sample requested: ${(ctx.sampleRequested || Boolean(f.sampleRequirement)) ? 'Yes' : 'No'} | Design available: ${ctx.designAvailable ? 'Yes' : 'No'} | Categories: ${[...ctx.categories, ...(f.product ? [f.product] : [])].join(', ')} | Materials: ${ctx.materials.join(', ')} | Constructions: ${ctx.constructions.join(', ')} | Dimensions: ${f.dimensions} | Quantity: ${f.quantity} | Timeline: ${f.timeline} | Destination: ${f.destination || f.country} | Sample: ${f.sampleRequirement}`, leadScore: String(score.score), leadTemperature: score.temperature, scoreReasons: score.reasons.join('; '), ...Object.fromEntries(Object.entries(attribution).map(([k, v]) => [k, String(v)])) }; const res = await submitEnquiry('tara', fields); if (res.ok) { setState('done'); trackEvent(EVENTS.taraHandoffCompleted, { lead_temperature: score.temperature }); trackEvent(EVENTS.taraProjectQualified, { lead_temperature: score.temperature }) } else { setErr(res.error || 'Could not send. Please try again.'); setState('idle') } }
  if (state === 'done') return <div style={{ background: NAVY_SOFT, borderRadius: 12, padding: 14 }}>Thank you. Your details have been received. <button onClick={onDone} style={linkBtn}>Continue chatting</button></div>
  const inp: React.CSSProperties = { width: '100%', background: NAVY, color: INK_ON_NAVY, border: `1px solid ${NAVY_SOFT}`, borderRadius: 8, padding: '9px 10px', fontSize: 14, marginBottom: 8 }
  return <form onSubmit={submit} data-clarity-mask="true" style={{ background: NAVY_SOFT, borderRadius: 12, padding: 12 }}><div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginBottom: 8 }}><div>{mode === 'catalogue' ? 'Request the TAPIS GLOBAL catalogue.' : 'Share your project details with the TAPIS GLOBAL team.'}</div><button type="button" onClick={onClose} style={linkBtn}>Back to chat</button></div><input style={inp} placeholder="Full name*" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /><input style={inp} placeholder="Business email*" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /><input style={inp} placeholder="Country*" value={f.country} onChange={(e) => setF({ ...f, country: e.target.value })} /><input style={inp} placeholder="City / region (optional)" value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} /><input style={inp} placeholder="Phone / WhatsApp*" value={f.mobile} onChange={(e) => setF({ ...f, mobile: e.target.value })} /><details style={{ borderTop: `1px solid ${NAVY}`, paddingTop: 10, marginTop: 2, marginBottom: 8 }}><summary style={{ color: GOLD, fontSize: 12, fontWeight: 700, cursor: "pointer", marginBottom: 8 }}>Add project details (optional)</summary><select style={inp} value={f.buyerType} onChange={(e) => setF({ ...f, buyerType: e.target.value })}><option value="">Buyer / business type</option>{['Importer', 'Wholesaler', 'Distributor', 'Carpet dealer', 'Furniture retailer', 'Hotel / resort', 'Hospitality procurement', 'Architect / interior designer', 'Builder / developer', 'OEM / private label buyer', 'Institutional buyer', 'Sourcing company', 'Other'].map((type) => <option key={type} value={type}>{type}</option>)}</select><input style={inp} placeholder="Company / business name" value={f.company} onChange={(e) => setF({ ...f, company: e.target.value })} /><input style={inp} placeholder="Product / carpet or rug type" value={f.product} onChange={(e) => setF({ ...f, product: e.target.value })} /><input style={inp} placeholder="Approx. size / dimensions" value={f.dimensions} onChange={(e) => setF({ ...f, dimensions: e.target.value })} /><input style={inp} placeholder="Estimated quantity" value={f.quantity} onChange={(e) => setF({ ...f, quantity: e.target.value })} /><input style={inp} placeholder="Destination country (if different)" value={f.destination} onChange={(e) => setF({ ...f, destination: e.target.value })} /><input style={inp} placeholder="Required timeline" value={f.timeline} onChange={(e) => setF({ ...f, timeline: e.target.value })} /><input style={inp} placeholder="Sample requirement (if any)" value={f.sampleRequirement} onChange={(e) => setF({ ...f, sampleRequirement: e.target.value })} /></details><label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, fontSize: 11.5, lineHeight: 1.45, margin: '8px 0 10px', color: INK_ON_NAVY }}><input type="checkbox" checked={f.consent} onChange={(e) => setF({ ...f, consent: e.target.checked })} style={{ marginTop: 2 }} />I agree to share these details and the recent chat context with the TAPIS GLOBAL sales team so they can respond to my enquiry.</label>{err && <div style={{ color: '#f0a0a0', fontSize: 12, marginBottom: 8 }}>{err}</div>}<button type="submit" disabled={state === 'sending'} style={{ width: '100%', background: GOLD, color: NAVY, border: 0, borderRadius: 8, padding: 10, fontWeight: 700 }}>{state === 'sending' ? 'Sending…' : mode === 'catalogue' ? 'Request catalogue' : 'Send to TAPIS GLOBAL team'}</button></form>
}
const linkBtn: React.CSSProperties = { background: 'transparent', color: GOLD, border: 'none', padding: 0, cursor: 'pointer', fontSize: 12, textDecoration: 'underline' }
