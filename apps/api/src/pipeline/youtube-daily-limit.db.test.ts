import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Platform } from '@baza/shared';
import { prisma } from '../prisma/client.js';
import { seedBrands } from '../bootstrap.js';
import { BrandContext, BrandScopedContentRepository } from '../common/tenancy/brand-scoped.repository.js';
import { ContentPipelineService } from './pipeline.service.js';
import { MockScriptWriter } from '../render/mock-script-writer.js';
import { MockVideoRenderer } from '../render/mock-video-renderer.js';
import { MockIdeaGenerator } from '../render/mock-idea-generator.js';
import { MockManagerReviewer } from '../review/mock-manager-reviewer.js';
import { MockSocialPublisher } from '../integration/mock-social-publisher.js';
import type { Publisher } from '../integration/publisher.interface.js';
import { ApprovalService } from '../approval/approval.service.js';
import { YouTubeDailyLimitError } from './youtube-daily-limit.js';

// Nothing here talks to YouTube: the publisher is a stand-in that refuses
// with YouTube's real "Video Uploads per day" words, then lets one through.

const LIMIT_WORDS =
  'YouTube upload did not return a video id: {"data":{"http_error":"429 Client Error: Too Many Requests","message":"Quota exceeded for quota metric \'Video Uploads\' and limit \'Video Uploads per day\'"}}';

class LimitedYouTube extends MockSocialPublisher {
  refuse: string | null = LIMIT_WORDS;
  calls = 0;
  override async publish(args: { brandSlug: string; topic: string; placement?: string }) {
    this.calls += 1;
    if (this.refuse) throw new Error(this.refuse);
    return super.publish(args);
  }
}

async function setUp() {
  const { brandB: brand } = await seedBrands();
  const contentRepo = new BrandScopedContentRepository(new BrandContext(brand.id));
  const youtube = new LimitedYouTube('YOUTUBE');
  const pipeline = new ContentPipelineService(
    contentRepo, brand.id, brand.slug, brand.niche, 'GENERAL', null, false, null, null,
    new MockScriptWriter(), new MockVideoRenderer(),
    new Map<Platform, Publisher>([['YOUTUBE', youtube]]),
    new MockIdeaGenerator(), new MockManagerReviewer(),
  );
  const approval = new ApprovalService(contentRepo, async () => null);
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const item = await prisma.contentItem.create({
    data: { brandId: brand.id, platform: 'YOUTUBE', topic: `Silver chain ${stamp}`, caption: 'Hand-made. #silver', status: 'PENDING_APPROVAL', assetPath: `https://files.test/${stamp}.mp4` },
  });
  await approval.decide(item.id, 'APPROVED', 'Basith');
  return { pipeline, youtube, item };
}

test("daily limit: the video stays approved and is booked for after YouTube's reset", async () => {
  const { pipeline, youtube, item } = await setUp();
  const before = Date.now();
  await assert.rejects(() => pipeline.publish(item.id), (err: unknown) => err instanceof YouTubeDailyLimitError && /daily upload limit/.test(err.message));
  const after = await prisma.contentItem.findUniqueOrThrow({ where: { id: item.id } });
  assert.equal(after.status, 'APPROVED');
  assert.equal(after.scheduleLocked, true);
  assert.ok(after.scheduledFor && after.scheduledFor.getTime() > before, 'booked in the future');
  assert.ok(after.scheduledFor!.getTime() - before <= 25 * 3600_000, 'within about a day');
  assert.equal(await prisma.publishLog.count({ where: { contentItemId: item.id } }), 0);
  const notes = await prisma.activityLogEntry.findMany({ where: { contentItemId: item.id, role: 'Publishing' } });
  assert.deepEqual(notes.map((n) => n.action), ["Held until YouTube's daily limit resets"]);

  // Once the limit has reset, the same video goes out — once.
  youtube.refuse = null;
  const published = await pipeline.publish(item.id);
  assert.equal(published.status, 'PUBLISHED');
  assert.equal(await prisma.publishLog.count({ where: { contentItemId: item.id } }), 1);
  assert.equal(youtube.calls, 2);
});

test('"Try publishing again" on an old failed video also waits instead of failing again', async () => {
  const { pipeline, item } = await setUp();
  await prisma.contentItem.update({ where: { id: item.id }, data: { status: 'FAILED' } });
  await assert.rejects(() => pipeline.retryPublish(item.id), YouTubeDailyLimitError);
  const after = await prisma.contentItem.findUniqueOrThrow({ where: { id: item.id } });
  assert.equal(after.status, 'APPROVED');
  assert.ok(after.scheduledFor);
});

test('any other refusal is still a failure, as before', async () => {
  const { pipeline, youtube, item } = await setUp();
  youtube.refuse = 'YouTube channel is not properly configured for video uploads';
  await assert.rejects(() => pipeline.publish(item.id), /not properly configured/);
  const after = await prisma.contentItem.findUniqueOrThrow({ where: { id: item.id } });
  assert.equal(after.status, 'FAILED');
});

after(async () => {
  await prisma.$disconnect();
});
