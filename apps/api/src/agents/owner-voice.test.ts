import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../prisma/client.js';
import { hasMaskedGap, loadVoiceBrief, maskFacts, ownerVoiceView, recordOwnerEdit, refreshOwnerVoice, standingLines, voiceBrief } from './owner-voice.js';

// Local test database only; the style note is written by a stand-in.
const tag = `voice-${Date.now()}`;
delete process.env.COMPOSIO_API_KEY;
delete process.env.ANTHROPIC_API_KEY;
let one = '';
let two = '';

before(async () => {
  const account = await prisma.account.create({ data: { name: tag } });
  const make = (slug: string) =>
    prisma.brand.create({ data: { accountId: account.id, slug: `${tag}-${slug}`, name: slug, niche: 'Gemstones', enabledPlatforms: '["YOUTUBE"]' } });
  one = (await make('one')).id;
  two = (await make('two')).id;
});

after(async () => {
  await prisma.ownerEdit.deleteMany({ where: { brandId: { in: [one, two] } } });
  await prisma.brand.deleteMany({ where: { slug: { startsWith: tag } } });
  await prisma.account.deleteMany({ where: { name: tag } });
  await prisma.$disconnect();
});

const caption = (stone: string, weight: string, treatment = '') =>
  [
    `💎 Natural ${stone} — ${weight} Carats 💎`,
    `Look at this ${stone}, all ${weight} of it!`,
    '💎 Gemstone: Natural Yellow Sapphire',
    treatment ? `🔥 Treatment: ${treatment}` : '',
    '📍 Available at Booth 3F31, Gold Plaza International, Silom, Bangkok.',
    '📩 DM us for B2B inquiries, pricing & details.',
    '#NaturalSapphire #GemstoneWholesale',
  ].filter(Boolean).join('\n');
const edit = (after: string) => ({ field: 'CAPTION', before: null, after });
const row = (id: string, field = 'CAPTION') => prisma.ownerEdit.findUnique({ where: { contentItemId_field: { contentItemId: `${tag}-${id}`, field } } });
const save = (id: string, before: string, after: string, suggested?: string) =>
  recordOwnerEdit({ brandId: one, contentItemId: `${tag}-${id}`, field: 'CAPTION', before, after, suggested });

test('keeps the first version and the last one, across several saves', async () => {
  assert.equal(await save('a', 'AI words', 'Mine'), true);
  assert.equal(await save('a', 'Mine', 'Mine, better'), true);
  const kept = await row('a');
  assert.equal(kept?.before, 'AI words');
  assert.equal(kept?.after, 'Mine, better');
  // Back to the first version: nothing was changed after all.
  assert.equal(await save('a', 'Mine, better', 'AI words'), false);
  assert.equal(await row('a'), null);
});

test('a product code, spacing, or taking the agent\'s suggestion is not an edit', async () => {
  assert.equal(await save('b', 'A blue stone', 'A blue  stone\n\n[GB1111]'), false);
  assert.equal(await save('b', 'A blue stone', 'Agent wrote this', 'Agent wrote this'), false);
  assert.equal(await save('b', 'A blue stone', ''), false);
  assert.equal(await row('b'), null);
});

test('standing lines are the repeated ones, never a detail of one piece', () => {
  const texts = [caption('Yellow Sapphire', '5.05'), caption('Yellow Sapphire', '8.35'), caption('Yellow Sapphire', '16.09', 'Unheated')].map(edit);
  assert.deepEqual(standingLines(texts), ['📍 Available at Booth 3F31, Gold Plaza International, Silom, Bangkok.', '📩 DM us for B2B inquiries, pricing & details.']);
  // The same caption on three videos is one caption.
  assert.deepEqual(standingLines([texts[0]!, texts[0]!, texts[0]!]), []);
});

test('facts are masked in examples', () => {
  const masked = maskFacts(`${caption('Unheated Ceylon Sapphire', '16.09', 'Unheated')}\nOnly $1,200`);
  assert.doesNotMatch(masked, /16\.09|unheated|ceylon|1,200|Yellow Sapphire/i);
  assert.match(masked, /Booth 3F31/);
  assert.equal(hasMaskedGap(masked), true);
  assert.equal(hasMaskedGap('A deep blue stone\n\n[GB1111]'), false);
});

test('nothing is learned from too few edits; then the brief carries style and no facts', () => {
  const texts = [caption('Yellow Sapphire', '5.05'), caption('Blue Sapphire', '8.35'), caption('Spinel', '5.24', 'Unheated')].map(edit);
  assert.deepEqual(voiceBrief(null, texts.slice(0, 2)), []);
  const brief = voiceBrief({ summary: 'Bright and detailed.', rules: ['Open with the stone.'] }, texts).join('\n');
  assert.match(brief, /Open with the stone/);
  assert.match(brief, /Booth 3F31/);
  assert.doesNotMatch(brief, /5\.05|8\.35|5\.24|unheated/i);
});

test('the note is written after three edits, not again until three more, and stays with its brand', async () => {
  let asked = 0;
  const write = async () => ({ summary: `note ${++asked}`, rules: ['Short lines.'] });
  await save('c', 'x', 'First of mine');
  await save('d', 'x', 'Second of mine');
  assert.equal(await refreshOwnerVoice(one, write), false);
  await save('e', 'x', 'Third of mine');
  assert.equal(await refreshOwnerVoice(one, write), true);
  assert.equal(await refreshOwnerVoice(one, write), false);
  assert.equal(asked, 1);
  assert.match((await loadVoiceBrief(one)).join('\n'), /note 1/);
  assert.equal((await ownerVoiceView(one)).learnedFrom, 3);
  assert.deepEqual(await loadVoiceBrief(two), []);
});
