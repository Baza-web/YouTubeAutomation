import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../prisma/client.js';
import { AI_STUDIO_LIMIT, fillAiStudio, reshuffleAiStudio, type AiStudioMaker } from './ai-studio-reshuffle.js';
import { ideaMemoryBrief, loadIdeaMemory, parseSkippedTopics, SKIPPED_TOPICS_KEPT, addSkippedTopics } from '../agents/idea-memory.js';
import { refreshClipTaste, parseClipTaste, type TasteWriter, type TasteWriterInput } from '../agents/clip-taste.js';
import { buildAgentPipelineForBrand } from '../bootstrap.js';
import { MockIdeaGenerator } from '../render/mock-idea-generator.js';

// "Reshuffle" on an AI Studio brand, and what its idea generator remembers.
// Runs against the local test database only. Nothing here calls an AI model
// or renders a real video: videos are rows made by hand, the "maker" is a
// fake, and ideas come from the stand-in generator.

before(() => {
  const url = process.env.DATABASE_URL ?? '';
  assert.ok(/localhost|127\.0\.0\.1/.test(url), 'ai-studio-reshuffle.test.ts only runs against a local database');
  assert.ok(!process.env.ANTHROPIC_API_KEY, 'these tests must not call a real AI model');
});

const made: { accounts: string[]; brands: string[] } = { accounts: [], brands: [] };

after(async () => {
  const items = await prisma.contentItem.findMany({ where: { brandId: { in: made.brands } }, select: { id: true } });
  const ids = items.map((item) => item.id);
  await prisma.activityLogEntry.deleteMany({ where: { contentItemId: { in: ids } } });
  await prisma.approvalDecision.deleteMany({ where: { contentItemId: { in: ids } } });
  await prisma.publishLog.deleteMany({ where: { contentItemId: { in: ids } } });
  await prisma.contentItem.deleteMany({ where: { brandId: { in: made.brands } } });
  await prisma.moodboard.deleteMany({ where: { brandId: { in: made.brands } } });
  await prisma.brand.deleteMany({ where: { id: { in: made.brands } } });
  await prisma.account.deleteMany({ where: { id: { in: made.accounts } } });
  await prisma.$disconnect();
});

let counter = 0;
const unique = (label: string) => `ai-reshuffle-test-${label}-${Date.now()}-${++counter}`;

async function makeBrand(label: string, overrides: Record<string, unknown> = {}) {
  const account = await prisma.account.create({ data: { name: unique(label), email: `${unique(label)}@example.com`, passwordHash: 'not-a-real-hash' } });
  made.accounts.push(account.id);
  const brand = await prisma.brand.create({
    data: {
      accountId: account.id,
      slug: unique(label),
      name: `Test ${label}`,
      niche: 'gem knowledge',
      contentMode: 'AUTOMATED',
      enabledPlatforms: JSON.stringify(['YOUTUBE']),
      ...overrides,
    },
  });
  made.brands.push(brand.id);
  return brand;
}

let clock = Date.now() - 60 * 60_000;
/** One video row on the brand, a second later than the one before it. */
async function video(brand: { id: string }, topic: string, status = 'PENDING_APPROVAL', extra: Record<string, unknown> = {}) {
  clock += 1000;
  return prisma.contentItem.create({
    data: {
      brandId: brand.id,
      platform: 'YOUTUBE',
      topic,
      caption: `Caption for ${topic}`,
      scriptText: `Script for ${topic}`,
      status,
      assetPath: status === 'SCRIPT_READY' ? null : `https://files.example/${brand.id}/${encodeURIComponent(topic)}.mp4`,
      createdAt: new Date(clock),
      ...extra,
    },
  });
}

const decide = (contentItemId: string, decision: 'APPROVED' | 'REJECTED', note: string | null = null) =>
  prisma.approvalDecision.create({ data: { contentItemId, decision, decidedBy: 'owner', note } });

const statusCount = (brandId: string, status: string) => prisma.contentItem.count({ where: { brandId, status } });

/** A maker that "renders" by moving the row onto the review list, and writes plain idea rows. */
function fakeMaker(brand: { id: string }, opts: { failOn?: string; slowMs?: number } = {}) {
  const rendered: string[] = [];
  const asked: number[] = [];
  const maker: AiStudioMaker = {
    async renderAndSubmit(id) {
      const item = await prisma.contentItem.findUniqueOrThrow({ where: { id } });
      if (opts.slowMs) await new Promise((resolve) => setTimeout(resolve, opts.slowMs));
      if (opts.failOn && item.topic === opts.failOn) throw new Error('render failed (test)');
      rendered.push(item.topic);
      return prisma.contentItem.update({ where: { id }, data: { status: 'PENDING_APPROVAL', assetPath: 'https://files.example/made.mp4' } });
    },
    async brainstorm(_context, count) {
      asked.push(count);
      const created = [];
      for (let i = 0; i < count; i++) created.push(await video(brand, `New idea ${asked.length}.${i + 1}`, 'SCRIPT_READY'));
      return created;
    },
  };
  return { maker, rendered, asked };
}

