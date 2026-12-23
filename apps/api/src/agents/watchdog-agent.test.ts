import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../prisma/client.js';
import { dismissWatchdogIssue, findRepeats, plainFailure, quietAgents, watchAccount, watchdogView, type StatusReader } from './watchdog-agent.js';
import { refusalReason } from './engagement-agent.js';

// Local test database only. Nothing here talks to a social network.
const tag = `dog-${Date.now()}`;
const NOW = new Date('2026-12-23T08:00:00Z');
const day = (n: number) => new Date(NOW.getTime() + n * 86_400_000);
const connected: StatusReader = async () => ['YOUTUBE', 'INSTAGRAM', 'FACEBOOK'].map((platform) => ({ platform, status: 'CONNECTED' }));

async function business(name: string) {
  const account = await prisma.account.create({ data: { name, email: `${tag}-${name}@example.test`, passwordHash: 'not-a-real-hash' } });
  const brand = await prisma.brand.create({ data: { accountId: account.id, slug: `${tag}-${name}`, name, niche: 'gems', enabledPlatforms: '["YOUTUBE"]' } });
  return { account, brand };
}
type Extra = { status?: string; platform?: string; scheduledFor?: Date; copyOfId?: string; file?: string; sentAt?: Date };
async function video(brandId: string, topic: string, extra: Extra = {}) {
  const platform = extra.platform ?? 'YOUTUBE';
  const item = await prisma.contentItem.create({
    data: { brandId, platform, topic, status: extra.status ?? 'APPROVED', scheduledFor: extra.scheduledFor, copyOfId: extra.copyOfId, rawAssetPath: extra.file ? `https://x.test/drive-library/b/${extra.file}-raw.mp4` : null },
  });
  if (extra.sentAt) await prisma.publishLog.create({ data: { contentItemId: item.id, platform, externalId: item.id, url: 'https://x.test/p', publishedAt: extra.sentAt } });
  return item;
}
const open = (accountId: string) => prisma.watchdogIssue.findMany({ where: { accountId, resolvedAt: null }, orderBy: { kind: 'asc' } });

after(async () => {
  const ids = (await prisma.account.findMany({ where: { email: { startsWith: tag } }, select: { id: true } })).map((row) => row.id);
  const brand = { accountId: { in: ids } };
  await prisma.watchdogIssue.deleteMany({ where: { accountId: { in: ids } } });
  await prisma.notification.deleteMany({ where: { accountId: { in: ids } } });
  await prisma.agentRun.deleteMany({ where: { brand } });
  await prisma.engagementTask.deleteMany({ where: { brand } });
  await prisma.driveSourceClip.deleteMany({ where: { brand } });
  await prisma.activityLogEntry.deleteMany({ where: { contentItem: { brand } } });
  await prisma.publishLog.deleteMany({ where: { contentItem: { brand } } });
  await prisma.contentItem.deleteMany({ where: { brand } });
  await prisma.brand.deleteMany({ where: brand });
  await prisma.account.deleteMany({ where: { id: { in: ids } } });
  await prisma.$disconnect();
});

test('repeats: same title or same file on one social; other socials, copies and old posts are fine', () => {
  const base = { platform: 'YOUTUBE', contentHash: null, sent: true };
  const one = { ...base, rootId: 'a', title: '13.45 Carat Purple Sapphire', at: day(-4) };
  assert.equal(findRepeats([one, { ...one, platform: 'INSTAGRAM' }]).length, 0, 'the same card on two socials');
  assert.equal(findRepeats([one, { ...one, rootId: 'b', platform: 'INSTAGRAM' }]).length, 0, 'another social');
  assert.equal(findRepeats([one, { ...one, rootId: 'b', title: 'Teal Sapphire Oval', at: day(-2) }]).length, 0, 'another title');
  assert.equal(findRepeats([{ ...one, at: day(-40) }, { ...one, rootId: 'b' }]).length, 0, 'a fair re-run');
  assert.equal(findRepeats([{ ...one, contentHash: '' }, { ...one, rootId: 'b', title: 'Something else', contentHash: '' }]).length, 0, 'an empty fingerprint is not a match');
  const title = findRepeats([one, { ...one, rootId: 'b', title: '13.45 carat purple sapphire!', at: day(-2) }]);
  assert.equal(title.length, 1);
  assert.equal(title[0]!.sameFile, false);
  const file = findRepeats([{ ...one, contentHash: 'h' }, { ...one, rootId: 'b', title: 'New words', contentHash: 'h', at: day(2), sent: false }]);
  assert.deepEqual([file.length, file[0]!.sameFile, file[0]!.sent], [1, true, false]);
  const two = findRepeats(['YOUTUBE', 'FACEBOOK'].flatMap((platform) => [{ ...one, platform }, { ...one, platform, rootId: 'b', at: day(-2) }]));
  assert.deepEqual([two.length, two[0]!.platforms.length], [1, 2], 'one entry across socials');
});

test('words: a post that may be live is never described as simply failed', () => {
  assert.match(plainFailure('YOUTUBE', 'Posting was cut off part-way', 'It may already be on YOUTUBE.').title, /may already be on YouTube/);
  assert.match(plainFailure('INSTAGRAM', 'Uploaded, but needs attention', 'it has probably been posted anyway').title, /may already be on Instagram/);
  assert.match(plainFailure('YOUTUBE', 'Publish failed', '429 Quota exceeded').detail, /daily upload limit/);
  assert.match(plainFailure('YOUTUBE', null, null).title, /did not post/);
});

