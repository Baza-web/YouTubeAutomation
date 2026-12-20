import { loadPerformanceNotes, performanceBrief } from '../agents/performance-learning.js';
import { prisma } from '../prisma/client.js';
import { generateAiVideoClip, buildAiVideoPrompt, isAiVideoConfigured } from '../render/ai-video-clip.js';
import { placementLabel, platformHasPlacements, publishUnits, resolvePlacements } from '@baza/shared';
import type { Audience, Placement, Platform } from '@baza/shared';
import { BrandScopedContentRepository } from '../common/tenancy/brand-scoped.repository.js';
import type { ScriptWriter, VideoRenderer } from '../render/renderer.interface.js';
import { UploadedButIncompleteError, type Publisher } from '../integration/publisher.interface.js';
import type { IdeaGenerator, MoodboardContext } from '../render/idea-generator.interface.js';
import { claimNextDriveClip, downloadDriveClip } from '../render/drive-source.js';
import { logActivity } from '../activity/activity-log.service.js';
import { isYouTubeDailyLimit, nextYouTubeLimitReset, YouTubeDailyLimitError } from './youtube-daily-limit.js';
import { loadIdeaMemory } from '../agents/idea-memory.js';
import { refreshClipTaste } from '../agents/clip-taste.js';
import type { ManagerReviewer } from '../review/manager-reviewer.interface.js';

/**
 * Orchestrates one content item through the full lifecycle:
 * IDEA -> SCRIPT_READY -> RENDERED -> PENDING_APPROVAL -> (human decides)
 * -> APPROVED -> PUBLISHED. Depends only on interfaces (ScriptWriter,
 * VideoRenderer, Publisher), so Phase 1 swaps mocks for real adapters
 * without changing this file.
 */
/** Another run is already posting this video right now; nothing was sent. */
export class PublishInProgressError extends Error {
  constructor(contentItemId: string) {
    super(`Content item ${contentItemId} is already being posted — not sending it a second time`);
    this.name = 'PublishInProgressError';
  }
}

export class ContentPipelineService {
  constructor(
    private readonly contentRepo: BrandScopedContentRepository,
    private readonly brandId: string,
    private readonly brandSlug: string,
    private readonly brandNiche: string,
    private readonly brandAudience: Audience,
    private readonly brandRenderStyle: string | null,
    private readonly brandUseAiBackground: boolean,
    private readonly brandDriveFolderId: string | null,
    private readonly brandDriveConnectedAccountId: string | null,
    private readonly scriptWriter: ScriptWriter,
    private readonly videoRenderer: VideoRenderer,
    /**
     * One publisher per platform this brand can reach (real adapter when
     * connected, MockSocialPublisher otherwise — see bootstrap.ts) — never
     * a single platform hardcoded here, so a content item's own `platform`
     * field actually decides where it goes.
     */
    private readonly publishers: Map<Platform, Publisher>,
    private readonly ideaGenerator: IdeaGenerator,
    private readonly managerReviewer: ManagerReviewer,
  ) {}

  private publisherFor(platform: Platform): Publisher {
    const publisher = this.publishers.get(platform);
    if (!publisher) throw new Error(`No publisher wired for platform ${platform} on this brand`);
    return publisher;
  }

  /**
   * Moodboard-driven automation: brainstorm N ideas, then push each one
   * through script-writing only (stops at SCRIPT_READY). Rendering (real
   * TTS + ffmpeg) is deliberately a separate step — see renderAndSubmit —
   * because idea+script calls to a real LLM plus a real render in one
   * request risked exceeding the serverless function's time budget,
   * leaving items stuck with no visible error. "Less human, more AI, only
   * approvals" still holds: rendering itself needs no human input, it's
   * just kicked off as its own fast, independently-timed step.
   */
  async brainstorm(moodboard: MoodboardContext, count: number) {
    // The generator is told what this brand already has, what the owner
    // approved, rejected and swapped out, and the note on its taste — so a
    // rejected idea never comes back and each batch is new (idea-memory.ts).
    // Best effort: without it the batch is still written, just from nothing.
    await refreshClipTaste(this.brandId);
    const memory = moodboard.memory ?? (await loadIdeaMemory(this.brandId).catch(() => null));
    const ideas = await this.ideaGenerator.brainstorm({ ...moodboard, memory }, count);
    const created = [];
    for (const idea of ideas) {
      let item = await this.contentRepo.create({
        platform: idea.platform,
        topic: idea.topic,
        caption: idea.caption,
        madeForKids: this.brandAudience === 'MADE_FOR_KIDS',
      });
      await logActivity(item.id, 'Content Creator', 'Brainstormed the idea', idea.topic);
      item = await this.generateScript(item.id);
      created.push(item);
    }
    return created;
  }