test('a reshuffle removes the waiting videos without rejecting them, and remembers their titles', async () => {
  const brand = await makeBrand('swap');
  const approved = await video(brand, 'Approved one', 'APPROVED');
  const rejected = await video(brand, 'Rejected one', 'REJECTED');
  const idea = await video(brand, 'Idea not made yet', 'SCRIPT_READY');
  for (let i = 1; i <= 5; i++) await video(brand, `Waiting ${i}`);

  const before = new Date();
  const result = await reshuffleAiStudio(brand);
  assert.deepEqual(result, { removed: 5, kept: 0 });

  assert.equal(await statusCount(brand.id, 'PENDING_APPROVAL'), 0);
  assert.equal(await statusCount(brand.id, 'REJECTED'), 1, 'nothing new is recorded as rejected');
  assert.ok(await prisma.contentItem.findUnique({ where: { id: approved.id } }), 'an approved video is not touched');
  assert.ok(await prisma.contentItem.findUnique({ where: { id: rejected.id } }), 'a rejected video is not touched');
  assert.ok(await prisma.contentItem.findUnique({ where: { id: idea.id } }), 'an idea not made yet is not touched');

  const after = await prisma.brand.findUniqueOrThrow({ where: { id: brand.id } });
  assert.deepEqual(parseSkippedTopics(after.skippedTopics).sort(), ['Waiting 1', 'Waiting 2', 'Waiting 3', 'Waiting 4', 'Waiting 5']);
  assert.ok(after.reshuffledAt && after.reshuffledAt >= before);
  assert.ok(after.reshuffleFillUntil && after.reshuffleFillUntil.getTime() > Date.now() + 60 * 60_000, 'new videos keep being made for a good while');
});

test('a reshuffle removes at most the 20 on screen', async () => {
  const brand = await makeBrand('cap');
  for (let i = 1; i <= AI_STUDIO_LIMIT + 3; i++) await video(brand, `Waiting ${i}`);
  const result = await reshuffleAiStudio(brand);
  assert.equal(result.removed, AI_STUDIO_LIMIT);
  const left = await prisma.contentItem.findMany({ where: { brandId: brand.id, status: 'PENDING_APPROVAL' }, select: { topic: true } });
  assert.deepEqual(left.map((item) => item.topic).sort(), ['Waiting 1', 'Waiting 2', 'Waiting 3'], 'the three older ones, held back off screen, stay');
});

test('a reshuffle keeps a video that is in use on another social or was sent before', async () => {
  const brand = await makeBrand('keep');
  const root = await video(brand, 'Also on Instagram');
  await video(brand, 'Also on Instagram', 'APPROVED', { copyOfId: root.id, platform: 'INSTAGRAM' });
  const sent = await video(brand, 'Sent once before');
  await prisma.publishLog.create({ data: { contentItemId: sent.id, platform: 'YOUTUBE', externalId: 'yt-test', url: 'https://example.com/yt-test' } });
  await video(brand, 'Only waiting');

  const result = await reshuffleAiStudio(brand);
  assert.deepEqual(result, { removed: 1, kept: 2 });
  assert.ok(await prisma.contentItem.findUnique({ where: { id: root.id } }));
  assert.ok(await prisma.contentItem.findUnique({ where: { id: sent.id } }));
  const after = await prisma.brand.findUniqueOrThrow({ where: { id: brand.id } });
  assert.deepEqual(parseSkippedTopics(after.skippedTopics), ['Only waiting']);
});

