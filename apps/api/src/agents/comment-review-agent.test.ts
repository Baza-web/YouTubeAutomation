import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../prisma/client.js';
import { isGoodHour, parseReviews, reviewAndPostForBrand } from './comment-review-agent.js';

// Local test database only. No platform and no Claude call is reached:
// the keys are removed, so nothing can be posted anywhere.

const tag = `review-${Date.now()}`;
delete process.env.COMPOSIO_API_KEY;
delete process.env.ANTHROPIC_API_KEY;

after(async () => {
  await prisma.agentRun.deleteMany({ where: { brand: { slug: { startsWith: tag } } } });
  await prisma.engagementTask.deleteMany({ where: { brand: { slug: { startsWith: tag } } } });
  await prisma.bestTimeProfile.deleteMany({ where: { brand: { slug: { startsWith: tag } } } });
  await prisma.brand.deleteMany({ where: { slug: { startsWith: tag } } });
  await prisma.account.deleteMany({ where: { name: tag } });
  await prisma.$disconnect();
});

test('reads the reviewer answer strictly', () => {
  const known = new Map([['a', 400], ['b', 400], ['c', 300]]);
  const reviews = parseReviews(
    {
      reviews: [
        { id: 'a', decision: 'POST', text: 'Lovely bezel work, how long did the setting take? https://spam.example #ad', reason: 'specific' },
        { id: 'b', decision: 'SKIP', reason: 'generic' },
        { id: 'c', decision: 'POST', text: 'ok' },
        { id: 'zzz', decision: 'POST', text: 'not one of ours at all' },
        { id: 'a', decision: 'SKIP' },
        { id: 'b', decision: 'MAYBE' },
      ],
    },
    known,
  );
  assert.deepEqual(reviews.map((review) => [review.id, review.decision]), [['a', 'POST'], ['b', 'SKIP'], ['c', 'SKIP']]);
  assert.equal(reviews[0]!.text, 'Lovely bezel work, how long did the setting take?');
  assert.deepEqual(parseReviews('nonsense', known), []);
});

test('good hours follow the timing grid, with a daytime fallback', () => {
  const day = Array.from({ length: 24 }, (_, hour) => (hour === 19 ? 1 : hour === 20 ? 0.9 : hour === 12 ? 0.8 : hour === 13 ? 0.75 : hour === 3 ? 0.2 : 0.1));
  const grid = Array.from({ length: 7 }, () => day);
  assert.equal(isGoodHour(grid, 2, 19), true);
  assert.equal(isGoodHour(grid, 2, 13), true);
  assert.equal(isGoodHour(grid, 2, 3), false);
  assert.equal(isGoodHour(grid, 2, 9), false);
  assert.equal(isGoodHour(null, 2, 18), true);
  assert.equal(isGoodHour(null, 2, 3), false);
});

test('does nothing while off; when on, posts one approved comment in a good hour and puts old ones aside', async () => {
  const account = await prisma.account.create({ data: { name: tag, email: `${tag}@example.test`, passwordHash: 'not-a-real-hash' } });
  const brand = await prisma.brand.create({
    data: { accountId: account.id, slug: `${tag}-a`, name: 'A', niche: 'silver rings', contentMode: 'DRIVE_LIBRARY', enabledPlatforms: '["YOUTUBE"]', audienceTimeZone: 'UTC' },
  });
  const now = new Date('2026-12-21T19:10:00Z'); // 19:00 UTC: a fallback good hour.
  const approved = await Promise.all(
    ['v1', 'v2'].map((id) =>
      prisma.engagementTask.create({
        data: { brandId: brand.id, kind: 'OUTREACH', platform: 'YOUTUBE', targetId: id, channelId: 'UCx', targetText: 'Ring video', draft: 'How long did the bezel take?', reviewedAt: now, reviewVerdict: 'POST', createdAt: new Date(now.getTime() - 3_600_000) },
      }),
    ),
  );
  const old = await prisma.engagementTask.create({
    data: { brandId: brand.id, kind: 'OUTREACH', platform: 'YOUTUBE', targetId: 'v-old', channelId: 'UCx', targetText: 'Old', draft: 'Nice', createdAt: new Date(now.getTime() - 9 * 86_400_000) },
  });
  const igOutreach = await prisma.engagementTask.create({
    data: { brandId: brand.id, kind: 'OUTREACH', platform: 'INSTAGRAM', targetId: 'p1', targetText: 'IG post', draft: 'Lovely' },
  });

  const off = await reviewAndPostForBrand(brand.id, now);
  assert.equal(off.note, 'off');
  assert.equal(await prisma.engagementTask.count({ where: { brandId: brand.id, status: 'DRAFT' } }), 4);

  await prisma.brand.update({ where: { id: brand.id }, data: { autoEngage: true } });
  await reviewAndPostForBrand(brand.id, now);
  const rows = await prisma.engagementTask.findMany({ where: { brandId: brand.id } });
  const byId = new Map(rows.map((row) => [row.id, row]));
  // Exactly one of the approved two was tried (no platform key here, so it is marked failed, never posted).
  const tried = approved.filter((task) => byId.get(task.id)!.status !== 'DRAFT');
  assert.equal(tried.length, 1);
  assert.equal(byId.get(tried[0]!.id)!.status, 'FAILED');
  assert.equal(byId.get(old.id)!.status, 'SKIPPED');
  // Instagram comments on other people's posts are never touched by the agent.
  assert.equal(byId.get(igOutreach.id)!.status, 'DRAFT');
  assert.equal(byId.get(igOutreach.id)!.reviewedAt, null);

  // At 3 in the morning nothing more goes out.
  await reviewAndPostForBrand(brand.id, new Date('2026-12-22T03:10:00Z'));
  assert.equal(await prisma.engagementTask.count({ where: { brandId: brand.id, status: 'DRAFT', reviewVerdict: 'POST' } }), 1);
});