  /** The render half of what brainstorm() used to do inline — its own request, so its own time budget. */
  async renderAndSubmit(contentItemId: string) {
    await this.render(contentItemId);
    return this.submitForApproval(contentItemId);
  }

  async intake(topic: string, platform: Platform) {
    const item = await this.contentRepo.create({
      platform,
      topic,
      madeForKids: this.brandAudience === 'MADE_FOR_KIDS',
    });
    await logActivity(item.id, 'CEO', 'Typed a topic in manually (skipped AI brainstorm)', topic);
    return item;
  }

  /**
   * Writes the script (Content Creator), then has the Manager review it
   * before it's allowed to reach SCRIPT_READY (and from there, a real
   * render) — see manager-reviewer.interface.ts. At most one revision: if
   * the Manager flags it, the Content Creator gets one chance to address
   * the exact feedback, and that revision is trusted without a second
   * review call — bounded to 3 AI calls per item worst case (write,
   * review, revise), so a big brainstorm batch can't blow the route's time
   * budget. The human approver (ApprovalService) is always the real
   * backstop regardless; this is just a cheap pass to catch obvious
   * breakage before it reaches you.
   */
  async generateScript(contentItemId: string) {
    const item = await this.contentRepo.findById(contentItemId);
    // What this brand's posted videos showed (performance-learning.ts). Best effort.
    const lessons = performanceBrief(await loadPerformanceNotes(this.brandId).catch(() => null));
    let scriptText = await this.scriptWriter.writeScript(item.topic, this.brandNiche, this.brandAudience, undefined, lessons);
    await logActivity(contentItemId, 'Content Creator', 'Wrote the script', item.topic);

    const moodboard = await prisma.moodboard.findUnique({ where: { brandId: this.brandId } });
    const review = await this.safeManagerReview({
      niche: this.brandNiche,
      audience: this.brandAudience,
      toneNotes: moodboard?.toneNotes ?? null,
      topic: item.topic,
      contentText: scriptText,
    });

    if (!review.approved) {
      await logActivity(contentItemId, 'Manager', 'Flagged the script for a revision', review.feedback);
      scriptText = await this.scriptWriter.writeScript(item.topic, this.brandNiche, this.brandAudience, review.feedback, lessons);
      await logActivity(contentItemId, 'Content Creator', 'Revised the script to address Manager feedback', review.feedback);
    } else {
      await logActivity(contentItemId, 'Manager', 'Approved', review.feedback);
    }

    return this.contentRepo.setStatus(contentItemId, 'SCRIPT_READY', { scriptText });
  }

  /** Never lets a flaky review call block the pipeline — same best-effort convention as everything else here. */
  private async safeManagerReview(input: Parameters<ManagerReviewer['review']>[0]) {
    try {
      return await this.managerReviewer.review(input);
    } catch (err) {
      console.error('[pipeline] Manager review failed, approving by default', err);
      return { approved: true, feedback: 'Review unavailable — approved by default.' };
    }
  }