test('a reshuffle does nothing on a Human Studio or Auto Post brand, and never reaches another brand', async () => {
  const mine = await makeBrand('mine');
  const other = await makeBrand('other');
  const human = await makeBrand('human', { contentMode: 'DRIVE_LIBRARY', driveFolderId: 'folder' });
  const auto = await makeBrand('auto', { contentMode: 'DRIVE_AUTO_POST', driveFolderId: 'folder' });
  await video(mine, 'Mine');
  await video(other, 'Theirs');
  await video(human, 'Human studio video');
  await video(auto, 'Held auto post video');

  assert.deepEqual(await reshuffleAiStudio(human), { removed: 0, kept: 0, skipped: 'not-ai-studio' });
  assert.deepEqual(await reshuffleAiStudio(auto), { removed: 0, kept: 0, skipped: 'not-ai-studio' });
  assert.equal((await reshuffleAiStudio(mine)).removed, 1);

  assert.equal(await statusCount(other.id, 'PENDING_APPROVAL'), 1);
  assert.equal(await statusCount(human.id, 'PENDING_APPROVAL'), 1);
  assert.equal(await statusCount(auto.id, 'PENDING_APPROVAL'), 1);
  for (const brand of [other, human, auto]) {
    const row = await prisma.brand.findUniqueOrThrow({ where: { id: brand.id } });
    assert.equal(row.reshuffledAt, null);
    assert.equal(row.skippedTopics, null);
  }
});

test('filling makes one video per call from the written ideas, oldest first, and stops at 20', async () => {
  const brand = await makeBrand('fill');
  for (let i = 1; i <= AI_STUDIO_LIMIT - 2; i++) await video(brand, `Waiting ${i}`);
  await video(brand, 'Idea A', 'SCRIPT_READY');
  await video(brand, 'Idea B', 'SCRIPT_READY');
  await video(brand, 'Idea C', 'SCRIPT_READY');
  const { maker, rendered, asked } = fakeMaker(brand);

  const first = await fillAiStudio(brand, maker);
  assert.deepEqual({ state: first.state, made: first.made, waiting: first.waiting }, { state: 'working', made: 1, waiting: AI_STUDIO_LIMIT - 1 });
  const second = await fillAiStudio(brand, maker);
  assert.deepEqual({ state: second.state, made: second.made, waiting: second.waiting }, { state: 'full', made: 1, waiting: AI_STUDIO_LIMIT });
  const third = await fillAiStudio(brand, maker);
  assert.deepEqual({ state: third.state, made: third.made }, { state: 'full', made: 0 });

  assert.deepEqual(rendered, ['Idea A', 'Idea B'], 'oldest first, and the third is left for later');
  assert.deepEqual(asked, [], 'no new ideas are written while written ones are waiting');
  assert.equal(await statusCount(brand.id, 'SCRIPT_READY'), 1);
});

test('two requests at once never make the same video', async () => {
  const brand = await makeBrand('race');
  await video(brand, 'Idea A', 'SCRIPT_READY');
  await video(brand, 'Idea B', 'SCRIPT_READY');
  const { maker, rendered } = fakeMaker(brand, { slowMs: 150 });

  const results = await Promise.all([fillAiStudio(brand, maker), fillAiStudio(brand, maker)]);
  assert.deepEqual(results.map((result) => result.made), [1, 1]);
  assert.deepEqual([...rendered].sort(), ['Idea A', 'Idea B'], 'each request made a different one');
});

test('a video another request is making is left alone until that request has plainly died', async () => {
  const brand = await makeBrand('claim');
  const busy = await video(brand, 'Being made elsewhere', 'SCRIPT_READY', { renderClaimedAt: new Date() });
  const { maker, rendered, asked } = fakeMaker(brand);

  const result = await fillAiStudio(brand, maker);
  assert.equal(result.made, 0);
  assert.deepEqual(rendered, []);
  assert.deepEqual(asked, [Math.min(4, AI_STUDIO_LIMIT - 1)], 'it writes a few more ideas instead — the one being made counts toward the 20');

  await prisma.contentItem.deleteMany({ where: { brandId: brand.id, topic: { startsWith: 'New idea' } } });
  await prisma.contentItem.update({ where: { id: busy.id }, data: { renderClaimedAt: new Date(Date.now() - 10 * 60_000) } });
  const later = await fillAiStudio(brand, maker);
  assert.equal(later.made, 1);
  assert.deepEqual(rendered, ['Being made elsewhere'], 'ten minutes on, it is picked up again');
});

test('with no written ideas left it writes a few — never more than the list still needs', async () => {
  const brand = await makeBrand('ideas');
  for (let i = 1; i <= AI_STUDIO_LIMIT - 2; i++) await video(brand, `Waiting ${i}`);
  const { maker, asked, rendered } = fakeMaker(brand);

  const first = await fillAiStudio(brand, maker);
  assert.deepEqual({ state: first.state, made: first.made, ideas: first.ideas }, { state: 'working', made: 0, ideas: 2 });
  assert.deepEqual(asked, [2], 'two places free, two ideas');
  await fillAiStudio(brand, maker);
  const last = await fillAiStudio(brand, maker);
  assert.equal(last.state, 'full');
  assert.equal(rendered.length, 2);
  assert.deepEqual(asked, [2], 'no more ideas once the list can be filled');

  const row = await prisma.brand.findUniqueOrThrow({ where: { id: brand.id } });
  assert.equal(row.fillBusyUntil, null, 'the hold on writing ideas is released');
});

