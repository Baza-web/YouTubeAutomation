import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Platform } from '@baza/shared';
import { prisma } from '../prisma/client.js';
import { seedBrands } from '../bootstrap.js';
import { BrandContext, BrandScopedContentRepository, CrossBrandAccessError } from '../common/tenancy/brand-scoped.repository.js';
import { ContentPipelineService } from '../pipeline/pipeline.service.js';
import { MockScriptWriter } from '../render/mock-script-writer.js';
import { MockVideoRenderer } from '../render/mock-video-renderer.js';
import { MockIdeaGenerator } from '../render/mock-idea-generator.js';
import { MockManagerReviewer } from '../review/mock-manager-reviewer.js';
import { MockSocialPublisher } from '../integration/mock-social-publisher.js';
import type { Publisher } from '../integration/publisher.interface.js';
import { ApprovalService, ApprovalChoiceError } from './approval.service.js';

// One approval, several socials (Human Studio). Nothing here talks to a
// real platform: every publisher is the mock one.

/** Counts what each mock publisher was asked to send. */
class CountingPublisher extends MockSocialPublisher {
  sent: Array<string | undefined> = [];
  override async publish(args: { brandSlug: string; topic: string; placement?: string }) {
    this.sent.push(args.placement);
    return super.publish(args);
  }
}

async function setUp(connected: Platform[] = ['YOUTUBE', 'INSTAGRAM', 'FACEBOOK']) {
  const { brandA, brandB } = await seedBrands();
  const brand = brandB; // GENERAL audience
  const contentRepo = new BrandScopedContentRepository(new BrandContext(brand.id));
  const publishers = new Map<Platform, CountingPublisher>([
    ['YOUTUBE', new CountingPublisher('YOUTUBE')],
    ['INSTAGRAM', new CountingPublisher('INSTAGRAM')],
    ['FACEBOOK', new CountingPublisher('FACEBOOK')],
  ]);
  const pipeline = new ContentPipelineService(
    contentRepo,
    brand.id,
    brand.slug,
    brand.niche,
    'GENERAL',
    null,
    false,
    null,
    null,
    new MockScriptWriter(),
    new MockVideoRenderer(),
    publishers as Map<Platform, Publisher>,
    new MockIdeaGenerator(),
    new MockManagerReviewer(),
  );
  const asked: Platform[] = [];
  const approval = new ApprovalService(contentRepo, async (platform) => {
    asked.push(platform);
    return connected.includes(platform) ? null : 'it is not connected yet.';
  });
  return { brand, otherBrand: brandA, contentRepo, pipeline, approval, publishers, asked };
}

/** A Human Studio clip waiting for review: polished video, its raw original, caption, hook. */
async function pendingClip(brandId: string, platform: Platform = 'YOUTUBE') {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  return prisma.contentItem.create({
    data: {
      brandId,
      platform,
      topic: `Gold ring close-up ${stamp}`,
      caption: 'Hand-finished gold. #jewellery',
      status: 'PENDING_APPROVAL',
      assetPath: `https://files.test/polished-${stamp}.mp4`,
      rawAssetPath: `https://files.test/raw-${stamp}.mp4`,
      hookOverlay: 'POV: you found the one',
      musicAdded: true,
    },
  });
}

const familyOf = (rootId: string) =>
  prisma.contentItem.findMany({ where: { OR: [{ id: rootId }, { copyOfId: rootId }] }, orderBy: { createdAt: 'asc' } });

test('one approval sends the video to every ticked social, each with its own placements, time and approval record', async () => {
  const { brand, approval } = await setUp();
  const clip = await pendingClip(brand.id);
  const when = new Date(Date.now() + 6 * 3600_000);

  const result = await approval.decide(clip.id, 'APPROVED', 'Basith', undefined, when, {
    keepExactTime: true,
    destinations: [
      { platform: 'FACEBOOK', placements: ['POST', 'REEL'] },
      { platform: 'YOUTUBE' },
      { platform: 'INSTAGRAM', placements: ['STORY', 'REEL'] },
    ],
  });
  assert.equal(result.copies?.length, 2);

  const family = await familyOf(clip.id);
  assert.deepEqual(family.map((item) => item.platform).sort(), ['FACEBOOK', 'INSTAGRAM', 'YOUTUBE']);
  for (const item of family) {
    assert.equal(item.status, 'APPROVED');
    assert.equal(item.scheduledFor?.getTime(), when.getTime());
    assert.equal(item.scheduleLocked, true);
    assert.equal(item.assetPath, clip.assetPath, 'every copy posts the exact file that was reviewed');
    assert.equal(item.rawAssetPath, clip.rawAssetPath);
    assert.equal(item.caption, clip.caption, 'every copy carries the caption that was reviewed');
    assert.equal(item.hookOverlay, clip.hookOverlay);
    const decisions = await prisma.approvalDecision.findMany({ where: { contentItemId: item.id, decision: 'APPROVED' } });
    assert.equal(decisions.length, 1, 'each social has its own approval record');
    assert.equal(decisions[0].decidedBy, 'Basith');
  }
  const own = family.find((item) => item.id === clip.id)!;
  assert.equal(own.platform, 'YOUTUBE', 'the reviewed item keeps its own social');
  assert.equal(own.copyOfId, null);
  assert.equal(own.placements, null);
  const instagram = family.find((item) => item.platform === 'INSTAGRAM')!;
  assert.equal(instagram.copyOfId, clip.id);
  assert.deepEqual(JSON.parse(instagram.placements!), ['REEL', 'STORY']);
  assert.deepEqual(JSON.parse(family.find((item) => item.platform === 'FACEBOOK')!.placements!), ['POST', 'REEL']);
});