  async render(contentItemId: string) {
    const item = await this.contentRepo.findById(contentItemId);
    if (!item.scriptText) throw new Error(`Content item ${contentItemId} has no script yet`);

    // A brand-supplied Drive clip takes priority over any generated
    // background (see ffmpeg-video-renderer.ts) — claim+download is its
    // own best-effort step so a slow/missing Drive file never blocks the
    // render, it just falls through to the next background source.
    let driveClipBuffer: Buffer | null = null;
    if (this.brandDriveFolderId && this.brandDriveConnectedAccountId) {
      const claimed = await claimNextDriveClip(this.brandId);
      if (claimed) {
        driveClipBuffer = await downloadDriveClip(
          this.brandSlug,
          claimed.driveFileId,
          this.brandDriveConnectedAccountId,
        );
      }
    }

    // AI-generated clip (opt-in per brand, paid — see ai-video-clip.ts).
    // It rides in the same slot as a Drive clip, so the voice-over,
    // captions and music are added exactly as for any other background. A
    // brand's own Drive footage always wins over a generated clip.
    let aiClipNote: string | null = null;
    let usedAiClip = false;
    let aiVideoRequestId: string | null | undefined;
    if (!driveClipBuffer && isAiVideoConfigured()) {
      const brand = await prisma.brand.findUnique({ where: { id: this.brandId }, select: { useAiVideo: true } });
      if (brand?.useAiVideo) {
        const clip = await generateAiVideoClip({
          // Drawn from the caption Claude wrote for this post, so the
          // picture shows what the post says.
          prompt: buildAiVideoPrompt({ topic: item.topic, caption: item.caption, niche: this.brandNiche, audience: this.brandAudience }),
          existingRequestId: item.aiVideoRequestId,
          idempotencyKey: `baza-${contentItemId}`,
        });
        if (clip.status === 'ready') {
          driveClipBuffer = clip.buffer;
          usedAiClip = true;
          aiVideoRequestId = null;
          aiClipNote = `AI-generated video clip (${clip.requestId.startsWith('hf:') ? 'Higgsfield' : 'MuAPI'}, ${clip.model})`;
        } else if (clip.status === 'pending') {
          aiVideoRequestId = clip.requestId;
          aiClipNote = 'The AI clip was still being generated, so this version uses a stock background. It is already paid for — press "Use the AI clip" on this video in a few minutes to swap it in.';
        } else {
          aiVideoRequestId = null;
          aiClipNote = `The AI clip could not be made (${clip.reason}), so this version uses a stock background.`;
        }
      }
    }

    const assetPath = await this.videoRenderer.render(
      item.scriptText,
      this.brandSlug,
      contentItemId,
      this.brandRenderStyle,
      item.topic,
      this.brandUseAiBackground,
      driveClipBuffer,
    );
    const result = await this.contentRepo.setStatus(contentItemId, 'RENDERED', {
      assetPath,
      ...(aiVideoRequestId === undefined ? {} : { aiVideoRequestId }),
    });
    await logActivity(
      contentItemId,
      'Video Editor',
      'Rendered the video',
      usedAiClip
        ? 'used an AI-generated clip as the background'
        : driveClipBuffer
          ? 'used your own Drive clip as the background'
          : 'used a generated background',
    );
    if (aiClipNote) {
      await logActivity(contentItemId, usedAiClip ? 'CFO' : 'Video Editor', usedAiClip ? 'Flagged a real cost' : 'AI clip not used', aiClipNote);
    }
    if (this.brandUseAiBackground && !driveClipBuffer) {
      await logActivity(contentItemId, 'CFO', 'Flagged a real cost', 'AI-generated background image (Gemini, via Composio)');
    }
    return result;
  }

  async submitForApproval(contentItemId: string) {
    return this.contentRepo.setStatus(contentItemId, 'PENDING_APPROVAL');
  }

