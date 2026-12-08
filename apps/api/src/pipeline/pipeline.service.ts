import { prisma } from '../prisma/client.js';
import { generateAiVideoClip, buildAiVideoPrompt, isAiVideoConfigured } from '../render/ai-video-clip.js';
import type { Audience, Platform } from '@baza/shared';
import { BrandScopedContentRepository } from '../common/tenancy/brand-scoped.repository.js';
import type { ScriptWriter, VideoRenderer } from '../render/renderer.interface.js';
import { UploadedButIncompleteError, type Publisher, type PublishResult } from '../integration/publisher.interface.js';
import type { IdeaGenerator, MoodboardContext } from '../render/idea-generator.interface.js';
import { claimNextDriveClip, downloadDriveClip } from '../render/drive-source.js';
import { logActivity } from '../activity/activity-log.service.js';
import type { ManagerReviewer } from '../review/manager-reviewer.interface.js';

/**
 * Orchestrates one content item through the full lifecycle:
 * IDEA -> SCRIPT_READY -> RENDERED -> PENDING_APPROVAL -> (human decides)
 * -> APPROVED -> PUBLISHED. Depends only on interfaces (ScriptWriter,
 * VideoRenderer, Publisher), so Phase 1 swaps mocks for real adapters
 * without changing this file.
 */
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
    const ideas = await this.ideaGenerator.brainstorm(moodboard, count);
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
    let scriptText = await this.scriptWriter.writeScript(item.topic, this.brandNiche, this.brandAudience);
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
      scriptText = await this.scriptWriter.writeScript(item.topic, this.brandNiche, this.brandAudience, review.feedback);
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
          prompt: buildAiVideoPrompt({ topic: item.topic, niche: this.brandNiche, audience: this.brandAudience }),
          existingRequestId: item.aiVideoRequestId,
        });
        if (clip.status === 'ready') {
          driveClipBuffer = clip.buffer;
          usedAiClip = true;
          aiVideoRequestId = null;
          aiClipNote = `AI-generated video clip (MuAPI, ${clip.model})`;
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

  /** Call only after ApprovalService has set status to APPROVED. Publishes to the content item's own `platform` only — see publishToAllEnabled for Auto Post's fan-out. */
  async publish(contentItemId: string, opts?: { visibility?: 'public' | 'private' }) {
    const item = await this.contentRepo.findById(contentItemId);
    if (item.status !== 'APPROVED') {
      throw new Error(`Content item ${contentItemId} is "${item.status}", not approved for publish`);
    }
    if (!item.assetPath) throw new Error(`Content item ${contentItemId} has no rendered asset`);

    const publisher = this.publisherFor(item.platform as Platform);
    try {
      const result = await publisher.publish({
        brandSlug: this.brandSlug,
        topic: item.topic,
        caption: item.caption,
        assetPath: item.assetPath,
        madeForKids: item.madeForKids,
        visibility: opts?.visibility,
      });
      await prisma.publishLog.create({
        data: {
          contentItemId,
          platform: publisher.platform,
          externalId: result.externalId,
          url: result.url,
          madeForKids: item.madeForKids,
        },
      });
      const published = await this.contentRepo.setStatus(contentItemId, 'PUBLISHED', { publishedUrl: result.url });
      await logActivity(contentItemId, 'Publishing', `Published to ${publisher.platform}`, result.url);
      if (result.warning) await logActivity(contentItemId, 'Publishing', 'Published with a note', result.warning);
      return published;
    } catch (err) {
      if (err instanceof UploadedButIncompleteError) {
        // The video is on the platform. Record where, so the card links to
        // it and retryPublish (which refuses anything with a PublishLog
        // row) can't upload it a second time.
        await prisma.publishLog.create({
          data: {
            contentItemId,
            platform: publisher.platform,
            externalId: err.result.externalId,
            url: err.result.url,
            madeForKids: item.madeForKids,
          },
        });
        await this.contentRepo.setStatus(contentItemId, 'FAILED', { publishedUrl: err.result.url });
        await logActivity(contentItemId, 'Publishing', 'Uploaded, but needs attention', err.message);
        throw err;
      }
      await this.contentRepo.setStatus(contentItemId, 'FAILED');
      await logActivity(contentItemId, 'Publishing', 'Publish failed', err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  /**
   * A second attempt at a publish that failed (status FAILED). publish()
   * itself only accepts APPROVED, which left a failed item stuck with no
   * way forward short of regenerating it. This is not a way around the
   * approval gate: it only runs for an item that already has an APPROVED
   * decision on record and has never gone out on its platform, and it
   * resends exactly the asset that was approved.
   */
  async retryPublish(contentItemId: string, opts?: { visibility?: 'public' | 'private' }) {
    const item = await this.contentRepo.findById(contentItemId);
    if (item.status !== 'FAILED') {
      throw new Error(`Content item ${contentItemId} is "${item.status}", not a failed publish`);
    }
    const approval = await prisma.approvalDecision.findFirst({ where: { contentItemId, decision: 'APPROVED' } });
    if (!approval) throw new Error(`Content item ${contentItemId} was never approved, so it can't be published`);
    const alreadyOut = await prisma.publishLog.findFirst({ where: { contentItemId, platform: item.platform } });
    if (alreadyOut) {
      throw new Error(`Content item ${contentItemId} already went out to ${item.platform} (${alreadyOut.url}) — not sending it twice`);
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
   */
  async publishToAllEnabled(contentItemId: string, platforms: Platform[], opts?: { visibility?: 'public' | 'private' }) {
    const item = await this.contentRepo.findById(contentItemId);
    if (item.status !== 'APPROVED') {
      throw new Error(`Content item ${contentItemId} is "${item.status}", not approved for publish`);
    }
    if (!item.assetPath) throw new Error(`Content item ${contentItemId} has no rendered asset`);
    const assetPath = item.assetPath;

    const targets = platforms.filter((platform) => this.publishers.has(platform));
    const outcomes = await Promise.allSettled(
      targets.map(async (platform) => {
        const result = await this.publisherFor(platform).publish({
          brandSlug: this.brandSlug,
          topic: item.topic,
          caption: item.caption,
          assetPath,
          madeForKids: item.madeForKids,
          visibility: opts?.visibility,
        });
        await prisma.publishLog.create({
          data: { contentItemId, platform, externalId: result.externalId, url: result.url, madeForKids: item.madeForKids },
        });
        await logActivity(contentItemId, 'Publishing', `Published to ${platform}`, result.url);
        return result;
      }),
    );

    const failed: string[] = [];
    let firstSuccessUrl: string | null = null;
    for (const [i, outcome] of outcomes.entries()) {
      if (outcome.status === 'fulfilled') {
        firstSuccessUrl ??= (outcome.value as PublishResult).url;
      } else {
        const platform = targets[i];
        const message = outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason);
        failed.push(`${platform}: ${message}`);
        await logActivity(contentItemId, 'Publishing', `Publish to ${platform} failed`, message);
      }
    }

    if (!firstSuccessUrl) {
      await this.contentRepo.setStatus(contentItemId, 'FAILED');
      throw new Error(`Publish failed on every platform (${targets.join(', ')}): ${failed.join('; ')}`);
    }

    return this.contentRepo.setStatus(contentItemId, 'PUBLISHED', { publishedUrl: firstSuccessUrl });
  }
}
