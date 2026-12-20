import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../prisma/client.js';
import {
  cleanDraft,
  facebookComments,
  instagramComments,
  parseDrafts,
  parsePostLink,
  postEngagementTask,
  searchWordsFrom,
  settleEngagementTask,
  youtubeComments,
  youtubeSearchVideos,
  EngagementRefusedError,
} from './engagement-agent.js';

// Local test database only. No platform and no Claude call is reached:
// the keys are removed, so nothing can be posted anywhere.

const tag = `engage-${Date.now()}`;
delete process.env.COMPOSIO_API_KEY;
delete process.env.ANTHROPIC_API_KEY;

after(async () => {
  await prisma.engagementTask.deleteMany({ where: { brand: { slug: { startsWith: tag } } } });
  await prisma.brand.deleteMany({ where: { slug: { startsWith: tag } } });
  await prisma.account.deleteMany({ where: { name: tag } });
  await prisma.$disconnect();
});

test('reads only unanswered comments from other people on our own posts', () => {
  const yt = youtubeComments(
    {
      items: [
        { snippet: { channelId: 'UCours', topLevelComment: { id: 'c1', snippet: { textOriginal: 'Is this real sapphire?', authorDisplayName: 'Ann', authorChannelId: { value: 'UCann' } } } } },
        { snippet: { channelId: 'UCours', topLevelComment: { id: 'c2', snippet: { textOriginal: 'Thanks all!', authorChannelId: { value: 'UCours' } } } } },
        {
          snippet: { channelId: 'UCours', topLevelComment: { id: 'c3', snippet: { textOriginal: 'Lovely', authorChannelId: { value: 'UCbob' } } } },
          replies: { comments: [{ snippet: { authorChannelId: { value: 'UCours' } } }] },
        },
      ],
    },
    'vid1',
    'Blue sapphire ring',
  );
  assert.deepEqual(yt.map((comment) => comment.targetId), ['c1']);
  assert.match(yt[0]!.url!, /watch\?v=vid1&lc=c1/);

  const ig = instagramComments(
    {
      data: [
        { id: 'i1', text: 'Price?', username: 'shopper' },
        { id: 'i2', text: 'Thank you!', username: 'MaisonDor' },
        { id: 'i3', text: 'Wow', username: 'fan', replies: { data: [{ username: 'maisondor' }] } },
        { id: 'i4', text: 'reply', username: 'x', parent_id: 'i1' },
      ],
    },
    'maisondor',
    'm1',
    null,
    null,
  );
  assert.deepEqual(ig.map((comment) => comment.targetId), ['i1']);

  const fb = facebookComments(
    { data: [{ id: 'f1', message: 'Beautiful', from: { id: 'u1', name: 'Kim' } }, { id: 'f2', message: 'Thanks', from: { id: 'page1' } }] },
    'page1',
    'v1',
    null,
    null,
  );
  assert.deepEqual(fb.map((comment) => comment.targetId), ['f1']);
});

test('related videos skip our own channel and duplicates', () => {
  const videos = youtubeSearchVideos(
    {
      items: [
        { id: { videoId: 'a' }, snippet: { channelId: 'UCother', channelTitle: 'Gem Lab', title: 'Ceylon sapphire &amp; cut' } },
        { id: { videoId: 'a' }, snippet: { channelId: 'UCother', title: 'dup' } },
        { id: { videoId: 'b' }, snippet: { channelId: 'UCours', title: 'ours' } },
      ],
    },
    'UCours',
  );
  assert.equal(videos.length, 1);
  assert.equal(videos[0]!.title, 'Ceylon sapphire & cut');
  assert.equal(searchWordsFrom('High Sapphire , Ring , Pendant and Jewelry Only'), 'sapphire ring pendant jewelry');
});

test('drafts lose links and hashtags, keep within length, and only answer the ids asked about', () => {
  assert.equal(cleanDraft('Thank you! Visit https://shop.example #gems', 300), 'Thank you! Visit');
  assert.equal(cleanDraft('SO PRETTY', 300), 'So pretty');
  assert.ok(cleanDraft('word '.repeat(200), 300).length <= 300);
  const drafts = parseDrafts(
    { replies: [{ id: 'c1', text: 'Thank you, Ann!' }, { id: 'zz', text: 'not asked' }, { id: 'c2', skip: true, text: 'x' }] },
    'replies',
    new Map([
      ['c1', 300],
      ['c2', 300],
    ]),
  );
  assert.deepEqual(drafts, [
    { id: 'c1', skip: false, text: 'Thank you, Ann!' },
    { id: 'c2', skip: true, text: '' },
  ]);
});

