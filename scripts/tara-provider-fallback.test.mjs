import { readFileSync } from 'fs'
import { resolve } from 'path'

const route = readFileSync(resolve(process.cwd(), 'app/api/tara/route.ts'), 'utf8')
const provider = readFileSync(resolve(process.cwd(), 'lib/tara/provider.ts'), 'utf8')
let pass = 0, fail = 0
const ok = (name, condition) => { if (condition) { pass++; console.log(`  ok  ${name}`) } else { fail++; console.log(`  FAIL ${name}`) } }

ok('route defines verified fallback resolver', /function verifiedFallback\(message: string\)/.test(route))
ok('ready-stock fallback states made-to-order model', /ready\\s\*stock[\s\S]*does not operate as a retail or ready-stock store/.test(route))
ok('ready-stock fallback continues requirement discovery', /ready\\s\*stock[\s\S]*approximate size and quantity do you need/.test(route))
ok('production fallback uses verified 3–4 week guidance and defers final schedule', /production time[\s\S]*3–4 weeks[\s\S]*actual schedule depends on the design, material, construction/.test(route))
ok('kilim and dhurrie fallback exists', /kilim\|kilims\|dhurrie\|dhurries\|durry\|durries/.test(route))
ok('carpet versus rug educational fallback exists', /difference\|different\|vs/.test(route) && /movable floor covering/.test(route))
ok('custom manufacturing fallback exists', /customise\|customize\|made to order\|manufacture/.test(route))
ok('provider-unavailable path uses verified fallback before generic fallback', /!taraProviderAvailable\(\)[\s\S]*fallbackReply \|\| SAFE_FALLBACK/.test(route))
ok('provider exception path uses verified fallback before generic fallback', /catch \(error\)[\s\S]*fallbackReply \|\| SAFE_FALLBACK/.test(route))
ok('provider failures are logged server-side', /console\.error\('\[tara\] provider completion failed'/.test(route))
ok('degraded responses do not increment AI turn quota', /catch \(error\)[\s\S]*degraded: true/.test(route) && !/catch \(error\)[\s\S]*aiTurns \+= 1[\s\S]*degraded: true/.test(route))
ok('healthy provider path still retrieves verified context', /retrieveContext\(signals\.retrievalQuery\)/.test(route) && /retrieveArticleContext\(signals\.retrievalQuery/.test(route))
ok('healthy provider path still calls AI completion', /await taraComplete\(system, turns/.test(route))
ok('explicit handoff decision occurs before provider availability check', route.indexOf("decision === 'handoff'") < route.indexOf('!taraProviderAvailable()'))

ok('sample questions receive a qualified response and clear sales handoff', route.includes('you can request a sample') && route.includes('sample format, availability, charges and timing') && route.includes('Talk to an Expert'))
ok('quotation and sample fallback starts by asking only for product category', route.includes('commercialNextQuestion(text)') && route.includes("return 'Which carpet or rug category are you interested in?'"))
ok('quotation and sample follow-ups ask one missing detail at a time', route.includes('Quote/sample qualification is deliberately progressive') && ['What approximate size or dimensions do you need?', 'Approximately how many pieces do you need?', 'Which country will the order be delivered to?'].every((question) => route.includes(question)))
ok('quotation follow-up checks previously supplied product, size, quantity and destination', ['hasProduct', 'hasDimensions', 'hasQuantity', 'hasDestination'].every((signal) => route.includes(signal)))
ok('dimension recognition supports repeated-unit imperial and metric formats', route.includes("ft|feet|foot|in|inch|inches|cm|mm|m|metres?"))
ok('dimension recognition accepts spoken-by measurements', route.includes('by)'))
ok('quantity recognition supports approximate counts and rug-specific units', route.includes('around|about|approx') && route.includes('rugs?|carpets?|mats?'))
ok('destination recognition includes common city and country aliases', ['dubai', 'abu dhabi', 'united arab emirates', 'new zealand', 'south africa'].every((place) => route.toLowerCase().includes(place)))
ok('MOQ and pricing explain project-specific cost drivers and sales handoff', route.includes('MOQ and pricing are not fixed') && route.includes('fibre grade') && route.includes('construction, quality') && route.includes('Talk to an Expert'))
ok('product-range questions use the verified category registry', /TARA_CATEGORIES\.map/.test(route) && /product range/.test(route))
ok('material questions use the verified material registry', /TARA_MATERIALS\.map/.test(route) && /available materials/.test(route))
ok('material recommendations ask about the buyer use-case', route.includes('right material depends on the space') && route.includes('Where will you use the rug'))
ok('OEM and private-label enquiries get a supported qualification question', route.includes('supports OEM and private-label') && route.includes('existing design to be produced under your brand'))
ok('importer and wholesale enquiries are recognized', route.includes('importers, distributors, wholesalers, dealers and furniture retailers') && route.includes('which country or market'))
ok('hospitality enquiries ask about the project area', route.includes('guest rooms, corridors, a lobby'))
ok('design and institutional buyers are recognized', route.includes('architects, interior designers, builders, developers and institutional buyers'))
ok('short hotel-area replies are interpreted in conversation context', route.includes('function shortFollowUpFallback') && route.includes('Got it — ${latest}. What approximate carpet or rug size and quantity'))
ok('importer product replies continue with destination and quantity', route.includes('Which country is the destination market, and what approximate quantity'))
ok('OEM design replies continue with product category', route.includes('Which product category would you like us to develop or manufacture under your brand'))
ok('short contextual follow-ups run before generic retrieval fallback', /verifiedFallback\(signals\.latestNormalized\)[\s\S]*shortFollowUpFallback\(signals\)[\s\S]*verifiedRetrievalFallback/.test(route))

ok('paid Anthropic calls are disabled unless explicitly opted in', /TARA_ENABLE_PAID_AI === 'true'/.test(provider))
ok('an API key alone does not enable paid provider calls', provider.includes("process.env.TARA_ENABLE_PAID_AI === 'true' && Boolean(process.env.ANTHROPIC_API_KEY)"))

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
