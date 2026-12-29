import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../prisma/client.js';
import { claimNextDriveClip } from '../render/drive-source.js';
import { parseTrends, pickTrendClip, rankOutliers, runTrendPass, scoutBrand, secondsOf, trendsView, type ScoutBrain } from './trend-scout.js';

// Local test database only. YouTube and the AI are played by fakes.
const tag = `trend-${Date.now()}`;
delete process.env.COMPOSIO_API_KEY;
delete process.env.ANTHROPIC_API_KEY;
const now = new Date();
let accountId = '';

const video = (id: string, channelId: string, viewCount: string, duration = 'PT30S') => ({ id, snippet: { channelId, channelTitle: channelId, title: `Title ${id}` }, statistics: { viewCount }, contentDetails: { duration } });
const channel = (id: string, viewCount: string, videoCount: string) => ({ id, statistics: { viewCount, videoCount } });
const details = { items: [video('v1', 'small', '50000'), video('v2', 'big', '900000'), video('v3', 'mid', '30000'), video('v4', 'small', '9000000', 'PT12M')] };
const channels = { items: [channel('small', '100000', '100'), channel('big', '90000000', '100'), channel('mid', '300000', '100')] };
const calls: string[] = [];
const youtube = (found = true) => async () => ({
  execute: async (slug: string) => {
    calls.push(slug);
    if (slug === 'YOUTUBE_SEARCH_YOU_TUBE') return { data: found ? { items: details.items.map((entry) => ({ id: { videoId: entry.id }, snippet: entry.snippet })) } : {} };
    return { data: slug === 'YOUTUBE_GET_VIDEO_DETAILS_BATCH' ? details : slug === 'YOUTUBE_GET_CHANNEL_STATISTICS' ? channels : {} };
  },
});
const brain: ScoutBrain = {
  words: async () => ['loose sapphire'],
  trends: async () => ({ trends: [{ title: 'Guess the colour', why: 'Both titles ask.', how: 'Open with a question about the colour.', videos: ['v1', 'v3'], clips: [{ id: 'w1', fit: 'blue' }, { id: 'r1', fit: 'green' }], film: '' }] }),
};

const brand = async (slug: string, extra: object = {}) =>
  (await prisma.brand.create({ data: { accountId, slug: `${tag}-${slug}`, name: slug, niche: 'Gems', enabledPlatforms: '["YOUTUBE"]', contentMode: 'DRIVE_LIBRARY', ...extra } })).id;
const clip = (brandId: string, name: string, extra: object = {}) =>
  prisma.driveSourceClip.create({ data: { brandId, driveFileId: `${brandId}${name}`, fileName: `${name}.mp4`, nicheVerdict: 'MATCH', nicheSees: `A ${name} stone.`, nicheCheckedAt: now, ...extra } });

before(async () => {
  assert.match(process.env.DATABASE_URL ?? '', /localhost|127\.0\.0\.1/);
  accountId = (await prisma.account.create({ data: { name: tag } })).id;
});
after(async () => {
  const where = { brand: { slug: { startsWith: tag } } };
  await prisma.agentRun.deleteMany({ where });
  await prisma.driveSourceClip.deleteMany({ where });
  await prisma.contentItem.deleteMany({ where });
  await prisma.brand.deleteMany({ where: { slug: { startsWith: tag } } });
  await prisma.account.deleteMany({ where: { name: tag } });
  await prisma.$disconnect();
});

test('a video counts when it beat its own channel, not when the channel is just big', () => {
  assert.equal(secondsOf('PT1M5S'), 65);
  assert.deepEqual(rankOutliers(details, channels).map((entry) => [entry.videoId, entry.beat]), [['v1', 50], ['v3', 10]]);
});

test('made-up videos, one-channel ideas, unknown clips and a clip used twice are dropped', () => {
  const videos = rankOutliers(details, channels);
  const own = [{ ref: 'w1', kind: 'WAITING' as const, id: 'item', about: 'x' }];
  const idea = { title: 'T', why: 'w', how: 'h', clips: [{ id: 'w1' }, { id: 'w9' }] };
  const out = parseTrends({ trends: [{ ...idea, videos: ['v1', 'zzz'] }, { ...idea, videos: ['v1', 'v3'] }, { ...idea, videos: ['v3', 'v1'], film: 'Film one.' }] }, videos, own);
  assert.deepEqual(out.map((trend) => [trend.clips.length, trend.film]), [[1, ''], [0, 'Film one.']]);
  assert.deepEqual(parseTrends('nonsense', videos, own), []);
});

