import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../prisma/client.js';
import { differenceHash, findDuplicateGroups, type OurVideo, type PlatformPost } from './duplicate-watch.js';
import { runDuplicateWatch } from './duplicate-watch.service.js';

const at = (hhmm: string) => new Date(`2026-12-17T${hhmm}:00Z`);
const video = (over: Partial<OurVideo> = {}): OurVideo => ({
  contentItemId: 'item-1',
  topic: '5.05 Carat Yellow Sapphire in Sunlight',
  caption: 'Golden fire in natural light ✨ Would you wear this one? #sapphire',
  placements: [],
  dueAt: at('10:30'),
  sentIds: [],
  ...over,
});
const post = (id: string, hhmm: string, over: Partial<PlatformPost> = {}): PlatformPost => ({
  id,
  postedAt: at(hhmm),
  kind: 'VIDEO',
  text: '5.05 Carat Yellow Sapphire in Sunlight',
  permalink: `https://example.test/${id}`,
  ...over,
});

test('the same YouTube title posted 4 times: the recorded copy stays, the other 3 go', () => {
  const posts = [post('a', '10:31'), post('b', '10:36'), post('c', '10:41'), post('d', '11:05'), post('other', '10:50', { text: 'Ruby ring' })];
  const groups = findDuplicateGroups(posts, [video({ sentIds: ['d'] })]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].keep.id, 'd');
  assert.deepEqual(groups[0].extras.map((p) => p.id).sort(), ['a', 'b', 'c']);
});

test('without a recorded copy the first one stays', () => {
  const groups = findDuplicateGroups([post('b', '10:36'), post('a', '10:31')], [video()]);
  assert.equal(groups[0].keep.id, 'a');
});

test('posts that are not ours, or a single copy, or the same title days apart are left alone', () => {
  assert.equal(findDuplicateGroups([post('x', '10:31', { text: 'Somebody else' }), post('y', '10:40', { text: 'Somebody else' })], [video()]).length, 0);
  assert.equal(findDuplicateGroups([post('a', '10:31')], [video()]).length, 0);
  const apart = [post('a', '10:31'), { ...post('b', '10:31'), postedAt: new Date('2026-12-18T15:00:00Z') }];
  assert.equal(findDuplicateGroups(apart, [video()]).length, 0);
});

test('Instagram captions match on the caption we sent, per kind (a Reel and a Post are not copies of each other)', () => {
  const caption = 'Golden fire in natural light ✨ Would you wear this one? #sapphire';
  const posts = [post('r1', '10:31', { kind: 'REEL', text: caption }), post('r2', '10:36', { kind: 'REEL', text: caption }), post('p1', '10:40', { kind: 'POST', text: caption })];
  const groups = findDuplicateGroups(posts, [video()]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].kind, 'REEL');
  assert.deepEqual(groups[0].extras.map((p) => p.id), ['r2']);
});

test('Stories: same picture inside the window our Story was due → extras; a different picture stays', () => {
  const same = 0b1011_0110_1100_0011n << 20n;
  const nearlySame = same ^ 0b101n;
  const different = ~same & ((1n << 64n) - 1n);
  const posts = [
    post('s1', '10:31', { kind: 'STORY', text: null, fingerprint: same }),
    post('s2', '10:36', { kind: 'STORY', text: null, fingerprint: nearlySame }),
    post('s3', '10:41', { kind: 'STORY', text: null, fingerprint: same }),
    post('team', '10:45', { kind: 'STORY', text: null, fingerprint: different }),
  ];
  const groups = findDuplicateGroups(posts, [video({ placements: ['STORY'], sentIds: ['s3'] })]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].keep.id, 's3');
  assert.deepEqual(groups[0].extras.map((p) => p.id), ['s1', 's2']);
  // No Story of ours due around then → nothing is touched.
  assert.equal(findDuplicateGroups(posts, [video({ placements: ['REEL'] })]).length, 0);
  assert.equal(findDuplicateGroups(posts, [video({ placements: ['STORY'], dueAt: at('18:30') })]).length, 0);
});

