import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../prisma/client.js';
import { commentLessons } from './comment-lessons.js';
import { guideBrief, guideView, loadGuideBrief, parseGuide, saveGuide, toGuide, wordsToAvoid } from './marketing-guide.js';
import { draftGuide, runGuidePass, type GuideInput } from './marketing-guide-writer.js';

// Local test database only; the guide is written by a stand-in, never by the real AI.
const tag = `guide-${Date.now()}`;
delete process.env.ANTHROPIC_API_KEY;
let one = '';
let two = '';
let studio = '';
const suggestion = toGuide({ what: 'Loose stones', who: 'Buyers', facts: ['Shop in Bangkok'], unproven: ['Best price'], avoidWords: ['bling', 'premium'], film: ['Stone in daylight'] })!;

before(async () => {
  assert.ok(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? ''), 'only runs against a local database');
  const account = await prisma.account.create({ data: { name: tag } });
  const make = async (slug: string, contentMode: string) =>
    (await prisma.brand.create({ data: { accountId: account.id, slug: `${tag}-${slug}`, name: slug, niche: 'Gems', contentMode, enabledPlatforms: '["INSTAGRAM"]' } })).id;
  one = await make('one', 'DRIVE_LIBRARY');
  two = await make('two', 'DRIVE_LIBRARY');
  studio = await make('studio', 'AUTOMATED');
});

after(async () => {
  const brandId = { in: [one, two, studio] };
  await prisma.agentRun.deleteMany({ where: { brandId } });
  await prisma.ownerEdit.deleteMany({ where: { brandId } });
  await prisma.contentItem.deleteMany({ where: { brandId } });
  await prisma.brand.deleteMany({ where: { id: brandId } });
  await prisma.account.deleteMany({ where: { name: tag } });
  await prisma.$disconnect();
});

test('reads the form and the AI answer the same way, and drops repeats and empty lines', () => {
  const form = toGuide({ what: ' Rings ', facts: '- Made in Colombo\r\n\r\nmade in colombo\n• Silver 925', brandId: 'x' });
  assert.deepEqual(form?.facts, ['Made in Colombo', 'Silver 925']);
  assert.equal(form?.what, 'Rings');
  assert.deepEqual(parseGuide(JSON.stringify(form)), form);
  assert.equal(toGuide({ who: 'someone' }), null);
  assert.equal(parseGuide('not json'), null);
});

test('finds whole words only, in any case and alphabet', () => {
  assert.deepEqual(wordsToAvoid('A Game-Changer for you. Elevated style.', ['game-changer', 'elevate']), ['game-changer']);
  assert.deepEqual(wordsToAvoid('Do you agree?', ['agree?', 'a.b']), ['agree?']);
  assert.deepEqual(wordsToAvoid('ලස්සන මැණික්', ['මැණික්', 'මැණි']), ['මැණික්']);
  assert.deepEqual(wordsToAvoid('let that\nsink in', ['let that sink in', ' ']), ['let that sink in']);
});

test('the writers get claims and words, not the notes meant for people', () => {
  const brief = guideBrief(toGuide({ ...suggestion, questions: ['Who buys most?'] })).join('\n');
  assert.match(brief, /may state[^]*Shop in Bangkok[^]*Never state[^]*Best price[^]*bling/);
  assert.doesNotMatch(brief, /daylight|Who buys most/);
  assert.deepEqual(guideBrief(null), []);
});

test('a suggestion is used by no writer until a person saves it, and only on its own brand', async () => {
  await prisma.ownerEdit.create({ data: { brandId: one, contentItemId: `${tag}-a`, field: 'CAPTION', after: 'Premium stones, elevate your look' } });
  let seen: GuideInput | null = null;
  assert.equal(await draftGuide(one, async (input) => ((seen = input), suggestion)), true);
  assert.deepEqual(seen!.ownerCaptions, ['Premium stones, elevate your look']);
  const view = await guideView(one);
  assert.equal(view.guide, null);
  // The stock list plus the suggestion, without the words the owner uses.
  assert.ok(view.draft!.avoidWords.includes('bling') && view.draft!.avoidWords.includes('seamless'));
  assert.ok(!view.draft!.avoidWords.includes('premium') && !view.draft!.avoidWords.includes('elevate'));
  assert.deepEqual(await loadGuideBrief(one), []);
  assert.deepEqual(await commentLessons(one), []);

  await saveGuide(one, view.draft!);
  assert.match((await loadGuideBrief(one)).join('\n'), /Loose stones/);
  assert.match((await commentLessons(one)).join('\n'), /Loose stones/);
  assert.deepEqual(await loadGuideBrief(two), []);
  assert.equal((await guideView(one)).draft, null);
});

test('a new suggestion leaves the saved guide in use', async () => {
  await draftGuide(one, async (input) => (assert.equal(input.current?.what, 'Loose stones'), { ...suggestion, what: 'Something else' }));
  const view = await guideView(one);
  assert.equal(view.draft?.what, 'Something else');
  assert.match((await loadGuideBrief(one)).join('\n'), /Loose stones/);
});

test('names the waiting videos that use a word from the list', async () => {
  const make = (topic: string, status: string, brandId = one) => prisma.contentItem.create({ data: { brandId, platform: 'INSTAGRAM', topic, status, caption: 'Real bling' } });
  const waiting = await make('Ring', 'PENDING_APPROVAL');
  await make('Old', 'PUBLISHED');
  await make('Other brand', 'PENDING_APPROVAL', two);
  assert.deepEqual((await guideView(one)).flagged, [{ id: waiting.id, topic: 'Ring', words: ['bling'] }]);
});

test('the hourly round only touches Human Studio brands without one, and waits a day after a failure', async () => {
  assert.equal(await draftGuide(studio, async () => suggestion), false);
  const now = new Date();
  const mine = (rows: Array<{ brandId: string }>) => rows.filter((row) => [one, two, studio].includes(row.brandId));
  assert.deepEqual(mine(await runGuidePass(now, async () => null)), [{ brandId: two, drafted: false }]);
  assert.deepEqual(mine(await runGuidePass(new Date(now.getTime() + 3_600_000), async () => suggestion)), []);
  assert.deepEqual(mine(await runGuidePass(new Date(now.getTime() + 25 * 3_600_000), async () => suggestion)), [{ brandId: two, drafted: true }]);
});
