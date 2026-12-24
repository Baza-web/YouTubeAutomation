import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../prisma/client.js';
import { lookUp, markReturned, readReplies, readYoutubeThread, storeLook } from './comment-payoff.js';
import { commentPayoff, lessonLines, summarisePayoff, type PayoffRow } from './comment-lessons.js';

// Local test database only; the platforms are stand-ins, so nothing is read or posted anywhere.
const tag = `payoff-${Date.now()}`;
delete process.env.COMPOSIO_API_KEY;
delete process.env.ANTHROPIC_API_KEY;

after(async () => {
  await prisma.engagementTask.deleteMany({ where: { brand: { slug: { startsWith: tag } } } });
  await prisma.brand.deleteMany({ where: { slug: { startsWith: tag } } });
  await prisma.account.deleteMany({ where: { name: tag } });
  await prisma.$disconnect();
});

const now = new Date('2026-12-24T12:00:00Z');
const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000);
const outreach = { kind: 'OUTREACH', postedId: 'T1', targetId: 'vid', channelId: 'UCcreator', decidedAt: daysAgo(3) };
const reply = { kind: 'REPLY', postedId: 'T9.ours', targetId: 'T9', channelId: null, decidedAt: daysAgo(3) };
const said = (id: string, channel: string, text: string, at: string, likes = 0) => ({
  id,
  snippet: { authorDisplayName: `@${channel}`, authorChannelId: { value: channel }, textOriginal: text, publishedAt: at, likeCount: likes },
});

test('a comment on another channel: likes, answers without our own, and the creator', () => {
  const look = readYoutubeThread(
    {
      id: 'T1',
      snippet: { totalReplyCount: 3, topLevelComment: { id: 'T1', snippet: { likeCount: 4, authorChannelId: { value: 'UCus' } } } },
      replies: { comments: [said('a', 'UCcreator', 'Great question!', '2026-12-22T10:00:00Z'), said('b', 'UCus', 'Thanks', '2026-12-22T11:00:00Z'), said('c', 'UCfan', 'Same here', '2026-12-22T12:00:00Z')] },
    },
    outreach,
  );
  assert.deepEqual(look, { likes: 4, replies: 2, creator: true, replyAuthor: '@UCcreator', replyText: 'Great question!' });
  assert.equal(readYoutubeThread(undefined, outreach), 'missing');
});

test('a reply under our own video counts only what came after it', () => {
  const thread = (total: number) => ({
    snippet: { totalReplyCount: total, topLevelComment: { snippet: {} } },
    replies: { comments: [said('T9.x', 'UCearly', 'first', '2026-12-20T10:00:00Z'), said('T9.ours', 'UCus', 'hi', '2026-12-21T10:00:00Z', 2), said('T9.y', 'UCann', 'Thank you!', '2026-12-21T11:00:00Z')] },
  });
  assert.deepEqual(readYoutubeThread(thread(3), reply), { likes: 2, replies: 1, creator: false, replyAuthor: '@UCann', replyText: 'Thank you!' });
  // Ours is not among the ones sent: gone only when YouTube sent them all.
  const other = { ...reply, postedId: 'T9.none' };
  assert.equal(readYoutubeThread(thread(3), other), 'missing');
  assert.notEqual(readYoutubeThread(thread(9), other), 'missing');
});

test('Instagram and Facebook replies', () => {
  const task = { ...reply, postedId: 'r1' };
  assert.deepEqual(
    readReplies(
      [
        { id: 'r1', username: 'gemshop', timestamp: '2026-12-21T10:00:00Z', like_count: 1 },
        { id: 'r2', username: 'ann', text: 'Will do', timestamp: '2026-12-21T12:00:00Z' },
        { id: 'r3', username: 'gemshop', text: 'ok', timestamp: '2026-12-21T13:00:00Z' },
      ],
      task,
    ),
    { likes: 1, replies: 1, creator: false, replyAuthor: 'ann', replyText: 'Will do' },
  );
  assert.equal(readReplies([], task), 'missing');
});