test('each copy publishes to its own social only, once per chosen placement, and never twice', async () => {
  const { brand, approval, pipeline, publishers } = await setUp();
  const clip = await pendingClip(brand.id);
  await approval.decide(clip.id, 'APPROVED', 'Basith', undefined, undefined, {
    destinations: [{ platform: 'YOUTUBE' }, { platform: 'INSTAGRAM', placements: ['REEL', 'STORY'] }],
  });
  const family = await familyOf(clip.id);
  for (const item of family) await pipeline.publish(item.id);

  assert.deepEqual(publishers.get('YOUTUBE')!.sent, [undefined]);
  assert.deepEqual(publishers.get('INSTAGRAM')!.sent, ['REEL', 'STORY']);
  assert.deepEqual(publishers.get('FACEBOOK')!.sent, [], 'a social that was not ticked gets nothing');
  for (const item of await familyOf(clip.id)) {
    assert.equal(item.status, 'PUBLISHED');
    const logs = await prisma.publishLog.findMany({ where: { contentItemId: item.id } });
    assert.ok(logs.every((log) => log.platform === item.platform));
    await assert.rejects(() => pipeline.publish(item.id));
  }
});

test('unticking the video\'s own social moves it instead of leaving a YouTube post behind', async () => {
  const { brand, approval } = await setUp();
  const clip = await pendingClip(brand.id);
  const result = await approval.decide(clip.id, 'APPROVED', 'Basith', undefined, undefined, {
    destinations: [{ platform: 'INSTAGRAM', placements: ['STORY'] }],
  });
  assert.equal(result.platform, 'INSTAGRAM');
  assert.deepEqual(JSON.parse(result.placements!), ['STORY']);
  assert.equal((await familyOf(clip.id)).length, 1, 'no copy is made when one social is ticked');
});

test('a social that is not connected or not switched on is refused, and nothing is approved', async () => {
  const { brand, approval } = await setUp(['YOUTUBE', 'INSTAGRAM']);
  const clip = await pendingClip(brand.id);
  await assert.rejects(
    () =>
      approval.decide(clip.id, 'APPROVED', 'Basith', undefined, undefined, {
        destinations: [{ platform: 'YOUTUBE' }, { platform: 'INSTAGRAM', placements: ['REEL'] }, { platform: 'FACEBOOK', placements: ['POST'] }],
      }),
    (err: Error) => err instanceof ApprovalChoiceError && /Facebook: it is not connected yet/.test(err.message),
  );
  const family = await familyOf(clip.id);
  assert.equal(family.length, 1, 'no half-made copies');
  assert.equal(family[0].status, 'PENDING_APPROVAL');
  assert.equal(await prisma.approvalDecision.count({ where: { contentItemId: clip.id } }), 0);
});

test('the video\'s own social is checked too: not connected means it cannot be ticked', async () => {
  const { brand, approval, asked } = await setUp(['INSTAGRAM']);
  const clip = await pendingClip(brand.id);
  await assert.rejects(
    () => approval.decide(clip.id, 'APPROVED', 'Basith', undefined, undefined, { destinations: [{ platform: 'YOUTUBE' }] }),
    /YouTube: it is not connected yet/,
  );
  assert.deepEqual(asked, ['YOUTUBE']);
  // It can go to the connected one instead.
  const moved = await approval.decide(clip.id, 'APPROVED', 'Basith', undefined, undefined, { destinations: [{ platform: 'INSTAGRAM', placements: ['REEL'] }] });
  assert.equal(moved.platform, 'INSTAGRAM');
});

