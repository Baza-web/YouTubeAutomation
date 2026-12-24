import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../prisma/client.js';
import { chanceOfGap, decide, experimentsView, joinTrial, loadExperimentBrief, nextTrial, runExperimentPass, TESTS } from './experiments.js';

// Local test database only. Nothing is written by an AI, posted or read from a platform.
const tag = `exp-${Date.now()}`;
delete process.env.COMPOSIO_API_KEY;
delete process.env.ANTHROPIC_API_KEY;
const now = new Date();
let accountId = '';

const brand = async (slug: string, views: number, extra: object = {}) => {
  const row = await prisma.brand.create({
    data: { accountId, slug: `${tag}-${slug}`, name: slug, niche: 'Gems', enabledPlatforms: '["YOUTUBE"]', contentMode: 'DRIVE_LIBRARY', ...extra },
  });
  for (let i = 0; i < 5; i += 1) {
    await prisma.postMeasurement.create({ data: { brandId: row.id, platform: 'YOUTUBE', externalId: `${row.id}-old${i}`, publishedAt: now, views, ageHours: 24 } });
  }
  return row.id;
};
/** A video written for the test, approved, posted and measured. */
const video = async (brandId: string, name: string, views: (arm: string) => number, edited = false) => {
  const trial = (await nextTrial(brandId, now))!;
  const caption = trial.arm === 'A' ? `Blue stone ${name}\nWhich would you pick?\n#gems` : `Blue stone ${name}\nSave this for later.\n#gems`;
  const item = await prisma.contentItem.create({ data: { brandId, platform: 'YOUTUBE', topic: name, caption, status: 'PUBLISHED' } });
  assert.equal(await joinTrial(trial, { brandId, contentItemId: item.id, caption }), true);
  if (edited) await prisma.contentItem.update({ where: { id: item.id }, data: { caption: 'My own words' } });
  await prisma.publishLog.create({ data: { contentItemId: item.id, platform: 'YOUTUBE', externalId: `${item.id}-yt`, url: 'https://x.test' } });
  await prisma.postMeasurement.create({ data: { brandId, platform: 'YOUTUBE', externalId: `${item.id}-yt`, publishedAt: now, views: views(trial.arm), ageHours: 24 } });
  return trial.arm;
};

before(async () => {
  accountId = (await prisma.account.create({ data: { name: tag } })).id;
});
after(async () => {
  const where = { brand: { slug: { startsWith: tag } } };
  await prisma.postMeasurement.deleteMany({ where });
  await prisma.contentExperiment.deleteMany({ where });
  await prisma.agentRun.deleteMany({ where });
  await prisma.publishLog.deleteMany({ where: { contentItem: where } });
  await prisma.contentItem.deleteMany({ where });
  await prisma.brand.deleteMany({ where: { slug: { startsWith: tag } } });
  await prisma.account.deleteMany({ where: { name: tag } });
  await prisma.$disconnect();
});

test('no test where a result would be luck, on a kids channel, or when switched off', async () => {
  assert.equal(await nextTrial(await brand('tiny', 2), now), null);
  assert.equal(await nextTrial(await brand('kids', 500, { audience: 'MADE_FOR_KIDS' }), now), null);
  assert.equal(await nextTrial(await brand('off', 500, { experimentsOff: true }), now), null);
});

test('captions that were not written the asked way do not count', () => {
  const by = (kind: string) => TESTS.find((entry) => entry.kind === kind)!;
  assert.equal(by('CLOSING').fits('A ring\nSave this one\n[GB1111]', 'B'), true);
  assert.equal(by('CLOSING').fits('A ring\nSave this one, ok?', 'B'), false);
  assert.equal(by('OPENING').fits('Blue sapphire\nLike it?', 'A'), false);
  assert.equal(by('LENGTH').fits('Short one\n#a #b', 'A'), true);
});

test('the same numbers always give the same answer, and luck is not a win', () => {
  const low = [0, 0.1, -0.1, 0.05, 0, 0.1, -0.05, 0, 0.1, 0];
  const high = low.map((value) => value + 1);
  assert.equal(chanceOfGap(low, high), chanceOfGap(low, high));
  assert.deepEqual(decide(high, low, false), { result: 'A', lift: 172 });
  assert.equal(decide(low, [...low].reverse(), false), 'wait');
  // Between the two looks nothing is decided, however good it seems.
  assert.equal(decide(high, low, true), 'wait');
  const many = [...low, ...low.slice(0, 6)];
  assert.deepEqual(decide(many, [...many].reverse(), true), { result: 'NONE', lift: 0 });
});

test('a full test: evenly shared, edited captions left out, the winner reaches the writers', async () => {
  const id = await brand('busy', 300);
  const arms: string[] = [];
  arms.push(await video(id, 'edited', () => 999_999, true));
  for (let i = 0; i < 18; i += 1) arms.push(await video(id, `v${i}`, (arm) => (arm === 'A' ? 200 : 600) + i));
  await runExperimentPass(now);
  // One side is still a video short.
  assert.ok((await experimentsView(id, now)).running);
  assert.deepEqual(await loadExperimentBrief(id), []);
  while (arms.filter((arm) => arm === 'A').length < 11 || arms.filter((arm) => arm === 'B').length < 11) arms.push(await video(id, `w${arms.length}`, (arm) => (arm === 'A' ? 200 : 600)));
  assert.ok(Math.abs(arms.filter((arm) => arm === 'A').length - arms.filter((arm) => arm === 'B').length) <= 1);
  await runExperimentPass(now);
  const view = await experimentsView(id, now);
  assert.equal(view.running, null);
  assert.match(view.finished[0]!.text, /With a reason to save or share: videos were seen about 1\d\d% more/);
  assert.match((await loadExperimentBrief(id)).join(), /reason to save it/);
  // The next question starts by itself.
  assert.equal((await nextTrial(id, now))?.kind, 'OPENING');
});

test('an owner whose style is known keeps their layout', async () => {
  const id = await brand('voiced', 300, { ownerVoice: '{"summary":"x","rules":[]}' });
  assert.equal((await nextTrial(id, now))?.kind, 'CLOSING');
  await prisma.contentExperiment.updateMany({ where: { brandId: id }, data: { openFor: null, endedAt: now, result: 'NONE' } });
  assert.equal(await nextTrial(id, now), null);
});