  /**
   * The uploads one item still owes on one platform. A platform with a
   * single place owes one upload until it has a PublishLog row; Instagram
   * and Facebook owe one per chosen placement (Reel / Post / Story — see
   * publishUnits) that has no row yet. A row with no placement on those
   * platforms is from before the choice existed and counts as everything.
   */
  private async uploadsOwed(item: { id: string; placements: string | null }, platform: Platform) {
    const logs = await prisma.publishLog.findMany({
      where: { contentItemId: item.id, platform },
      orderBy: { publishedAt: 'asc' },
    });
    if (!platformHasPlacements(platform)) {
      const units: Array<{ send?: Placement; covers: Array<Placement | null> }> = logs.length > 0 ? [] : [{ covers: [null] }];
      return { units, firstUrlOut: logs[0]?.url ?? null };
    }
    if (logs.some((log) => log.placement === null)) return { units: [], firstUrlOut: logs[0]?.url ?? null };
    const brand = await prisma.brand.findUnique({ where: { id: this.brandId }, select: { defaultPlacements: true } });
    const wanted = resolvePlacements(platform, item.placements, brand?.defaultPlacements);
    const done = new Set(logs.map((log) => log.placement));
    const units: Array<{ send?: Placement; covers: Array<Placement | null> }> = publishUnits(
      platform,
      wanted.filter((placement) => !done.has(placement)),
    );
    return { units, firstUrlOut: logs[0]?.url ?? null };
  }

  /**
   * Call only after ApprovalService has set status to APPROVED. Publishes
   * to the content item's own `platform` only — see publishToAllEnabled
   * for Auto Post's fan-out. On Instagram / Facebook that can be more than
   * one upload (Reel, Post, Story); each is recorded on its own, so one
   * failing leaves the others out and only the missing one is retried.
   */
  async publish(contentItemId: string, opts?: { visibility?: 'public' | 'private' }) {
    const item = await this.contentRepo.findById(contentItemId);
    if (item.status !== 'APPROVED') {
      throw new Error(`Content item ${contentItemId} is "${item.status}", not approved for publish`);
    }
    if (!item.assetPath) throw new Error(`Content item ${contentItemId} has no rendered asset`);

    const platform = item.platform as Platform;
    const { units, firstUrlOut } = await this.uploadsOwed(item, platform);
    if (units.length === 0) {
      // Everything it was meant to send is already recorded as sent (a run
      // that posted and was then cut off before it could say so). Say so on
      // the card instead of trying again on every run.
      if (firstUrlOut) {
        await this.contentRepo.setStatus(contentItemId, 'PUBLISHED', { publishedUrl: firstUrlOut });
        await logActivity(contentItemId, 'Publishing', `Already on ${platform}`, firstUrlOut);
      }
      throw new Error(`Content item ${contentItemId} already went out to ${platform}${firstUrlOut ? ` (${firstUrlOut})` : ''} — not sending it twice`);
    }

    // One run at a time per video. The platforms keep going even if this
    // request is stopped (the upload is handed to them), so a run cut off by
    // the time limit must never be followed by another run sending it again.
    const claim = await prisma.contentItem.updateMany({
      where: { id: contentItemId, status: 'APPROVED', publishClaimedAt: null },
      data: { publishClaimedAt: new Date() },
    });
    if (claim.count === 0) throw new PublishInProgressError(contentItemId);
    try {
      return await this.publishClaimed(contentItemId, item, platform, units, firstUrlOut, opts);
    } finally {
      await prisma.contentItem.updateMany({ where: { id: contentItemId }, data: { publishClaimedAt: null } }).catch((err) => {
        console.error('[pipeline] could not release the publish claim', contentItemId, err);
      });
    }
  }