test('without a connection check no social can be added at all', async () => {
  const { brand, contentRepo } = await setUp();
  const clip = await pendingClip(brand.id);
  const bare = new ApprovalService(contentRepo);
  await assert.rejects(
    () => bare.decide(clip.id, 'APPROVED', 'Basith', undefined, undefined, { destinations: [{ platform: 'YOUTUBE' }, { platform: 'INSTAGRAM', placements: ['REEL'] }] }),
    ApprovalChoiceError,
  );
  // Its own social alone is still fine, exactly as before.
  const ok = await bare.decide(clip.id, 'APPROVED', 'Basith', undefined, undefined, { destinations: [{ platform: 'YOUTUBE' }] });
  assert.equal(ok.status, 'APPROVED');
});

test('a Facebook Page Story can be ticked, and goes out as its own upload next to the Post', async () => {
  const { brand, approval, pipeline, publishers } = await setUp();
  const clip = await pendingClip(brand.id);
  await approval.decide(clip.id, 'APPROVED', 'Basith', undefined, undefined, {
    destinations: [{ platform: 'FACEBOOK', placements: ['POST', 'STORY'] }],
  });
  const family = await familyOf(clip.id);
  const facebook = family.find((item) => item.platform === 'FACEBOOK')!;
  assert.deepEqual(JSON.parse(facebook.placements!), ['POST', 'STORY']);
  for (const item of family) await pipeline.publish(item.id);
  assert.deepEqual(publishers.get('FACEBOOK')!.sent, ['POST', 'STORY']);
});

test('nothing ticked, or Instagram ticked with no Reel / Post / Story, is sent back to the card', async () => {
  const { brand, approval } = await setUp();
  const clip = await pendingClip(brand.id);
  await assert.rejects(() => approval.decide(clip.id, 'APPROVED', 'Basith', undefined, undefined, { destinations: [] }), /Tick at least one place/);
  await assert.rejects(
    () => approval.decide(clip.id, 'APPROVED', 'Basith', undefined, undefined, { destinations: [{ platform: 'INSTAGRAM', placements: [] }] }),
    /Tick where it goes on Instagram/,
  );
  await assert.rejects(
    () => approval.decide(clip.id, 'APPROVED', 'Basith', undefined, undefined, { destinations: [{ platform: 'FACEBOOK', placements: [] }] }),
    /Tick where it goes on Facebook/,
  );
  assert.equal((await prisma.contentItem.findUniqueOrThrow({ where: { id: clip.id } })).status, 'PENDING_APPROVAL');
});

test('the same video is never queued twice for one social', async () => {
  const { brand, approval } = await setUp();
  const clip = await pendingClip(brand.id);
  await approval.decide(clip.id, 'APPROVED', 'Basith', undefined, undefined, {
    destinations: [{ platform: 'YOUTUBE' }, { platform: 'INSTAGRAM', placements: ['REEL'] }],
  });
  // The YouTube card is taken back and reviewed again: Instagram is already covered by its own card.
  await approval.withdraw(clip.id, 'Basith');
  await assert.rejects(
    () =>
      approval.decide(clip.id, 'APPROVED', 'Basith', undefined, undefined, {
        destinations: [{ platform: 'YOUTUBE' }, { platform: 'INSTAGRAM', placements: ['REEL'] }],
      }),
    /already has its own Instagram card/,
  );
  // The copy, taken back, cannot grab YouTube either while the original still covers it.
  const copy = (await familyOf(clip.id)).find((item) => item.platform === 'INSTAGRAM')!;
  await approval.withdraw(copy.id, 'Basith');
  await assert.rejects(
    () => approval.decide(copy.id, 'APPROVED', 'Basith', undefined, undefined, { destinations: [{ platform: 'YOUTUBE' }, { platform: 'INSTAGRAM', placements: ['REEL'] }] }),
    /already has its own YouTube card/,
  );
  // Once the Instagram card is rejected, Instagram can be added again from the original.
  await approval.decide(copy.id, 'REJECTED', 'Basith');
  const again = await approval.decide(clip.id, 'APPROVED', 'Basith', undefined, undefined, {
    destinations: [{ platform: 'YOUTUBE' }, { platform: 'INSTAGRAM', placements: ['POST'] }],
  });
  assert.equal(again.copies?.length, 1);
  const live = (await familyOf(clip.id)).filter((item) => item.status !== 'REJECTED');
  assert.deepEqual(live.map((item) => item.platform).sort(), ['INSTAGRAM', 'YOUTUBE']);
});

test('a second click on Approve cannot make a second set of copies', async () => {
  const { brand, approval } = await setUp();
  const clip = await pendingClip(brand.id);
  const choice = { destinations: [{ platform: 'YOUTUBE' as const }, { platform: 'FACEBOOK' as const, placements: ['POST'] }] };
  const results = await Promise.allSettled([
    approval.decide(clip.id, 'APPROVED', 'Basith', undefined, undefined, choice),
    approval.decide(clip.id, 'APPROVED', 'Basith', undefined, undefined, choice),
  ]);
  assert.equal(results.filter((entry) => entry.status === 'fulfilled').length, 1);
  assert.equal((await familyOf(clip.id)).length, 2);
});

