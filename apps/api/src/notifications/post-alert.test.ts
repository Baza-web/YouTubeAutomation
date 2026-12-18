import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../prisma/client.js';
import { alertScheduledPost, alertText, describePlaces, listAlerts, markAlertsRead } from './post-alert.js';

// Runs against a local test database only (DATABASE_URL); nothing here
// posts anywhere — the "sent" posts are PublishLog rows written by hand.

const tag = `alert-${Date.now()}`;

async function makeBrand(name: string) {
  const account = await prisma.account.create({
    data: { name: `${name} business`, email: `${tag}-${name}@example.test`, passwordHash: 'not-a-real-hash' },
  });
  const brand = await prisma.brand.create({
    data: { accountId: account.id, slug: `${tag}-${name}`.toLowerCase(), name, niche: 'test', enabledPlatforms: '["INSTAGRAM"]' },
  });
  return { account, brand };
}

async function makeItem(brandId: string, status: string, platform = 'INSTAGRAM') {
  return prisma.contentItem.create({
    data: { brandId, platform, topic: 'Blue sapphire ring in sunlight', status, assetPath: 'https://example.test/v.mp4' },
  });
}

async function sent(contentItemId: string, platform: string, placement: string | null, at = new Date()) {
  await prisma.publishLog.create({
    data: { contentItemId, platform, placement, externalId: `${platform}-${Math.random()}`, url: `https://example.test/${platform}`, publishedAt: at },
  });
}

after(async () => {
  const accounts = await prisma.account.findMany({ where: { email: { startsWith: tag } }, select: { id: true } });
  const ids = accounts.map((a) => a.id);
  await prisma.notification.deleteMany({ where: { accountId: { in: ids } } });
  await prisma.publishLog.deleteMany({ where: { contentItem: { brand: { accountId: { in: ids } } } } });
  await prisma.contentItem.deleteMany({ where: { brand: { accountId: { in: ids } } } });
  await prisma.brand.deleteMany({ where: { accountId: { in: ids } } });
  await prisma.account.deleteMany({ where: { id: { in: ids } } });
  await prisma.$disconnect();
});

test('words: places read naturally', () => {
  assert.equal(describePlaces([{ platform: 'YOUTUBE', placement: null }]), 'YouTube');
  assert.equal(
    describePlaces([
      { platform: 'INSTAGRAM', placement: 'REEL' },
      { platform: 'INSTAGRAM', placement: 'STORY' },
      { platform: 'INSTAGRAM', placement: 'STORY' },
    ]),
    'Instagram Reel and Instagram Story',
  );
  const partly = alertText({ brandName: 'Silver Boutique', topic: 'Ring', kind: 'PARTLY_POSTED', places: [{ platform: 'FACEBOOK', placement: 'REEL' }] });
  assert.match(partly.title, /^Silver Boutique — partly posted \(Facebook Reel\)$/);
});

test('a scheduled post that went out leaves exactly one alert, even if told twice', async () => {
  const { account, brand } = await makeBrand('Silver');
  const item = await makeItem(brand.id, 'PUBLISHED');
  const since = new Date(Date.now() - 1000);
  await sent(item.id, 'INSTAGRAM', 'REEL');
  await sent(item.id, 'INSTAGRAM', 'STORY');

  assert.equal(await alertScheduledPost(item.id, since), 'POSTED');
  assert.equal(await alertScheduledPost(item.id, since), 'POSTED');

  const rows = await prisma.notification.findMany({ where: { contentItemId: item.id } });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.accountId, account.id);
  assert.equal(rows[0]!.title, 'Silver — posted to Instagram Reel and Instagram Story');
  assert.equal(rows[0]!.url, 'https://example.test/INSTAGRAM');
});

test('nothing went out in this run (held, failed, or sent earlier): no alert', async () => {
  const { brand } = await makeBrand('Quiet');
  const held = await makeItem(brand.id, 'APPROVED', 'YOUTUBE');
  assert.equal(await alertScheduledPost(held.id, new Date()), null);

  const earlier = await makeItem(brand.id, 'PUBLISHED');
  await sent(earlier.id, 'INSTAGRAM', 'REEL', new Date(Date.now() - 3_600_000));
  assert.equal(await alertScheduledPost(earlier.id, new Date(Date.now() - 1000)), null);

  assert.equal(await prisma.notification.count({ where: { brandId: brand.id } }), 0);
});

test('some places went out and some failed: a "partly posted" alert', async () => {
  const { brand } = await makeBrand('Gem');
  const item = await makeItem(brand.id, 'FAILED', 'FACEBOOK');
  const since = new Date(Date.now() - 1000);
  await sent(item.id, 'FACEBOOK', 'REEL');
  assert.equal(await alertScheduledPost(item.id, since), 'PARTLY_POSTED');
  const row = await prisma.notification.findFirstOrThrow({ where: { contentItemId: item.id } });
  assert.match(row.body, /did not go through/);
});

test('each business sees only its own alerts; reading clears the count', async () => {
  const a = await makeBrand('Alpha');
  const b = await makeBrand('Beta');
  const since = new Date(Date.now() - 1000);
  for (const side of [a, b]) {
    const item = await makeItem(side.brand.id, 'PUBLISHED', 'YOUTUBE');
    await sent(item.id, 'YOUTUBE', null);
    await alertScheduledPost(item.id, since);
  }
  const listA = await listAlerts(a.account.id);
  assert.equal(listA.unread, 1);
  assert.equal(listA.items.length, 1);
  assert.equal(listA.items[0]!.brandSlug, a.brand.slug);
  assert.ok(listA.items.every((item) => item.title.startsWith('Alpha')));

  await markAlertsRead(a.account.id);
  assert.equal((await listAlerts(a.account.id)).unread, 0);
  assert.equal((await listAlerts(b.account.id)).unread, 1, "reading one business's bell leaves the other alone");
});