test('only one request writes ideas for a brand at a time', async () => {
  const brand = await makeBrand('hold', { fillBusyUntil: new Date(Date.now() + 60_000) });
  const { maker, asked } = fakeMaker(brand);
  const result = await fillAiStudio(brand, maker);
  assert.deepEqual({ state: result.state, made: result.made, ideas: result.ideas }, { state: 'working', made: 0, ideas: 0 });
  assert.deepEqual(asked, []);

  await prisma.brand.update({ where: { id: brand.id }, data: { fillBusyUntil: new Date(Date.now() - 1000) } });
  const later = await fillAiStudio(brand, maker);
  assert.equal(later.ideas, 4, 'a hold that has lapsed does not block for ever');
});

test('a video that cannot be made is reported, and the next call moves on to the next idea', async () => {
  const brand = await makeBrand('fail');
  await video(brand, 'Breaks', 'SCRIPT_READY');
  await video(brand, 'Works', 'SCRIPT_READY');
  const { maker, rendered } = fakeMaker(brand, { failOn: 'Breaks' });

  const first = await fillAiStudio(brand, maker);
  assert.deepEqual({ made: first.made, failed: first.failed }, { made: 0, failed: 1 });
  const second = await fillAiStudio(brand, maker);
  assert.equal(second.made, 1);
  assert.deepEqual(rendered, ['Works']);
});

test('filling does nothing on a brand that is not AI Studio', async () => {
  const human = await makeBrand('not-ai', { contentMode: 'DRIVE_LIBRARY', driveFolderId: 'folder' });
  await video(human, 'An idea row that should never be made here', 'SCRIPT_READY');
  const { maker, rendered, asked } = fakeMaker(human);
  const result = await fillAiStudio(human, maker);
  assert.equal(result.made + result.ideas, 0);
  assert.deepEqual([rendered, asked], [[], []]);
});