test('made-for-kids still needs the compliance note, and another brand cannot approve this video', async () => {
  const { brand, otherBrand, approval } = await setUp();
  const clip = await pendingClip(brand.id);
  const stranger = new ApprovalService(new BrandScopedContentRepository(new BrandContext(otherBrand.id)), async () => null);
  await assert.rejects(
    () => stranger.decide(clip.id, 'APPROVED', 'Someone', undefined, undefined, { destinations: [{ platform: 'YOUTUBE' }, { platform: 'INSTAGRAM', placements: ['REEL'] }] }),
    CrossBrandAccessError,
  );
  await prisma.contentItem.update({ where: { id: clip.id }, data: { madeForKids: true } });
  await assert.rejects(
    () => approval.decide(clip.id, 'APPROVED', 'Basith', undefined, undefined, { destinations: [{ platform: 'YOUTUBE' }, { platform: 'INSTAGRAM', placements: ['REEL'] }] }),
    /made-for-kids/,
  );
  const ok = await approval.decide(clip.id, 'APPROVED', 'Basith', 'Reviewed kids checklist', undefined, {
    destinations: [{ platform: 'YOUTUBE' }, { platform: 'INSTAGRAM', placements: ['REEL'] }],
  });
  const copy = await prisma.contentItem.findUniqueOrThrow({ where: { id: ok.copies![0].id } });
  assert.equal(copy.madeForKids, true, 'the copy is made-for-kids too');
});

test('approving without the social picker behaves exactly as before', async () => {
  const { brand, approval } = await setUp();
  const clip = await pendingClip(brand.id, 'INSTAGRAM');
  const result = await approval.decide(clip.id, 'APPROVED', 'Basith', undefined, undefined, { placements: ['REEL'] });
  assert.equal(result.platform, 'INSTAGRAM');
  assert.equal(result.copies, undefined);
  assert.equal((await familyOf(clip.id)).length, 1);
});

after(async () => {
  await prisma.$disconnect();
});

test('a video that is already being posted is never sent a second time', async () => {
  const { brand, pipeline, publishers } = await setUp();
  const clip = await pendingClip(brand.id, 'YOUTUBE');
  await prisma.contentItem.update({ where: { id: clip.id }, data: { status: 'APPROVED' } });

  // Another run started posting it and was cut off (its lock is still there).
  await prisma.contentItem.update({ where: { id: clip.id }, data: { publishClaimedAt: new Date() } });
  const before = publishers.get('YOUTUBE')!.sent.length;
  await assert.rejects(() => pipeline.publish(clip.id), (err: Error) => err.name === 'PublishInProgressError');
  assert.equal(publishers.get('YOUTUBE')!.sent.length, before, 'nothing was sent');

  // Without the lock it goes out once, and the lock is released afterwards.
  await prisma.contentItem.update({ where: { id: clip.id }, data: { publishClaimedAt: null } });
  await pipeline.publish(clip.id);
  assert.equal(publishers.get('YOUTUBE')!.sent.length, before + 1);
  const done = await prisma.contentItem.findUniqueOrThrow({ where: { id: clip.id } });
  assert.equal(done.status, 'PUBLISHED');
  assert.equal(done.publishClaimedAt, null);

  // Two runs at the same moment: only one of them posts.
  const twin = await pendingClip(brand.id, 'YOUTUBE');
  await prisma.contentItem.update({ where: { id: twin.id }, data: { status: 'APPROVED' } });
  const outcomes = await Promise.allSettled([pipeline.publish(twin.id), pipeline.publish(twin.id)]);
  assert.equal(outcomes.filter((o) => o.status === 'fulfilled').length, 1);
  assert.equal(publishers.get('YOUTUBE')!.sent.length, before + 2);
});

test('a video already recorded as sent is marked posted, not sent again', async () => {
  const { brand, pipeline, publishers } = await setUp();
  const clip = await pendingClip(brand.id, 'YOUTUBE');
  await prisma.contentItem.update({ where: { id: clip.id }, data: { status: 'APPROVED' } });
  await prisma.publishLog.create({ data: { contentItemId: clip.id, platform: 'YOUTUBE', externalId: 'x', url: 'https://youtube.com/watch?v=x' } });
  const before = publishers.get('YOUTUBE')!.sent.length;
  await assert.rejects(() => pipeline.publish(clip.id));
  assert.equal(publishers.get('YOUTUBE')!.sent.length, before);
  const done = await prisma.contentItem.findUniqueOrThrow({ where: { id: clip.id } });
  assert.equal(done.status, 'PUBLISHED');
  assert.equal(done.publishedUrl, 'https://youtube.com/watch?v=x');
});
