import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../prisma/client.js';
import { REJECTED_BACKLOG_BEFORE, removePostedDriveVideos, storedDriveVideoPath, type StoredFile } from './posted-video-cleanup.js';

// Local test database only; the file store is a fake.
const HOST = 'https://store123.public.blob.vercel-storage.com';
const NOW = new Date('2027-02-01T00:00:00Z');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000);
const run = Date.now();
let counter = 0;
const brandIds: string[] = [];
let accountId = '';

before(async () => {
  assert.ok(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? ''), 'only runs against a local database');
  accountId = (await prisma.account.create({ data: { name: 'Cleanup', email: `cleanup-${run}@test.local`, passwordHash: 'x' } })).id;
});

after(async () => {
  const items = { contentItem: { brandId: { in: brandIds } } };
  await prisma.activityLogEntry.deleteMany({ where: items });
  await prisma.publishLog.deleteMany({ where: items });
  await prisma.adAssetRef.deleteMany({ where: { brandId: { in: brandIds } } });
  await prisma.contentItem.deleteMany({ where: { brandId: { in: brandIds } } });
  await prisma.brand.deleteMany({ where: { id: { in: brandIds } } });
  await prisma.account.delete({ where: { id: accountId } });
  await prisma.$disconnect();
});

async function brand(contentMode = 'DRIVE_LIBRARY') {
  const slug = `cleanup-${run}-${++counter}`;
  const row = await prisma.brand.create({ data: { slug, name: slug, niche: 'gems', renderStyle: 'x', accountId, contentMode, enabledPlatforms: 'INSTAGRAM' } });
  brandIds.push(row.id);
  return row;
}

type Extra = { updatedAt?: Date; status?: string; posted?: number[]; clip?: string; raw?: boolean; asset?: string };
async function item(owner: { id: string; slug: string }, extra: Extra = {}) {
  const clip = extra.clip ?? `driveFile${run}x${++counter}`;
  const base = `${HOST}/drive-library/${owner.slug}/${clip}`;
  return prisma.contentItem.create({
    data: {
      brandId: owner.id,
      platform: 'INSTAGRAM',
      topic: 't',
      ...(extra.updatedAt ? { updatedAt: extra.updatedAt } : {}),
      caption: 'kept [GB1111]',
      status: extra.status ?? 'PUBLISHED',
      assetPath: extra.asset ?? `${base}.mp4`,
      rawAssetPath: extra.raw === false ? null : `${base}-raw.mp4`,
      publishLogs: { create: (extra.posted ?? [31]).map((days) => ({ platform: 'INSTAGRAM', externalId: 'e', url: 'https://x', publishedAt: daysAgo(days) })) },
    },
  });
}

function store(urls: (string | null)[], uploadedAt = daysAgo(40)) {
  const files = new Map<string, StoredFile>(urls.filter((url): url is string => !!url).map((url) => [url, { url, uploadedAt, size: 10 }]));
  return {
    files,
    list: async (prefix: string) => [...files.values()].filter((file) => file.url.startsWith(`${HOST}/${prefix}`)),
    remove: async (gone: string[]) => gone.forEach((url) => files.delete(url)),
  };
}
const paths = (row: { assetPath: string | null; rawAssetPath: string | null }) => [row.assetPath, row.rawAssetPath];
const again = (id: string) => prisma.contentItem.findUniqueOrThrow({ where: { id } });

test('31 days after posting the files go, the record and Drive link stay', async () => {
  const owner = await brand();
  const row = await item(owner);
  const edit = `${HOST}/drive-library/${owner.slug}/${row.id}-edit-1.mp4`;
  const other = `${HOST}/drive-library/${owner.slug}/somethingelse-raw.mp4`;
  const files = store([...paths(row), edit, other]);
  const result = await removePostedDriveVideos(5000, { store: files, now: NOW, brandId: owner.id });
  assert.deepEqual([result.removed, result.files, result.bytes, result.failed], [1, 3, 30, 0]);
  assert.deepEqual([...files.files.keys()], [other]);
  const now = await again(row.id);
  assert.equal(now.assetPath, null);
  assert.equal(now.rawAssetPath, row.rawAssetPath);
  assert.equal(now.caption, row.caption);
  assert.equal(now.updatedAt.getTime(), row.updatedAt.getTime());
  assert.equal((await removePostedDriveVideos(5000, { store: files, now: NOW, brandId: owner.id })).removed, 0);
});

test('Auto Post videos follow the same rule', async () => {
  const owner = await brand('DRIVE_AUTO_POST');
  const row = await item(owner);
  assert.equal((await removePostedDriveVideos(5000, { store: store(paths(row)), now: NOW, brandId: owner.id })).removed, 1);
});

test('kept: AI Studio, under 30 days, a newer second post, and every status but posted', async () => {
  const ai = await brand('AUTOMATED');
  const human = await brand();
  const rows = [
    await item(ai),
    await item(human, { raw: false }),
    await item(human, { posted: [29] }),
    await item(human, { posted: [45, 3] }),
    await item(human, { posted: [] }),
    ...(await Promise.all(['PENDING_APPROVAL', 'APPROVED', 'FAILED', 'REJECTED'].map((status) => item(human, { status, updatedAt: daysAgo(5) })))),
  ];
  const files = store(rows.flatMap(paths));
  const before = files.files.size;
  for (const id of [ai.id, human.id]) assert.equal((await removePostedDriveVideos(5000, { store: files, now: NOW, brandId: id })).removed, 0);
  assert.equal(files.files.size, before);
});

