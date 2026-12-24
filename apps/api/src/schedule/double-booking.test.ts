import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../prisma/client.js';
import { brandTwins, findTwins, twinReason, type GuardVideo } from './double-booking.js';

// Local test database only.
const tag = `twin-${Date.now()}`;
const NOW = new Date('2026-12-24T21:00:00Z');
const day = (n: number) => new Date(NOW.getTime() + n * 86_400_000);
const reason = (a: string, b: string) => twinReason({ title: a, file: null, contentHash: null }, { title: b, file: null, contentHash: null });
const video = (id: string, extra: Partial<GuardVideo> = {}): GuardVideo => ({ id, rootId: id, platform: 'YOUTUBE', title: 'Teal Sapphire Oval Cut Up Close', file: null, contentHash: null, state: 'WAITING', at: null, ...extra });

after(async () => {
  const brand = { slug: { startsWith: tag } };
  await prisma.publishLog.deleteMany({ where: { contentItem: { brand } } });
  await prisma.contentItem.deleteMany({ where: { brand } });
  await prisma.driveSourceClip.deleteMany({ where: { brand } });
  await prisma.brand.deleteMany({ where: brand });
  await prisma.account.deleteMany({ where: { email: { startsWith: tag } } });
  await prisma.$disconnect();
});

test('titles: the same piece under other words, and different pieces left alone', () => {
  assert.equal(reason('Teal Sapphire Oval Cut Up Close', 'teal sapphire, oval cut up close'), 'TITLE');
  assert.equal(reason('Teal Sapphire Emerald Cut Up Close', 'Teal Sapphire in an Emerald Cut'), 'WORDS');
  assert.equal(reason('5.24 Ct Mahenge Spinel, Emerald Cut Up Close', '5.24 Carat Mahenge Spinel in Soft Lilac Pink'), 'WEIGHT');
  assert.equal(reason('16.09 Carat Yellow Sapphire in Sunlight', '16.09 Carat Yellow Sapphire Up Close'), 'WEIGHT');
  assert.equal(reason('5.05 Carat Yellow Sapphire Up Close', '8.35 Carat Yellow Sapphire Up Close'), null, 'another weight is another stone');
  assert.equal(reason('1.96 ct Green Emerald-Cut Gem', '1.96 ct Pink Emerald-Cut Gem'), null, 'the same weight, nothing else in common');
  assert.equal(reason('Bi-Color Oval Gem: Green Meets Yellow', 'Bi-Color Oval Gem: Blue Meets Green'), null);
  assert.equal(reason('A Teal Sapphire Up Close', 'Teal Sapphire in the Light'), null, 'too little to go on');
  assert.equal(reason('How a silver ring is made, part 1', 'How a silver ring is made, part 2'), null);
  assert.equal(reason('Ring', 'Ring'), null);
});

test('waiting is held against every social; booked only against its own, within 30 days', () => {
  const twins = findTwins(
    [
      video('w'),
      video('b1', { state: 'BOOKED', at: day(1) }),
      video('b1-ig', { rootId: 'b1', platform: 'INSTAGRAM', state: 'BOOKED', at: day(2) }),
      video('b2', { state: 'BOOKED', at: day(5) }),
      video('far', { state: 'BOOKED', at: day(60) }),
      video('old', { state: 'POSTED', at: day(-40) }),
    ],
    NOW,
  );
  assert.deepEqual(twins.w!.map((twin) => [twin.id, twin.platforms.length]), [['b1', 2], ['b2', 1], ['far', 1]]);
  assert.deepEqual(twins.b1!.map((twin) => twin.id), ['b2'], 'not its own copy, not the waiting one, not the far one');
  assert.equal(twins['b1-ig'], undefined, 'nothing else on Instagram');
  assert.equal(twins.old, undefined, 'a posted one is not marked');
});

test('from the database: one brand only, and the same file under new words', async () => {
  const account = await prisma.account.create({ data: { name: tag, email: `${tag}@example.test`, passwordHash: 'not-a-real-hash' } });
  const make = (name: string) => prisma.brand.create({ data: { accountId: account.id, slug: `${tag}-${name}`, name, niche: 'gems', enabledPlatforms: '["YOUTUBE"]' } });
  const [brand, other] = [await make('a'), await make('b')];
  const item = (brandId: string, topic: string, status: string, file: string, scheduledFor?: Date) =>
    prisma.contentItem.create({ data: { brandId, platform: 'YOUTUBE', topic, status, scheduledFor, rawAssetPath: `https://x.test/drive-library/b/${file}-raw.mp4` } });
  const waiting = await item(brand.id, 'Teal Sapphire Oval Cut Up Close', 'PENDING_APPROVAL', 'f1');
  const booked = await item(brand.id, 'Something else entirely', 'APPROVED', 'f2', day(3));
  const posted = await item(brand.id, 'Teal Sapphire Oval Cut Up Close', 'PUBLISHED', 'f3');
  await prisma.publishLog.create({ data: { contentItemId: posted.id, platform: 'YOUTUBE', externalId: posted.id, url: 'https://x.test/p', publishedAt: day(-2) } });
  await item(brand.id, 'Teal Sapphire Oval Cut Up Close', 'REJECTED', 'f4');
  await item(other.id, 'Teal Sapphire Oval Cut Up Close', 'APPROVED', 'f1', day(3));
  for (const driveFileId of ['f1', 'f2']) await prisma.driveSourceClip.create({ data: { brandId: brand.id, driveFileId, fileName: `${driveFileId}.mp4`, contentHash: 'same-bytes' } });
  const twins = await brandTwins(brand.id, NOW);
  assert.deepEqual(twins[waiting.id]!.map((twin) => [twin.id, twin.reason, twin.state]), [[booked.id, 'FILE', 'BOOKED'], [posted.id, 'TITLE', 'POSTED']]);
  assert.equal(twins[booked.id], undefined);
});