test('post links are recognised; other links are not', () => {
  assert.deepEqual(parsePostLink('https://www.instagram.com/reel/ABC123/?igsh=x'), { platform: 'INSTAGRAM', id: 'ABC123', url: 'https://www.instagram.com/reel/ABC123/' });
  assert.equal(parsePostLink('https://youtu.be/xyz987')?.id, 'xyz987');
  assert.equal(parsePostLink('https://www.youtube.com/shorts/s1')?.id, 's1');
  assert.equal(parsePostLink('https://www.facebook.com/page/videos/123')?.platform, 'FACEBOOK');
  assert.equal(parsePostLink('https://example.com/p/1'), null);
  assert.equal(parsePostLink('javascript:alert(1)'), null);
});

test('posting: other brands cannot touch a draft, Instagram outreach is by hand only, a draft is posted once, and the daily cap holds', async () => {
  const account = await prisma.account.create({ data: { name: tag, email: `${tag}@example.test`, passwordHash: 'not-a-real-hash' } });
  const brand = await prisma.brand.create({ data: { accountId: account.id, slug: `${tag}-a`, name: 'A', niche: 'sapphire rings', contentMode: 'DRIVE_LIBRARY', enabledPlatforms: '["YOUTUBE"]' } });
  const other = await prisma.brand.create({ data: { accountId: account.id, slug: `${tag}-b`, name: 'B', niche: 'x', contentMode: 'DRIVE_LIBRARY', enabledPlatforms: '[]' } });
  const reply = await prisma.engagementTask.create({ data: { brandId: brand.id, kind: 'REPLY', platform: 'YOUTUBE', targetId: 'c1', targetText: 'hi', draft: 'Thank you!' } });
  const igOutreach = await prisma.engagementTask.create({ data: { brandId: brand.id, kind: 'OUTREACH', platform: 'INSTAGRAM', targetId: 'p1', targetText: 'ring', draft: 'Lovely cut' } });

  await assert.rejects(postEngagementTask(other.id, reply.id, 'x'), EngagementRefusedError);
  await assert.rejects(postEngagementTask(brand.id, igOutreach.id, 'x'), /by hand/);

  // No Composio key here: the attempt fails safely and is marked, never posted.
  const result = await postEngagementTask(brand.id, reply.id, 'Thank you so much!');
  assert.equal(result.status, 'FAILED');
  const stored = await prisma.engagementTask.findUniqueOrThrow({ where: { id: reply.id } });
  assert.equal(stored.draft, 'Thank you so much!');

  assert.equal(await settleEngagementTask(other.id, igOutreach.id, 'DONE_BY_HAND'), false);
  assert.equal(await settleEngagementTask(brand.id, igOutreach.id, 'DONE_BY_HAND'), true);
  assert.equal(await settleEngagementTask(brand.id, igOutreach.id, 'SKIPPED'), false);

  // Ten YouTube outreach comments already went out today → the eleventh is refused before anything is sent.
  for (let index = 0; index < 10; index += 1) {
    await prisma.engagementTask.create({
      data: { brandId: brand.id, kind: 'OUTREACH', platform: 'YOUTUBE', targetId: `v${index}`, channelId: 'UC', targetText: 't', draft: 'd', status: 'POSTED', decidedAt: new Date() },
    });
  }
  const eleventh = await prisma.engagementTask.create({ data: { brandId: brand.id, kind: 'OUTREACH', platform: 'YOUTUBE', targetId: 'v99', channelId: 'UC', targetText: 't', draft: 'Nice cut' } });
  await assert.rejects(postEngagementTask(brand.id, eleventh.id, 'Nice cut'), /safe daily limit/);
  assert.equal((await prisma.engagementTask.findUniqueOrThrow({ where: { id: eleventh.id } })).status, 'DRAFT');
});