  private async publishClaimed(
    contentItemId: string,
    item: Awaited<ReturnType<BrandScopedContentRepository['findById']>>,
    platform: Platform,
    units: Array<{ send?: Placement; covers: Array<Placement | null> }>,
    firstUrlOut: string | null,
    opts?: { visibility?: 'public' | 'private' },
  ) {
    const publisher = this.publisherFor(platform);
    if (!item.assetPath) throw new Error(`Content item ${contentItemId} has no rendered asset`);

    let firstUrl = firstUrlOut;
    let dailyLimitHit = false;
    const failures: Array<{ where: string; error: unknown }> = [];
    for (const unit of units) {
      const where = unit.send ? `${publisher.platform} ${placementLabel(platform, unit.send)}` : publisher.platform;
      try {
        const result = await publisher.publish({
          brandSlug: this.brandSlug,
          topic: item.topic,
          caption: item.caption,
          assetPath: item.assetPath,
          madeForKids: item.madeForKids,
          visibility: opts?.visibility,
          placement: unit.send,
          coverUrl: item.coverPath,
        });
        for (const placement of unit.covers) {
          await prisma.publishLog.create({
            data: {
              contentItemId,
              platform: publisher.platform,
              placement,
              externalId: result.externalId,
              url: result.url,
              madeForKids: item.madeForKids,
            },
          });
        }
        firstUrl ??= result.url;
        await logActivity(contentItemId, 'Publishing', `Published to ${where}`, result.url);
        if (result.warning) await logActivity(contentItemId, 'Publishing', 'Published with a note', result.warning);
      } catch (err) {
        if (err instanceof UploadedButIncompleteError) {
          // The video is on the platform. Record where, so the card links to
          // it and retryPublish (which only sends what has no PublishLog
          // row) can't upload it a second time.
          await prisma.publishLog.create({
            data: {
              contentItemId,
              platform: publisher.platform,
              placement: unit.covers[0] ?? null,
              externalId: err.result.externalId,
              url: err.result.url,
              madeForKids: item.madeForKids,
            },
          });
          await this.contentRepo.setStatus(contentItemId, 'FAILED', { publishedUrl: err.result.url });
          await logActivity(contentItemId, 'Publishing', 'Uploaded, but needs attention', err.message);
          throw err;
        }
        const message = err instanceof Error ? err.message : String(err);
        if (platform === 'YOUTUBE' && isYouTubeDailyLimit(message)) {
          dailyLimitHit = true;
          continue;
        }
        failures.push({ where, error: err });
        await logActivity(contentItemId, 'Publishing', 'Publish failed', unit.send ? `${placementLabel(platform, unit.send)}: ${message}` : message);
      }
    }

    // YouTube's daily upload limit is used up. Nothing is wrong with the
    // video: it stays approved and is booked for just after the limit resets
    // (the publish-scheduled cron sends it then). Locked, so the timing agent
    // can't move it back to a time when the limit is still used up.
    if (dailyLimitHit && failures.length === 0) {
      const retryAt = nextYouTubeLimitReset(new Date());
      await this.contentRepo.setStatus(contentItemId, 'APPROVED', { scheduledFor: retryAt, scheduleLocked: true });
      await logActivity(
        contentItemId,
        'Publishing',
        "Held until YouTube's daily limit resets",
        `YouTube's daily upload limit for this channel was used up, so it will go out by itself at ${retryAt.toISOString()}.`,
      );
      throw new YouTubeDailyLimitError(retryAt);
    }

    if (failures.length === 0) {
      return this.contentRepo.setStatus(contentItemId, 'PUBLISHED', { publishedUrl: firstUrl });
    }
    // Whatever did go out stays linked on the card; "Try publishing again"
    // sends only what is still missing.
    await this.contentRepo.setStatus(contentItemId, 'FAILED', firstUrl ? { publishedUrl: firstUrl } : {});
    if (failures.length === 1 && units.length === 1) throw failures[0]!.error;
    throw new Error(
      failures.map(({ where, error }) => `${where}: ${error instanceof Error ? error.message : String(error)}`).join('; '),
    );
  }

  /**
   * A second attempt at a publish that failed (status FAILED). publish()
   * itself only accepts APPROVED, which left a failed item stuck with no
   * way forward short of regenerating it. This is not a way around the
   * approval gate: it only runs for an item that already has an APPROVED
   * decision on record, it resends exactly the asset that was approved,
   * and it never sends anything that already went out — on Instagram /
   * Facebook only the placements still missing.
   */
  async retryPublish(contentItemId: string, opts?: { visibility?: 'public' | 'private' }) {
    const item = await this.contentRepo.findById(contentItemId);
    if (item.status !== 'FAILED') {
      throw new Error(`Content item ${contentItemId} is "${item.status}", not a failed publish`);
    }
    const approval = await prisma.approvalDecision.findFirst({ where: { contentItemId, decision: 'APPROVED' } });
    if (!approval) throw new Error(`Content item ${contentItemId} was never approved, so it can't be published`);
    const { units, firstUrlOut } = await this.uploadsOwed(item, item.platform as Platform);
    if (units.length === 0) {
      throw new Error(`Content item ${contentItemId} already went out to ${item.platform} (${firstUrlOut ?? 'recorded'}) — not sending it twice`);
    }
    await this.contentRepo.setStatus(contentItemId, 'APPROVED', { scheduledFor: null });
    await logActivity(contentItemId, 'Publishing', 'Retrying publish');
    return this.publish(contentItemId, opts);
  }