test('copies our app recorded on purpose (Facebook Post + Reel of one video) are never extras', () => {
  const text = 'Two little pendants I could not stop looking at';
  const posts = [post('fb-post', '13:30', { kind: 'REEL', text }), post('fb-reel', '13:30', { kind: 'REEL', text })];
  const ours = [video({ caption: text, placements: ['POST', 'REEL'], sentIds: ['fb-post', 'fb-reel'] })];
  assert.equal(findDuplicateGroups(posts, ours).length, 0);
  // A third, unrecorded copy is still found.
  const third = [...posts, post('fb-extra', '13:35', { kind: 'REEL', text })];
  const groups = findDuplicateGroups(third, ours);
  assert.deepEqual(groups.map((g) => g.extras.map((p) => p.id)), [['fb-extra']]);
});

test('difference hash: a 9x8 gradient gives all ones, a flat picture all zeros', () => {
  const ramp = new Uint8Array(72).map((_, i) => 255 - (i % 9) * 20);
  assert.equal(differenceHash(ramp), (1n << 64n) - 1n);
  assert.equal(differenceHash(new Uint8Array(72).fill(9)), 0n);
  assert.equal(differenceHash(new Uint8Array(10)), null);
});

test('the agent deletes extras once, tells the card, and reports by hand what the platform refuses', async () => {
  const slug = `dupe-test-${Date.now()}`;
  const account = await prisma.account.create({ data: { name: slug, email: `${slug}@example.com`, passwordHash: 'not-a-real-hash' } });
  const brand = await prisma.brand.create({ data: { slug, name: 'Dupe test', niche: 'gems', accountId: account.id, enabledPlatforms: JSON.stringify(['YOUTUBE', 'INSTAGRAM']) } as any });
  const item = await prisma.contentItem.create({
    data: { brandId: brand.id, platform: 'YOUTUBE', topic: '5.05 Carat Yellow Sapphire in Sunlight', status: 'PUBLISHED', scheduledFor: new Date(Date.now() - 30 * 60 * 1000) } as any,
  });
  const igItem = await prisma.contentItem.create({
    data: { brandId: brand.id, platform: 'INSTAGRAM', topic: '5.05 Carat Yellow Sapphire in Sunlight', status: 'FAILED', placements: '["REEL"]', scheduledFor: new Date(Date.now() - 30 * 60 * 1000) } as any,
  });
  await prisma.publishLog.create({ data: { contentItemId: item.id, platform: 'YOUTUBE', externalId: 'yt-kept', url: 'https://youtube.com/watch?v=yt-kept' } });
  const now = Date.now();
  const deleted: string[] = [];
  const ytPosts = [`yt-1-${slug}`, 'yt-kept', `yt-2-${slug}`].map((id, i) => ({ ...post(id, '10:00'), postedAt: new Date(now - (20 - i) * 60_000) }));
  const igPosts = [`ig-1-${slug}`, `ig-2-${slug}`].map((id, i) => ({ ...post(id, '10:00', { kind: 'REEL' as const }), postedAt: new Date(now - (20 - i) * 60_000) }));
  const clientFor = async (_b: string, platform: string) =>
    platform === 'YOUTUBE'
      ? { list: async () => ytPosts.filter((p) => !deleted.includes(p.id)), remove: async (p: PlatformPost) => (deleted.push(p.id), { removed: true }) }
      : { list: async () => igPosts, remove: async () => ({ removed: false, why: 'not allowed' }) };

  const dry = await runDuplicateWatch({ apply: false, brandSlugs: [slug], clientFor });
  assert.equal(deleted.length, 0, 'a check deletes nothing');
  assert.deepEqual(dry.find((r) => r.platform === 'YOUTUBE')!.groups[0].extras.map((e) => e.outcome), ['would remove', 'would remove']);

  await runDuplicateWatch({ apply: true, brandSlugs: [slug], clientFor });
  assert.deepEqual(deleted.sort(), [`yt-1-${slug}`, `yt-2-${slug}`]);
  const notes = await prisma.activityLogEntry.findMany({ where: { contentItemId: { in: [item.id, igItem.id] } } });
  assert.ok(notes.some((n) => n.contentItemId === item.id && n.action === 'Removed 2 extra copies on YouTube'));
  assert.ok(notes.some((n) => n.contentItemId === igItem.id && /1 extra copy on Instagram Reels — please delete by hand/.test(n.action)));

  // Next run: nothing new is deleted or reported twice.
  await runDuplicateWatch({ apply: true, brandSlugs: [slug], clientFor });
  assert.equal(deleted.length, 2);
  assert.equal(await prisma.activityLogEntry.count({ where: { contentItemId: { in: [item.id, igItem.id] } } }), notes.length);
});
