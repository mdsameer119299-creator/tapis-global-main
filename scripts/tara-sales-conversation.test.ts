import assert from 'node:assert/strict'
import { buildSalesConversationReply } from '../lib/tara/sales-conversation'

type Turn = { role: 'user' | 'assistant'; content: string }
const run = (messages: string[]) => buildSalesConversationReply(messages.map((content): Turn => ({ role: 'user', content })))

assert.equal(run([]), null, 'empty conversation is ignored')
assert.equal(run(['What is the difference between a carpet and a rug?']), null, 'educational questions stay with verified answers')
assert.equal(run(['What is your price for carpets?']), null, 'commercial questions stay with commercial fallback')
assert.equal(run(['I am looking for carpet']), 'Certainly. What kind of space are you sourcing the carpet or rug for — a home, hotel, office or another project?', 'generic buying intent asks for application')
assert.equal(run(['Hi, I need 500 jute rugs for USA']), 'Thank you. What approximate size or dimensions do you need for each rug?', 'does not ask application again when quantity and destination are already supplied')
assert.equal(run(['I am looking for carpet for a hotel. Can you help?']), 'Understood. Which part of the hotel is this for — guest rooms, corridors, the lobby or another area?', 'broad help requests continue into project discovery')
assert.equal(run(['I need rugs for a hotel']), 'Understood. Which part of the hotel is this for — guest rooms, corridors, the lobby or another area?', 'hotel project asks for its actual area')
assert.equal(run(['I need carpet', 'Hotel', 'Corridors']), 'That gives me a clearer picture. Do you have approximate dimensions or the total floor area? An estimate is perfectly fine.', 'uses previous answers and advances to dimensions')
assert.equal(run(['Looking for carpet for my home']), 'Of course. Which room are you furnishing — the living room, bedroom, dining area or somewhere else?', 'residential project asks for room')
assert.equal(run(['Need carpet for office']), 'Thanks, that helps. Is the carpet for the reception, work areas, meeting rooms or another part of the office?', 'office project asks for area')
assert.equal(run(['Looking for carpet for a hotel corridor', 'The corridor is 80 metres long']), 'Thank you. Approximately how many rooms or corridor areas will this cover?', 'asks quantity after dimensions')
assert.equal(run(['Looking for carpet for a hotel corridor', 'The corridor is 80 metres long', 'About 6 corridors']), 'That gives me a useful starting brief. Would you like me to suggest suitable materials and constructions for this area?', 'moves from project sizing to relevant product guidance')
assert.equal(run(['I am looking for carpet', 'A hotel project', 'What is the MOQ?']), null, 'latest commercial question is not intercepted')
assert.equal(run(['I need carpet for a hotel corridor, around 500 sqm']), 'Thank you. Approximately how many rooms or corridor areas will this cover?', 'recognizes area measurements')
console.log('12 sales conversation checks passed')