  /**
   * Auto Post's fan-out path: the one already-approved asset goes out to
   * every platform in `platforms` that has a wired publisher (real or
   * mock), independently and concurrently — one platform failing (bad
   * token, a processing timeout) never blocks the others. Only used by
   * DriveAutoPostIngestService; every other content mode keeps targeting
   * the single platform on the content item itself via publish() above,
   * since AI Studio/Human Studio ideas are each written for one platform.
   * On Instagram / Facebook it goes to the brand's default placements.
   */
  async publishToAllEnabled(contentItemId: string, platforms: Platform[], opts?: { visibility?: 'public' | 'private' }) {
    // Same one-run-at-a-time lock as publish().
    const claim = await prisma.contentItem.updateMany({
      where: { id: contentItemId, status: 'APPROVED', publishClaimedAt: null },
      data: { publishClaimedAt: new Date() },
    });
    if (claim.count === 0) throw new PublishInProgressError(contentItemId);
    try {
      return await this.publishToAllEnabledClaimed(contentItemId, platforms, opts);
    } finally {
      await prisma.contentItem.updateMany({ where: { id: contentItemId }, data: { publishClaimedAt: null } }).catch(() => undefined);
    }
  }

  private async publishToAllEnabledClaimed(contentItemId: string, platforms: Platform[], opts?: { visibility?: 'public' | 'private' }) {
    const item = await this.contentRepo.findById(contentItemId);
    if (item.status !== 'APPROVED') {
      throw new Error(`Content item ${contentItemId} is "${item.status}", not approved for publish`);
    }
    if (!item.assetPath) throw new Error(`Content item ${contentItemId} has no rendered asset`);
    const assetPath = item.assetPath;
    const brand = await prisma.brand.findUnique({ where: { id: this.brandId }, select: { defaultPlacements: true } });

    const targets = platforms.filter((platform) => this.publishers.has(platform));
    const failed: string[] = [];
    const outcomes = await Promise.all(
      targets.map(async (platform) => {
        const units: Array<{ send?: Placement; covers: Array<Placement | null> }> = platformHasPlacements(platform)
          ? publishUnits(platform, resolvePlacements(platform, null, brand?.defaultPlacements))
          : [{ covers: [null] }];
        let firstUrl: string | null = null;
        for (const unit of units) {
          const where = unit.send ? `${platform} ${placementLabel(platform, unit.send)}` : platform;
          try {
            const result = await this.publisherFor(platform).publish({
              brandSlug: this.brandSlug,
              topic: item.topic,
              caption: item.caption,
              assetPath,
              madeForKids: item.madeForKids,
              visibility: opts?.visibility,
              placement: unit.send,
              coverUrl: item.coverPath,
            });
            for (const placement of unit.covers) {
              await prisma.publishLog.create({
                data: { contentItemId, platform, placement, externalId: result.externalId, url: result.url, madeForKids: item.madeForKids },
              });
            }
            await logActivity(contentItemId, 'Publishing', `Published to ${where}`, result.url);
            firstUrl ??= result.url;
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            failed.push(`${where}: ${message}`);
            await logActivity(contentItemId, 'Publishing', `Publish to ${where} failed`, message);
          }
        }
        return firstUrl;
      }),
    );

    const firstSuccessUrl = outcomes.find((url): url is string => !!url) ?? null;
    if (!firstSuccessUrl) {
      await this.contentRepo.setStatus(contentItemId, 'FAILED');
      throw new Error(`Publish failed on every platform (${targets.join(', ')}): ${failed.join('; ')}`);
    }

    return this.contentRepo.setStatus(contentItemId, 'PUBLISHED', { publishedUrl: firstSuccessUrl });
  }
}