test('kept while a copy for another social is waiting, or an ad uses the file', async () => {
  const owner = await brand();
  const first = await item(owner);
  const copy = await item(owner, { clip: first.rawAssetPath!.split('/').pop()!.replace('-raw.mp4', ''), status: 'APPROVED', posted: [] });
  const advertised = await item(owner);
  await prisma.adAssetRef.create({
    data: { brandId: owner.id, sourceType: 'MEDIA_LIBRARY', sourceRef: advertised.id, sourceUrl: advertised.assetPath, name: 'ad', mediaType: 'VIDEO', createdBy: 'test' },
  });
  const files = store([...paths(first), ...paths(advertised)]);
  const result = await removePostedDriveVideos(5000, { store: files, now: NOW, brandId: owner.id });
  assert.deepEqual([result.removed, result.kept], [0, 2]);
  assert.equal(files.files.size, 4);
  await prisma.contentItem.update({ where: { id: copy.id }, data: { status: 'REJECTED' } });
  assert.equal((await removePostedDriveVideos(5000, { store: files, now: NOW, brandId: owner.id })).removed, 1);
  assert.equal((await again(copy.id)).assetPath, null);
});

test('kept when the same clip was loaded again recently; a failed delete is tried again', async () => {
  const owner = await brand();
  const row = await item(owner);
  assert.equal((await removePostedDriveVideos(5000, { store: store(paths(row), daysAgo(2)), now: NOW, brandId: owner.id })).kept, 1);
  const files = store(paths(row));
  const broken = { ...files, remove: async () => Promise.reject(new Error('down')) };
  assert.equal((await removePostedDriveVideos(5000, { store: broken, now: NOW, brandId: owner.id })).failed, 1);
  assert.equal((await again(row.id)).assetPath, row.assetPath);
  assert.equal((await removePostedDriveVideos(5000, { store: files, now: NOW, brandId: owner.id })).removed, 1);
});

test('rejected: gone after 30 days, kept before; the record stays rejected with its Drive link', async () => {
  const owner = await brand();
  const old = await item(owner, { status: 'REJECTED', posted: [], updatedAt: daysAgo(31) });
  const recent = await item(owner, { status: 'REJECTED', posted: [], updatedAt: daysAgo(29) });
  const ai = await brand('AUTOMATED');
  const aiRow = await item(ai, { status: 'REJECTED', posted: [], updatedAt: daysAgo(60) });
  const first = await item(owner, { status: 'REJECTED', posted: [], raw: false, updatedAt: daysAgo(40) });
  const files = store([...paths(old), ...paths(first), ...paths(recent), ...paths(aiRow)]);
  for (const id of [owner.id, ai.id]) await removePostedDriveVideos(5000, { store: files, now: NOW, brandId: id });
  assert.deepEqual([...files.files.keys()].sort(), [...paths(recent), ...paths(aiRow)].sort());
  const now = await again(old.id);
  assert.deepEqual([now.status, now.assetPath, now.rawAssetPath, now.updatedAt.getTime()], ['REJECTED', null, old.rawAssetPath, old.updatedAt.getTime()]);
});

test('everything rejected before the owner asked goes at once, unless the video is still used', async () => {
  const owner = await brand();
  const today = new Date('2026-12-23T08:00:00Z');
  const before = new Date('2026-12-20T09:00:00Z');
  const reject = { status: 'REJECTED', posted: [], updatedAt: before };
  const gone = await item(owner, reject);
  const twin = await item(owner, { ...reject, clip: gone.rawAssetPath!.split('/').pop()!.replace('-raw.mp4', '') });
  const later = await item(owner, { ...reject, updatedAt: REJECTED_BACKLOG_BEFORE });
  const used = await item(owner, reject);
  const live = await prisma.contentItem.create({
    data: { brandId: owner.id, platform: 'FACEBOOK', topic: 't', caption: 'c', status: 'PUBLISHED', assetPath: used.assetPath, rawAssetPath: used.rawAssetPath, publishLogs: { create: [{ platform: 'FACEBOOK', externalId: 'e', url: 'https://x', publishedAt: before }] } },
  });
  const files = store([...paths(gone), ...paths(later), ...paths(used)], new Date('2026-12-19T00:00:00Z'));
  const result = await removePostedDriveVideos(5000, { store: files, now: today, brandId: owner.id });
  assert.deepEqual([...files.files.keys()].sort(), [...paths(later), ...paths(used)].sort());
  assert.deepEqual([result.removed, result.files, result.kept, result.failed], [1, 2, 1, 0]);
  assert.equal((await again(twin.id)).assetPath, null);
  assert.equal((await again(live.id)).assetPath, live.assetPath);
});

test('only files in the Drive video folder of our own store count', () => {
  assert.equal(storedDriveVideoPath(`${HOST}/drive-library/a/b-raw.mp4`), 'drive-library/a/b-raw.mp4');
  for (const bad of [null, '/tmp/x.mp4', 'https://drive.google.com/file/d/1', `${HOST}/covers/a.jpg`, 'https://evil.com/drive-library/a.mp4']) {
    assert.equal(storedDriveVideoPath(bad), null);
  }
});