test("the idea generator's memory is this brand's own: made, approved, rejected with the note, and swapped out", async () => {
  const brand = await makeBrand('memory');
  const other = await makeBrand('memory-other');
  const good = await video(brand, 'How sapphires get their colour', 'PUBLISHED');
  await decide(good.id, 'APPROVED');
  const bad = await video(brand, 'Five gem myths busted', 'REJECTED');
  await decide(bad.id, 'REJECTED', 'no list videos');
  await video(brand, 'Waiting to be reviewed');
  await video(brand, 'Idea not made yet', 'SCRIPT_READY');
  await video(brand, 'Swapped out');
  // Swap out the newest waiting video only: take the older one off the list first, then put it back.
  const keep = await prisma.contentItem.findFirstOrThrow({ where: { brandId: brand.id, topic: 'Waiting to be reviewed' } });
  await prisma.contentItem.update({ where: { id: keep.id }, data: { status: 'APPROVED' } });
  await reshuffleAiStudio(brand);
  await prisma.contentItem.update({ where: { id: keep.id }, data: { status: 'PENDING_APPROVAL' } });

  const theirs = await video(other, 'Another brand rejected this', 'REJECTED');
  await decide(theirs.id, 'REJECTED', 'not ours');
  await video(other, 'Another brand made this');

  const memory = await loadIdeaMemory(brand.id);
  assert.deepEqual(memory.approved, ['How sapphires get their colour']);
  assert.deepEqual(memory.rejected, [{ topic: 'Five gem myths busted', note: 'no list videos' }]);
  assert.deepEqual(memory.skipped, ['Swapped out']);
  assert.deepEqual([...memory.made].sort(), ['How sapphires get their colour', 'Idea not made yet', 'Waiting to be reviewed']);

  const brief = ideaMemoryBrief(memory).join('\n');
  assert.match(brief, /REJECTED \(never offer these[^]*Five gem myths busted — owner's note: no list videos/);
  assert.match(brief, /swapped out without deciding[^]*Swapped out/);
  assert.match(brief, /Already made for this brand[^]*Waiting to be reviewed/);
  assert.doesNotMatch(brief, /Another brand/);
  assert.deepEqual(ideaMemoryBrief(null), []);
});

test('a new batch never hands back a title the brand already has, rejected or swapped out', async () => {
  const brand = await makeBrand('fresh');
  // The stand-in generator's first answers would be exactly these.
  const rejected = await video(brand, 'gem knowledge — idea #1', 'REJECTED');
  await decide(rejected.id, 'REJECTED');
  await video(brand, 'gem knowledge — idea #2', 'PUBLISHED');
  await prisma.brand.update({ where: { id: brand.id }, data: { skippedTopics: addSkippedTopics(null, ['gem knowledge — idea #3']) } });

  // Without the memory the stand-in repeats itself — which is the fault being guarded against.
  const blind = await new MockIdeaGenerator().brainstorm(
    { niche: brand.niche, audience: 'GENERAL', enabledPlatforms: ['YOUTUBE'], toneNotes: null, contentPillars: [], competitorLinks: [] },
    2,
  );
  assert.deepEqual(blind.map((idea) => idea.topic), ['gem knowledge — idea #1', 'gem knowledge — idea #2']);

  // The real pipeline (stand-in writers, no AI key) reads the memory itself.
  const { pipeline } = await buildAgentPipelineForBrand({ id: brand.id, slug: brand.slug, niche: brand.niche, audience: 'GENERAL', enabledPlatforms: ['YOUTUBE'] });
  const created = await pipeline.brainstorm(
    { niche: brand.niche, audience: 'GENERAL', enabledPlatforms: ['YOUTUBE'], toneNotes: null, contentPillars: [], competitorLinks: [] },
    3,
  );
  assert.deepEqual(created.map((item) => item.topic), ['gem knowledge — idea #4', 'gem knowledge — idea #5', 'gem knowledge — idea #6']);
  assert.ok(created.every((item) => item.status === 'SCRIPT_READY'));

  // And the next batch does not repeat that one.
  const again = await pipeline.brainstorm(
    { niche: brand.niche, audience: 'GENERAL', enabledPlatforms: ['YOUTUBE'], toneNotes: null, contentPillars: [], competitorLinks: [] },
    1,
  );
  assert.deepEqual(again.map((item) => item.topic), ['gem knowledge — idea #7']);
});

test('the note on what the brand uses is written for an AI Studio brand too, from its ideas', async () => {
  const brand = await makeBrand('taste');
  for (let i = 1; i <= 3; i++) await decide((await video(brand, `Approved idea ${i}`, 'APPROVED')).id, 'APPROVED');
  const seen: TasteWriterInput[] = [];
  const writer: TasteWriter = {
    async write(input) {
      seen.push(input);
      return { uses: 'Explainers about one gem at a time.', avoids: 'List videos.' };
    },
  };
  assert.equal(await refreshClipTaste(brand.id, writer), false, 'three decisions are not enough yet');
  for (let i = 1; i <= 2; i++) await decide((await video(brand, `Rejected idea ${i}`, 'REJECTED')).id, 'REJECTED', 'too generic');

  assert.equal(await refreshClipTaste(brand.id, writer), true);
  assert.equal(seen.length, 1);
  assert.equal(seen[0]!.ideas, true, 'the writer is told these are ideas, not clips');
  assert.deepEqual(seen[0]!.approved.map((entry) => entry.shows).sort(), ['Approved idea 1', 'Approved idea 2', 'Approved idea 3']);
  assert.deepEqual(seen[0]!.rejected.map((entry) => entry.note), ['too generic', 'too generic']);
  const row = await prisma.brand.findUniqueOrThrow({ where: { id: brand.id } });
  assert.deepEqual(parseClipTaste(row.clipTaste), { uses: 'Explainers about one gem at a time.', avoids: 'List videos.' });
  assert.equal(row.clipTasteDecisions, 5);

  const memory = await loadIdeaMemory(brand.id);
  assert.equal(memory.taste?.avoids, 'List videos.');
  assert.match(ideaMemoryBrief(memory).join('\n'), /it uses: Explainers about one gem at a time\./);
});

test('the list of swapped-out titles is capped and keeps the newest', () => {
  let stored: string | null = null;
  for (let i = 1; i <= SKIPPED_TOPICS_KEPT + 10; i++) stored = addSkippedTopics(stored, [`Title ${i}`]);
  const topics = parseSkippedTopics(stored);
  assert.equal(topics.length, SKIPPED_TOPICS_KEPT);
  assert.equal(topics[0], 'Title 11');
  assert.equal(topics.at(-1), `Title ${SKIPPED_TOPICS_KEPT + 10}`);
  assert.deepEqual(parseSkippedTopics(addSkippedTopics(addSkippedTopics(null, ['Same']), ['same'])), ['same'], 'a repeat is stored once');
  assert.deepEqual(parseSkippedTopics('not json'), []);
});
