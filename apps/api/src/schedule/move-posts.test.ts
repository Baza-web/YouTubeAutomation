import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../prisma/client.js';
import { bestTimeService } from './best-time.service.js';
import { localTextToUtc, movePostToDay, movePosts } from './move-posts.js';

// Local test database only. Nothing here can publish.
const tag = `move-${Date.now()}`;
delete process.env.COMPOSIO_API_KEY;
delete process.env.ANTHROPIC_API_KEY;
const now = new Date('2030-01-07T00:00:00Z');
const at = (day: number, hour: number) => new Date(Date.UTC(2030, 0, day, hour));
let accountId = '';
let n = 0;
const brand = async () =>
  (await prisma.brand.create({ data: { accountId, slug: `${tag}-${++n}`, name: 'M', niche: 'Gems', enabledPlatforms: '["INSTAGRAM"]', audienceTimeZone: 'Asia/Colombo', minPostGapHours: 3 } })).id;
const post = (brandId: string, scheduledFor: Date, extra: object = {}) =>
  prisma.contentItem.create({ data: { brandId, topic: 'T', platform: 'INSTAGRAM', status: 'APPROVED', scheduledFor, ...extra } });
const when = async (id: string) => (await prisma.contentItem.findUniqueOrThrow({ where: { id } })).scheduledFor!.toISOString();

before(async () => {
  assert.match(process.env.DATABASE_URL ?? '', /localhost|127\.0\.0\.1/);
  accountId = (await prisma.account.create({ data: { name: tag } })).id;
});
after(async () => {
  await prisma.activityLogEntry.deleteMany({ where: { contentItem: { brand: { accountId } } } });
  await prisma.contentItem.deleteMany({ where: { brand: { accountId } } });
  await prisma.brand.deleteMany({ where: { accountId } });
  await prisma.account.delete({ where: { id: accountId } });
  await prisma.$disconnect();
});

test('posts change places, are pinned and logged, and the timing agent leaves them', async () => {
  const b = await brand();
  const a = await post(b, at(8, 4), { requestedFor: at(8, 5) });
  const c = await post(b, at(8, 10));
  const result = await movePosts(b, [{ id: a.id, from: at(8, 4), to: at(8, 10) }, { id: c.id, from: at(8, 10), to: at(8, 4) }], 'Tester', now);
  assert.ok(result.ok && result.note === null && result.moves.length === 2);
  assert.equal(await when(a.id), at(8, 10).toISOString());
  assert.equal(await when(c.id), at(8, 4).toISOString());
  const row = await prisma.contentItem.findUniqueOrThrow({ where: { id: a.id }, include: { activityLog: true } });
  assert.ok(row.scheduleLocked && !row.requestedFor && row.status === 'APPROVED');
  assert.match(row.activityLog[0]!.detail ?? '', /by Tester/);
  assert.deepEqual(await bestTimeService.optimizeBrand(b, now), []);
});

test('all or nothing: a stale, claimed, unapproved or other brand’s post stops the whole move', async () => {
  const b = await brand();
  const good = await post(b, at(8, 4));
  const others = [
    { row: await post(b, at(8, 7)), from: at(8, 6) },
    { row: await post(b, at(8, 7), { publishClaimedAt: now }), from: at(8, 7) },
    { row: await post(b, at(8, 7), { status: 'PENDING_APPROVAL' }), from: at(8, 7) },
    { row: await post(await brand(), at(8, 7)), from: at(8, 7) },
  ];
  for (const { row, from } of others) {
    const result = await movePosts(b, [{ id: good.id, from: at(8, 4), to: at(9, 4) }, { id: row.id, from, to: at(9, 9) }], 'T', now);
    assert.equal(result.ok, false);
    assert.equal(await when(good.id), at(8, 4).toISOString());
    assert.equal(await when(row.id), at(8, 7).toISOString());
  }
});

test('a time in the past, minutes away, or over a year off is refused', async () => {
  const b = await brand();
  const a = await post(b, at(8, 4));
  for (const to of [at(1, 1), new Date(now.getTime() + 60_000), at(800, 1), new Date(NaN)]) assert.equal((await movePosts(b, [{ id: a.id, from: at(8, 4), to }], 'T', now)).ok, false);
  assert.equal(await when(a.id), at(8, 4).toISOString());
});

test('another day keeps the hour when free, else takes the nearest free one', async () => {
  const b = await brand();
  const a = await post(b, new Date('2030-01-08T03:30:00Z')); // 09:00 in Colombo
  const first = await movePostToDay(b, a.id, a.scheduledFor!, '2030-01-09', 'T', now);
  assert.ok(first.ok);
  assert.equal(await when(a.id), '2030-01-09T03:30:00.000Z');
  await post(b, new Date('2030-01-10T03:30:00Z'));
  await post(b, new Date('2030-01-10T03:30:00Z'), { platform: 'FACEBOOK' });
  const second = await movePostToDay(b, a.id, new Date('2030-01-09T03:30:00Z'), '2030-01-10', 'T', now);
  assert.ok(second.ok && second.note === null);
  assert.equal(await when(a.id), '2030-01-10T06:30:00.000Z'); // 12:00
  assert.equal((await movePostToDay(b, a.id, new Date('2030-01-10T06:30:00Z'), '2030-01-06', 'T', now)).ok, false);
});

test('posts of one account left close together are pointed out', async () => {
  const b = await brand();
  await post(b, at(8, 4));
  const a = await post(b, at(9, 4));
  const result = await movePosts(b, [{ id: a.id, from: at(9, 4), to: at(8, 5) }], 'T', now);
  assert.ok(result.ok);
  assert.match(result.note ?? '', /Instagram posts are now less than 3 hours apart/);
});

test('date-and-time text is read on the audience’s clock', () => {
  assert.equal(localTextToUtc('2030-01-08T18:45', 'Asia/Colombo')?.toISOString(), '2030-01-08T13:15:00.000Z');
  assert.equal(localTextToUtc('soon', 'Asia/Colombo'), null);
});