test('a round: ideas saved with own clips, the picked clip goes first with its idea, other brands untouched', async () => {
  const id = await brand('one');
  const other = await brand('two');
  await prisma.contentItem.create({ data: { brandId: id, platform: 'YOUTUBE', topic: 'Blue one', caption: 'x', status: 'PENDING_APPROVAL' } });
  const green = await clip(id, 'green');
  await clip(id, 'older', { nicheCheckedAt: new Date(now.getTime() + 1000), nicheSees: null });
  assert.equal((await scoutBrand(id, now, { open: youtube(), brain })).result, 'found');
  let view = await trendsView(id);
  assert.deepEqual(view.trends[0]!.clips.map((entry) => entry.state), ['WAITING', 'READY']);

  assert.equal(await pickTrendClip(other, green.id), null);
  assert.ok(await pickTrendClip(id, green.id));
  assert.equal((await trendsView(id)).trends[0]!.clips[1]!.state, 'NEXT');
  const claimed = await claimNextDriveClip(id);
  assert.equal(claimed?.driveFileId, green.driveFileId);
  assert.equal(claimed?.trendAngle, 'Open with a question about the colour.');
  // Loaded: the page now points at the video in the review list.
  const item = await prisma.contentItem.create({ data: { brandId: id, platform: 'YOUTUBE', topic: 'Green one', status: 'PENDING_APPROVAL', rawAssetPath: `/tmp/${green.driveFileId}-raw.mp4` } });
  view = await trendsView(id);
  assert.equal(view.trends[0]!.clips[1]!.itemId, item.id);
  assert.equal(await pickTrendClip(id, green.id), null);
});

test('a failed or unconnected round keeps the old ideas and is not repeated every hour', async () => {
  const id = await brand('three', { trendNotes: '{"trends":[],"searched":["old"],"looked":1}' });
  assert.equal((await scoutBrand(id, now, { open: youtube(false), brain })).result, 'failed');
  assert.deepEqual((await trendsView(id)).searched, ['old']);
  assert.equal((await scoutBrand(id, now, { open: async () => null, brain })).result, 'not-connected');
  const kids = await brand('kids', { audience: 'MADE_FOR_KIDS' });
  calls.length = 0;
  const round = await runTrendPass(50, now, { open: async () => null, brain });
  assert.ok(!round.some((entry) => entry.brand === `${tag}-three` || entry.brand === `${tag}-one`));
  assert.equal((await prisma.brand.findUnique({ where: { id: kids } }))?.trendsTriedAt, null);
});

test('more than 50 found videos are asked about in parts of 50', async () => {
  const b = await brand('many');
  await clip(b, 'blue');
  const ids = Array.from({ length: 120 }, (_, index) => `m${index}`);
  const sizes: number[] = [];
  const open = async () => ({
    execute: async (slug: string, args: Record<string, unknown>) => {
      if (slug === 'YOUTUBE_SEARCH_YOU_TUBE') return { data: { items: ids.map((id) => ({ id: { videoId: id }, snippet: { channelId: `c-${id}`, title: id } })) } };
      const asked = Array.isArray(args.id) ? (args.id as string[]) : String(args.id ?? '').split(',');
      if (slug !== 'YOUTUBE_GET_VIDEO_DETAILS_BATCH' && slug !== 'YOUTUBE_GET_CHANNEL_STATISTICS') return { data: {} };
      sizes.push(asked.length);
      if (asked.length > 50) return { data: {} };
      return { data: { items: asked.map((id) => (slug === 'YOUTUBE_GET_VIDEO_DETAILS_BATCH' ? video(id, `c-${id}`, '50000') : channel(id, '100000', '100'))) } };
    },
  });
  const round = await scoutBrand(b, now, { open, brain: { ...brain, trends: async () => ({ trends: [] }) } });
  assert.notEqual(round.result, 'failed');
  assert.deepEqual(sizes.sort((x, y) => x - y), [20, 20, 50, 50, 50, 50]);
});

test('a used-up daily limit is said as it is, and tried again only after the reset', async () => {
  const quota = 'HTTP request failed: 403. {"error":{"errors":[{"domain":"youtube.quota","reason":"quotaExceeded"}]}}';
  const search = { data: { items: details.items.map((entry) => ({ id: { videoId: entry.id }, snippet: entry.snippet })) } };
  const afternoon = new Date('2026-12-24T21:22:00Z');
  const answers: Array<() => Promise<{ data?: unknown; error?: unknown }>> = [
    async () => ({ data: {}, error: quota }),
    async () => Promise.reject(Object.assign(new Error('Tool failed'), { cause: { message: quota } })),
  ];
  const ids = [];
  for (const [index, answer] of answers.entries()) {
    const id = await brand(`limit-${index}`);
    ids.push(id);
    const open = async () => ({ execute: async (slug: string) => (slug === 'YOUTUBE_SEARCH_YOU_TUBE' ? search : slug.startsWith('YOUTUBE_GET') ? answer() : { data: {} }) });
    assert.equal((await scoutBrand(id, afternoon, { open, brain })).result, 'failed');
    assert.match((await prisma.agentRun.findFirst({ where: { brandId: id } }))!.summary, /daily limit was already used up/);
  }
  const tried = async (at: string) => (await runTrendPass(50, new Date(at), { open: async () => null, brain })).filter((entry) => entry.brand.startsWith(`${tag}-limit`)).length;
  assert.equal(await tried('2026-12-25T07:22:00Z'), 0, 'the same YouTube day');
  assert.equal(await tried('2026-12-25T08:22:00Z'), 2, 'just after the reset');
  assert.equal(await tried('2026-12-25T21:22:00Z'), 0, 'once a day');
});
