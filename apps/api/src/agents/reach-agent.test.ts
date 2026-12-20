import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../prisma/client.js';
import { checkWaitingVideos, measureInstagramPosts, nonFollowerShareFrom, parseReachCheck, reachBrief, reachPassForBrand } from './reach-agent.js';
import type { Session } from '../schedule/account-stats.js';

// Local test database only. The "Instagram account" is a stand-in object;
// no platform and no Claude call is reached.

const tag = `reach-${Date.now()}`;
delete process.env.COMPOSIO_API_KEY;
delete process.env.ANTHROPIC_API_KEY;

async function makeBrand(name: string, contentMode = 'DRIVE_LIBRARY') {
  const account = await prisma.account.create({ data: { name: `${name} biz`, email: `${tag}-${name}@example.test`, passwordHash: 'not-a-real-hash' } });
  return prisma.brand.create({
    data: { accountId: account.id, slug: `${tag}-${name}`.toLowerCase(), name, niche: 'gems and jewellery', contentMode, enabledPlatforms: '["INSTAGRAM"]' },
  });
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

test('reads a stored reach check and refuses a broken one', () => {
  assert.equal(parseReachCheck(null), null);
  assert.equal(parseReachCheck('{"score":7}'), null, 'no caption, no check');
  const check = parseReachCheck(JSON.stringify({ score: 14, caption: 'Blue sapphire ring in sunlight\n#bluesapphire', hookLine: 'Watch it sparkle ✨', tips: ['Open closer', '', 3], searchWords: ['blue sapphire ring'], trialReel: true, frames: 3 }))!;
  assert.equal(check.score, 10, 'capped at 10');
  assert.deepEqual(check.tips, ['Open closer']);
  assert.equal(check.trialReel, true);
  assert.equal(check.frames, 3);
});

test("works out the non-follower share from Instagram's answer", () => {
  const answer = {
    data: [{ name: 'reach', total_value: { value: 1000, breakdowns: [{ dimension_keys: ['follow_type'], results: [{ dimension_values: ['FOLLOWER'], value: 250 }, { dimension_values: ['NON_FOLLOWER'], value: 750 }] }] } }],
  };
  assert.equal(nonFollowerShareFrom(answer), 0.75);
  assert.equal(nonFollowerShareFrom({ data: [] }), null);
  assert.match(reachBrief(null, 0.75).join('\n'), /75% of this brand's Instagram reach/);
});

test('reads each Instagram post once, two days after it went out, for this brand only', async () => {
  const brand = await makeBrand('Gems');
  const item = await prisma.contentItem.create({ data: { brandId: brand.id, platform: 'INSTAGRAM', topic: 'Ruby ring', status: 'PUBLISHED' } });
  const at = new Date(Date.now() - 50 * 3_600_000);
  await prisma.publishLog.create({ data: { contentItemId: item.id, platform: 'INSTAGRAM', placement: 'REEL', externalId: `${tag}-m1`, url: 'https://example.test', publishedAt: at } });
  await prisma.publishLog.create({ data: { contentItemId: item.id, platform: 'INSTAGRAM', placement: 'STORY', externalId: `${tag}-s1`, url: 'https://example.test', publishedAt: at } });
  const calls: string[] = [];
  const session: Session = {
    execute: async (slug) => {
      calls.push(slug);
      if (slug === 'INSTAGRAM_GET_USER_INFO') return { data: { followers_count: 400 } };
      return {
        data: {
          data: [
            { id: `${tag}-m1`, like_count: 30, comments_count: 4, insights: { data: [{ name: 'reach', values: [{ value: 1200 }] }, { name: 'shares', values: [{ value: 18 }] }, { name: 'saved', values: [{ value: 9 }] }, { name: 'views', values: [{ value: 2100 }] }, { name: 'ig_reels_avg_watch_time', values: [{ value: 5400 }] }] } },
            { id: 'someone-elses', like_count: 1 },
          ],
        },
      };
    },
  };
  assert.equal(await measureInstagramPosts(brand.id, session), 1, 'the story is not measured');
  const row = await prisma.postMeasurement.findFirstOrThrow({ where: { brandId: brand.id } });
  assert.deepEqual([row.reach, row.shares, row.saves, row.views, row.avgWatchMs, row.followers, row.likes], [1200, 18, 9, 2100, 5400, 400, 30]);
  assert.equal(await measureInstagramPosts(brand.id, session), 0, 'never twice');
});

test('reach check: no Claude key means no check is stored, and an approved video is never touched', async () => {
  const brand = await makeBrand('Boutique');
  await prisma.contentItem.create({ data: { brandId: brand.id, platform: 'INSTAGRAM', topic: 'Emerald', status: 'PENDING_APPROVAL', assetPath: 'https://example.invalid/v.mp4', caption: 'Emerald' } });
  assert.equal(await checkWaitingVideos(brand.id), 0);
  assert.equal(await prisma.contentItem.count({ where: { brandId: brand.id, reachCheck: { not: null } } }), 0);
});

test('the pass notes what it did, and leaves AI Studio brands alone', async () => {
  const human = await makeBrand('Human');
  const pass = await reachPassForBrand(human.id);
  assert.equal(pass.checked, 0);
  const run = await prisma.agentRun.findFirstOrThrow({ where: { brandId: human.id, agent: 'REACH' } });
  assert.match(run.summary, /Instagram is not connected/);
  const ai = await makeBrand('Kids', 'AUTOMATED');
  await reachPassForBrand(ai.id);
  assert.equal(await prisma.agentRun.count({ where: { brandId: ai.id } }), 0);
});
