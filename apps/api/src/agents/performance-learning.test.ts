import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../prisma/client.js';
import { learnFromPosts, loadMeasuredPosts, parsePerformanceNotes, performanceBrief } from './performance-learning.js';
import { ideaMemoryBrief, loadIdeaMemory } from './idea-memory.js';

// Local test database only. No platform is called (no Composio key) and no
// Claude call is made (no ANTHROPIC_API_KEY) unless one is set on purpose.

const tag = `learn-${Date.now()}`;
delete process.env.COMPOSIO_API_KEY;

async function makeBrand(name: string) {
  const account = await prisma.account.create({ data: { name: `${name} biz`, email: `${tag}-${name}@example.test`, passwordHash: 'not-a-real-hash' } });
  return prisma.brand.create({
    data: { accountId: account.id, slug: `${tag}-${name}`.toLowerCase(), name, niche: 'kids learning', contentMode: 'AUTOMATED', enabledPlatforms: '["YOUTUBE"]', audienceTimeZone: 'Asia/Kolkata' },
  });
}

async function posted(brandId: string, topic: string, videoId: string, views: number, hoursAgo: number) {
  const at = new Date(Date.now() - hoursAgo * 3_600_000);
  const item = await prisma.contentItem.create({ data: { brandId, platform: 'YOUTUBE', topic, status: 'PUBLISHED', scriptText: `HOOK: ${topic}?`, caption: `${topic} #kids` } });
  await prisma.publishLog.create({ data: { contentItemId: item.id, platform: 'YOUTUBE', externalId: videoId, url: `https://youtube.com/watch?v=${videoId}`, publishedAt: at } });
  await prisma.postMeasurement.create({ data: { brandId, platform: 'YOUTUBE', externalId: videoId, publishedAt: at, views, likes: 2, comments: 0, ageHours: 26 } });
}

after(async () => {
  const accounts = await prisma.account.findMany({ where: { email: { startsWith: tag } }, select: { id: true } });
  const ids = accounts.map((a) => a.id);
  const brandIds = (await prisma.brand.findMany({ where: { accountId: { in: ids } }, select: { id: true } })).map((b) => b.id);
  await prisma.agentRun.deleteMany({ where: { brandId: { in: brandIds } } });
  await prisma.postMeasurement.deleteMany({ where: { brandId: { in: brandIds } } });
  await prisma.publishLog.deleteMany({ where: { contentItem: { brandId: { in: brandIds } } } });
  await prisma.contentItem.deleteMany({ where: { brandId: { in: brandIds } } });
  await prisma.brand.deleteMany({ where: { id: { in: brandIds } } });
  await prisma.account.deleteMany({ where: { id: { in: ids } } });
  await prisma.$disconnect();
});

test('reads a stored note and drops junk', () => {
  assert.equal(parsePerformanceNotes(null), null);
  assert.equal(parsePerformanceNotes('not json'), null);
  assert.equal(parsePerformanceNotes('{"summary":""}'), null);
  const notes = parsePerformanceNotes(
    JSON.stringify({ summary: 'Animal videos win.', working: ['Animals in the title', 5, ''], nextTime: ['Name the animal first'], confidence: 'WRONG', posts: [{ id: 'a', result: 'ABOVE', why: 'Cat.' }] }),
  )!;
  assert.deepEqual(notes.working, ['Animals in the title']);
  assert.equal(notes.confidence, 'LOW');
  assert.equal(notes.posts[0]!.result, 'ABOVE');
  const brief = performanceBrief(notes).join('\n');
  assert.match(brief, /early evidence/);
  assert.match(brief, /Name the animal first/);
});

test('waits until two videos can be compared, then reads both, newest first, per brand only', async () => {
  const brand = await makeBrand('Hindi');
  const other = await makeBrand('Other');
  await posted(other.id, 'Somebody else', `${tag}-x`, 9999, 30);

  await posted(brand.id, 'Big or Small?', `${tag}-1`, 40, 50);
  let pass = await learnFromPosts(brand.id);
  assert.equal(pass.posts, 1);
  assert.equal(pass.learned, false);
  let run = await prisma.agentRun.findFirst({ where: { brandId: brand.id, agent: 'LEARNING' } });
  assert.match(run!.summary, /1 of 2 videos measured/);

  await posted(brand.id, 'Count the ducks', `${tag}-2`, 120, 26);
  const posts = await loadMeasuredPosts(brand.id, 'Asia/Kolkata');
  assert.deepEqual(posts.map((p) => p.title), ['Count the ducks', 'Big or Small?']);
  assert.ok(posts[0]!.postedLocal.length > 0);

  // No Claude key here: the pass says it will try again and stores nothing.
  delete process.env.ANTHROPIC_API_KEY;
  pass = await learnFromPosts(brand.id);
  assert.equal(pass.posts, 2);
  assert.equal(pass.learned, false);
  run = await prisma.agentRun.findFirst({ where: { brandId: brand.id, agent: 'LEARNING' }, orderBy: { ranAt: 'desc' } });
  assert.match(run!.summary, /tries again/);
});

test('a stored note reaches the idea writer, and never another brand', async () => {
  const brand = await makeBrand('Spanish');
  const other = await makeBrand('Neighbour');
  await prisma.brand.update({
    where: { id: brand.id },
    data: { performanceNotes: JSON.stringify({ summary: 'Counting videos got 3x the views.', working: ['Counting'], notWorking: [], nextTime: ['Start with a number'], confidence: 'MEDIUM', posts: [] }), performanceNotesPosts: 3 },
  });
  const mine = ideaMemoryBrief(await loadIdeaMemory(brand.id)).join('\n');
  assert.match(mine, /Counting videos got 3x/);
  assert.match(mine, /Start with a number/);
  const theirs = ideaMemoryBrief(await loadIdeaMemory(other.id)).join('\n');
  assert.doesNotMatch(theirs, /Counting/);
});

test('Human Studio brands are left alone', async () => {
  const brand = await makeBrand('Gems');
  await prisma.brand.update({ where: { id: brand.id }, data: { contentMode: 'DRIVE_LIBRARY' } });
  const pass = await learnFromPosts(brand.id);
  assert.equal(pass.posts, 0);
  assert.equal(await prisma.agentRun.count({ where: { brandId: brand.id } }), 0);
});