test('a failed or odd answer is never taken for a removed comment', async () => {
  const tasks = [{ ...outreach, id: 'x' }];
  const session = (answer: unknown) => ({ execute: async () => answer }) as never;
  assert.equal((await lookUp('YOUTUBE', session({ resultType: 'error', data: { items: [] } }), tasks, null)).size, 0);
  assert.equal((await lookUp('YOUTUBE', session({ data: { message: 'quota' } }), tasks, null)).size, 0);
  assert.equal((await lookUp('YOUTUBE', session({ data: { items: [] } }), tasks, null)).get('x'), 'missing');
});

const row = (over: Partial<PayoffRow>): PayoffRow => ({
  kind: 'OUTREACH', platform: 'YOUTUBE', draft: 'Nice cut.', decidedAt: daysAgo(4), payoffLikes: 0, payoffReplies: 0, payoffCreator: false, payoffReturned: false, payoffMisses: 0, payoffCheckedAt: now, ...over,
});

test('lessons and the question comparison wait for enough results; many removals pause outreach', () => {
  assert.deepEqual(lessonLines([row({ payoffReplies: 1 })], now), []);
  const mixed = [...Array.from({ length: 6 }, (_, i) => row({ draft: `How did you set it ${i}?`, payoffReplies: i < 3 ? 1 : 0 })), ...Array.from({ length: 6 }, () => row({}))];
  assert.match(lessonLines(mixed, now).join('\n'), /ask a question were answered 3 of 6 times; ones that do not, 0 of 6/);
  assert.equal(summarisePayoff(mixed.slice(1), now).questions, null);
  assert.equal(summarisePayoff(mixed, now).outreachPaused, false);
  const removed = [...Array.from({ length: 3 }, () => row({ payoffMisses: 2 })), ...Array.from({ length: 3 }, () => row({}))];
  assert.equal(summarisePayoff(removed, now).outreachPaused, true);
  // One missed look is not a removal.
  assert.equal(summarisePayoff(removed.map((entry) => ({ ...entry, payoffMisses: 1 })), now).gone, 0);
});

test('stores what came back, marks people who return, and stays inside the brand', async () => {
  const account = await prisma.account.create({ data: { name: tag, email: `${tag}@example.test`, passwordHash: 'not-a-real-hash' } });
  const make = (slug: string) => prisma.brand.create({ data: { slug: `${tag}-${slug}`, name: slug, niche: 'gems', accountId: account.id, contentMode: 'DRIVE_LIBRARY', enabledPlatforms: '["YOUTUBE"]' } });
  const [one, two] = [await make('one'), await make('two')];
  const task = (brandId: string, over: object) =>
    prisma.engagementTask.create({ data: { brandId, kind: 'REPLY', platform: 'INSTAGRAM', targetId: 'c1', targetAuthor: 'ann', targetText: 'Lovely', postId: 'p1', draft: 'Thank you Ann', status: 'POSTED', postedId: 'r1', decidedAt: daysAgo(3), createdAt: daysAgo(4), ...over } });
  const first = await task(one.id, {});
  await storeLook(first.id, { likes: 1, replies: 1, creator: false, replyAuthor: 'ann', replyText: 'Welcome' }, now);
  await storeLook(first.id, 'missing', now);
  // Same post again, or on another brand: not a return.
  await task(one.id, { targetId: 'c2', postId: 'p1', status: 'DRAFT', postedId: null, decidedAt: null, createdAt: daysAgo(2) });
  await task(two.id, { targetId: 'c3', postId: 'p9', status: 'DRAFT', postedId: null, decidedAt: null, createdAt: daysAgo(2) });
  assert.equal(await markReturned(one.id, now), 0);
  await task(one.id, { targetId: 'c4', postId: 'p2', status: 'DRAFT', postedId: null, decidedAt: null, createdAt: daysAgo(1) });
  assert.equal(await markReturned(one.id, now), 1);
  const { summary, best } = await commentPayoff(one.id, now);
  assert.deepEqual([summary.checked, summary.answered, summary.returned, summary.gone], [1, 1, 1, 0]);
  assert.equal(best[0]!.payoffReplyText, 'Welcome');
  assert.equal((await commentPayoff(two.id, now)).summary.checked, 0);
});
