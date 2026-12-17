import assert from 'node:assert/strict'
import { buildSalesConversationReply, buildSalesNextStep } from '../lib/tara/sales-conversation'

type Turn = { role: 'user' | 'assistant'; content: string }
const turns = (...messages: string[]): Turn[] => messages.map((content) => ({ role: 'user', content }))
const run = (messages: string[]) => buildSalesConversationReply(turns(...messages))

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
// Regression: a quantity is recognised even when the product is described between the number and the unit
// ("500 jute rugs"), so supplied buyer details are never sent back to the first discovery question.
const SIZE_QUESTION = 'Thank you. What approximate size or dimensions do you need for each rug?'
assert.equal(run(['I need 500 jute rugs for USA']), SIZE_QUESTION, 'quantity with a material between number and unit')
assert.equal(run(['I need 500 hand tufted wool rugs for USA']), SIZE_QUESTION, 'quantity with several descriptive words')
assert.equal(run(['I need 200 jute carpets for Germany']), SIZE_QUESTION, 'quantity of carpets with a destination')
assert.equal(run(['Looking for 1,000 pieces of jute rugs']), SIZE_QUESTION, 'quantity written as pieces with thousands separator')
assert.equal(run(['Hello, we want 300 flatweave kilim rugs']), SIZE_QUESTION, 'greeting in the same message does not hide the quantity')
assert.equal(run(['I need rugs', 'about 500 jute rugs for USA']), SIZE_QUESTION, 'quantity supplied in a later turn is remembered')
// Measurements and floor areas are not quantities.
assert.equal(run(['I need a 10 ft rug']), 'Certainly. What kind of space are you sourcing the carpet or rug for — a home, hotel, office or another project?', 'a rug length is not a quantity')
assert.equal(run(['I need a rug 8 ft by 10 ft']), 'Certainly. What kind of space are you sourcing the carpet or rug for — a home, hotel, office or another project?', 'a rug size is not a quantity')
assert.equal(run(['I need 500 sqm carpet for a hotel corridor']), 'Thank you. Approximately how many rooms or corridor areas will this cover?', 'floor area is not a quantity')
// Details already supplied are never asked for again as the conversation advances.
assert.equal(run(['I need 500 jute rugs for USA', 'About 8 ft by 10 ft']), 'Certainly. What kind of space are you sourcing the carpet or rug for — a home, hotel, office or another project?', 'size supplied: quantity and size are not asked again')
assert.equal(run(['I need 500 jute rugs for USA', 'About 8 ft by 10 ft', 'For a hotel']), 'Understood. Which part of the hotel is this for — guest rooms, corridors, the lobby or another area?', 'application supplied: goes on to the area')
// The bare word "office" names the application, not the area; a specific kind of office or room is an area.
assert.equal(run(['Need carpet for office']), 'Thanks, that helps. Is the carpet for the reception, work areas, meeting rooms or another part of the office?', 'bare "office" still asks which area')
assert.equal(run(['Need carpet for a private office']), 'That gives me a clearer picture. Do you have approximate dimensions or the total floor area? An estimate is perfectly fine.', 'a private office is a specific area')
assert.equal(run(['Need carpet for the office reception']), 'That gives me a clearer picture. Do you have approximate dimensions or the total floor area? An estimate is perfectly fine.', 'reception is a specific area')
assert.equal(run(['Need carpet for our open plan office']), 'That gives me a clearer picture. Do you have approximate dimensions or the total floor area? An estimate is perfectly fine.', 'an open-plan office is a specific area')
// The next step is exposed so a greeting can continue from the same context.
assert.equal(buildSalesNextStep([]), null, 'no next step without a conversation')
assert.equal(buildSalesNextStep(turns('I need 500 jute rugs for USA')), 'What approximate size or dimensions do you need for each rug?', 'next step drops the acknowledgement')
assert.equal(buildSalesNextStep(turns('I need 500 jute rugs for USA', 'Hi')), 'What approximate size or dimensions do you need for each rug?', 'a trailing greeting does not change the next step')
assert.equal(buildSalesNextStep(turns('I need carpet', 'Hotel', 'Corridors')), 'Do you have approximate dimensions or the total floor area? An estimate is perfectly fine.', 'multi-sentence next step is kept whole')
assert.equal(buildSalesNextStep(turns('What is your price for carpets?')), null, 'commercial questions have no next step')
assert.equal(buildSalesNextStep(turns('Hi')), null, 'a bare greeting has no next step')

// A short answer to TARA's own question: acknowledged, then the next missing detail, never a restart.
const convo = (...parts: string[]): Turn[] => parts.map((content, i) => ({ role: i % 2 === 0 ? 'user' : 'assistant', content }))
const HOW_MANY = 'How many pieces do you need?'
assert.equal(buildSalesConversationReply(convo('rugs for my home', HOW_MANY, '2 pcs')), 'Understood, 2 pieces. Which room are you furnishing — the living room, bedroom, dining area or somewhere else?', '"2 pcs" with a home and no buying verb continues the enquiry')
assert.equal(buildSalesConversationReply(convo('rugs for my living room', HOW_MANY, '2 pcs')), 'Understood, 2 pieces. That gives me a clearer picture. Do you have approximate dimensions or the total floor area? An estimate is perfectly fine.', 'room already known: the room is not asked again')
assert.equal(buildSalesConversationReply(convo('rug for my bedroom', HOW_MANY, '2 pcs')), 'Understood, 2 pieces. That gives me a clearer picture. Do you have approximate dimensions or the total floor area? An estimate is perfectly fine.', 'a bedroom is a home and an area')
assert.equal(buildSalesConversationReply(convo('rugs for my home', HOW_MANY, 'two rugs')), 'Understood, 2 rugs. Which room are you furnishing — the living room, bedroom, dining area or somewhere else?', 'number words are quantities')
assert.equal(buildSalesConversationReply(convo('rugs for my home', HOW_MANY, '2')), 'Understood, 2 pieces. Which room are you furnishing — the living room, bedroom, dining area or somewhere else?', 'a bare number answering "how many" is a quantity')
assert.equal(buildSalesConversationReply(convo('I want jute rugs', HOW_MANY, '500 jute rugs')), 'Understood, 500 jute rugs. What approximate size or dimensions do you need for each rug?', 'a described quantity is repeated back as given')
assert.equal(buildSalesConversationReply(convo('rugs for my home', 'Which room?', '2')), 'Of course. Which room are you furnishing — the living room, bedroom, dining area or somewhere else?', 'a bare number that does not answer a quantity question is not read as a quantity: the unanswered room question is asked again')
assert.equal(buildSalesConversationReply([{ role: 'assistant', content: 'Hello' }, { role: 'user', content: '2 pcs' }]), 'Understood, 2 pieces. What kind of space is this for — a home, hotel, office or another project?', 'a first message that is only a quantity asks what it is for')
assert.equal(buildSalesConversationReply(convo('I want one of our hotel rooms done', HOW_MANY, 'ok')), 'Understood. Which part of the hotel is this for — guest rooms, corridors, the lobby or another area?', '"one of our hotel rooms" is not a quantity')
assert.equal(buildSalesConversationReply(convo('rugs for my home', HOW_MANY, 'Tell me about wool')), null, 'an information request is left to the knowledge answers')
assert.equal(buildSalesNextStep(convo('rugs for my home', HOW_MANY, '2 pcs')), 'Which room are you furnishing — the living room, bedroom, dining area or somewhere else?', 'the next step carries no acknowledgement')

console.log('46 sales conversation checks passed')