test('agents: quiet only after they have worked before, and not for one missed hour', () => {
  const hoursAgo = (n: number) => new Date(NOW.getTime() - n * 3_600_000);
  assert.deepEqual(quietAgents(new Map([['TIMING', hoursAgo(2)]]), NOW), []);
  assert.equal(quietAgents(new Map([['TIMING', hoursAgo(9)]]), NOW)[0]!.hours, 9);
  assert.deepEqual(quietAgents(new Map(), NOW), []);
});

test('comments: the real reason is kept', () => {
  const say = (data: unknown, error?: unknown) => refusalReason('YOUTUBE', { resultType: 'failed', error, data });
  assert.match(say({ message: '{"error":{"errors":[{"reason":"commentsDisabled"}]}}' }), /turned off/);
  assert.match(say({}, 'ACCESS_TOKEN_SCOPE_INSUFFICIENT'), /permission/);
  assert.equal(say({ message: 'Something odd happened' }), 'YouTube said: Something odd happened');
  assert.match(say(null), /gave no reason/);
});

test('one round: finds each kind, tells the owner once, and changes no video', async () => {
  const { account, brand } = await business('Gems');
  await video(brand.id, '13.45 Carat Purple Sapphire', { status: 'PUBLISHED', sentAt: day(-4), file: 'f1' });
  await video(brand.id, '13.45 Carat Purple Sapphire', { status: 'PUBLISHED', sentAt: day(-2), file: 'f2' });
  await video(brand.id, 'Teal Sapphire Oval Cut', { scheduledFor: day(2) });
  await video(brand.id, 'Teal Sapphire Oval Cut', { scheduledFor: day(5) });
  const cut = await video(brand.id, 'Two sapphires side by side', { status: 'FAILED' });
  await prisma.contentItem.update({ where: { id: cut.id }, data: { updatedAt: day(-1) } });
  await prisma.activityLogEntry.create({ data: { contentItemId: cut.id, role: 'Publishing', action: 'Posting was cut off part-way', detail: 'It may already be on YOUTUBE.' } });
  await video(brand.id, 'Overdue ruby', { scheduledFor: new Date(NOW.getTime() - 2 * 3_600_000) });
  await prisma.engagementTask.create({ data: { brandId: brand.id, kind: 'OUTREACH', platform: 'YOUTUBE', targetId: 'v1', targetText: 't', draft: 'd', status: 'FAILED', error: 'Comments are turned off on that video.', decidedAt: day(-1) } });
  const before = JSON.stringify(await prisma.contentItem.findMany({ where: { brandId: brand.id }, orderBy: { id: 'asc' } }));

  const first = await watchAccount(account.id, async () => [{ platform: 'YOUTUBE', status: 'FAILED' }], NOW);
  assert.deepEqual((await open(account.id)).map((issue) => issue.kind), ['COMMENT_FAILED', 'NOT_CONNECTED', 'POST_FAILED', 'POST_LATE', 'REPEAT_COMING', 'REPEAT_POSTED']);
  assert.equal(first.fresh, 6);
  const alerts = await prisma.notification.findMany({ where: { accountId: account.id } });
  assert.equal(alerts.length, 1, 'one message, not six');
  assert.match(alerts[0]!.title, /6 new things/);

  const second = await watchAccount(account.id, async () => [{ platform: 'YOUTUBE', status: 'FAILED' }], NOW);
  assert.equal(second.fresh, 0);
  assert.equal(await prisma.notification.count({ where: { accountId: account.id } }), 1);
  assert.equal(JSON.stringify(await prisma.contentItem.findMany({ where: { brandId: brand.id }, orderBy: { id: 'asc' } })), before, 'videos untouched');

  // Reconnected: that one closes by itself, the rest stay.
  const third = await watchAccount(account.id, connected, NOW);
  assert.equal(third.closed, 1);
  assert.equal((await open(account.id)).length, 5);
  // Lost again: told again.
  assert.equal((await watchAccount(account.id, async () => [], NOW)).fresh, 1);
});

test('a check that cannot run closes nothing', async () => {
  const { account, brand } = await business('Offline');
  await video(brand.id, 'Ruby in daylight', { scheduledFor: day(1) });
  await watchAccount(account.id, async () => [], NOW);
  const round = await watchAccount(account.id, async () => { throw new Error('down'); }, NOW);
  assert.deepEqual([round.closed, round.skipped], [0, ['NOT_CONNECTED']]);
  await watchAccount(account.id, null, NOW);
  assert.equal((await open(account.id)).length, 1);
});

test('hide: only the owner of the business can, and it stays hidden while the problem lasts', async () => {
  const mine = await business('Mine');
  const other = await business('Other');
  await video(mine.brand.id, 'Emerald close up', { scheduledFor: day(1) });
  await watchAccount(mine.account.id, async () => [], NOW);
  const [issue] = (await watchdogView(mine.account.id)).issues;
  assert.equal((await watchdogView(other.account.id)).issues.length, 0);
  assert.equal(await dismissWatchdogIssue(other.account.id, issue!.id), false);
  assert.equal(await dismissWatchdogIssue(mine.account.id, issue!.id), true);
  await watchAccount(mine.account.id, async () => [], NOW);
  assert.equal((await watchdogView(mine.account.id)).issues.length, 0);
});
