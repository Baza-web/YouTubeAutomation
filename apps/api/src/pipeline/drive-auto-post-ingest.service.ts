import type { Audience, Platform } from '@baza/shared';
import { prisma } from '../prisma/client.js';
import { BrandScopedContentRepository } from '../common/tenancy/brand-scoped.repository.js';
import { claimNextDriveClip, downloadDriveClip } from '../render/drive-source.js';
import { extractPreviewFrames } from '../render/drive-frame-extractor.js';
import type { DriveCaptionWriter } from '../render/drive-caption-writer.interface.js';
import { logActivity } from '../activity/activity-log.service.js';
import type { ManagerReviewer } from '../review/manager-reviewer.interface.js';
import { looksLikeOwnerNote, TITLE_IS_A_NOTE_FEEDBACK } from '../render/public-title.js';
import { uploadClip } from './drive-library-ingest.service.js';
import { folderTag, withFolderTag } from '../render/folder-tag.js';

/**
 * "Auto Post" brands: the Drive footage is already fully edited and ready
 * to post exactly as uploaded — no hook burn-in, no music mix, no trim
 * (contrast DriveLibraryIngestService, "Human Studio", which does all of
 * that in a finishing pass a human then reviews). AI only writes the
 * title/caption, the Manager still reviews it, and then it's published
 * immediately via publishFn — this is the one path in the whole app that
 * intentionally skips the ApprovalService human gate, by explicit
 * per-brand opt-in (Brand.contentMode === 'DRIVE_AUTO_POST'). The caller
 * (bootstrap.ts) must check Brand.autoPostPaused before calling ingestNext
 * at all — that's the one kill switch for this mode.
 *
 * publishFn is ContentPipelineService.publishToAllEnabled bound to this
 * same brand's pipeline — reused rather than duplicated so PublishLog
 * creation, the Publishing activity-log entries, and the FAILED-on-error
 * handling all stay in exactly one place. It fans the one clip out to
 * every platform in enabledPlatforms (real publisher if connected, mock
 * otherwise — see bootstrap.ts) instead of just the first one, since the
 * whole point of Auto Post is "post this everywhere I've connected."
 */
export class DriveAutoPostIngestService {
  constructor(
    private readonly contentRepo: BrandScopedContentRepository,
    private readonly brandId: string,
    private readonly brandSlug: string,
    private readonly brandNiche: string,
    private readonly brandAudience: Audience,
    private readonly brandDriveConnectedAccountId: string | null,
    private readonly captionWriter: DriveCaptionWriter,
    private readonly managerReviewer: ManagerReviewer,
    private readonly enabledPlatforms: Platform[],
    private readonly publishFn: (contentItemId: string, platforms: Platform[]) => Promise<unknown>,
  ) {}

  /** Ingests, captions once, and immediately publishes to every enabled platform. Returns the created item, or null if there was nothing to claim/download. */
  async ingestNext() {
    if (!this.brandDriveConnectedAccountId) return null;
    const platform = this.enabledPlatforms[0] ?? 'YOUTUBE';
    const claimed = await claimNextDriveClip(this.brandId);
    if (!claimed) return null;

    const rawBytes = await downloadDriveClip(this.brandSlug, claimed.driveFileId, this.brandDriveConnectedAccountId);
    if (!rawBytes) return null;

    const previewFrames = await extractPreviewFrames(rawBytes);

    const moodboard = await prisma.moodboard.findUnique({ where: { brandId: this.brandId } });
    const contentPillars = moodboard ? (JSON.parse(moodboard.contentPillars) as string[]) : [];
    const toneNotes = moodboard?.toneNotes ?? null;

    let { topic, caption, hookOverlay } = await this.captionWriter.write({
      fileName: claimed.fileName,
      niche: this.brandNiche,
      audience: this.brandAudience,
      toneNotes,
      contentPillars,
      platform,
      previewFrames,
    });

    const item = await this.contentRepo.create({
      platform,
      topic,
      caption,
      madeForKids: this.brandAudience === 'MADE_FOR_KIDS',
    });
    await logActivity(
      item.id,
      'Content Creator',
      'Wrote the title and caption',
      previewFrames.length > 0
        ? `looked at ${previewFrames.length} real frames from your clip "${claimed.fileName}"`
        : `no preview frames available — went off the filename "${claimed.fileName}" only`,
    );

    // The Manager review is the ONLY quality gate left for this mode — no
    // human ever looks at this before it posts, so a flagged-but-still-
    // approved-by-default review (safeManagerReview's failure fallback)
    // is the worst case, same as everywhere else, not a new risk specific
    // to Auto Post.
    // A title that is really a note to the owner ("OFF-NICHE FLAG: …")
    // goes back to the writer the same way a Manager flag does
    // (public-title.ts) — it must never reach YouTube as the public title.
    const titleIsNote = looksLikeOwnerNote(topic);
    const review = titleIsNote
      ? { approved: false, feedback: TITLE_IS_A_NOTE_FEEDBACK }
      : await this.safeManagerReview({
          niche: this.brandNiche,
          audience: this.brandAudience,
          toneNotes,
          topic,
          contentText: `Caption: ${caption}`,
        });

    if (!review.approved) {
      await logActivity(
        item.id,
        'Manager',
        titleIsNote ? 'The title read like a note to you, not a public title — asked for a new one' : 'Flagged the caption for a revision',
        review.feedback,
      );
      const revised = await this.captionWriter.write({
        fileName: claimed.fileName,
        niche: this.brandNiche,
        audience: this.brandAudience,
        toneNotes,
        contentPillars,
        platform,
        previewFrames,
        revisionNote: review.feedback,
      });
      topic = revised.topic;
      caption = revised.caption;
      hookOverlay = revised.hookOverlay;
      await logActivity(item.id, 'Content Creator', 'Revised the caption to address Manager feedback', review.feedback);
    } else {
      await logActivity(item.id, 'Manager', 'Approved', review.feedback);
    }

    // Uploaded once, exactly as-is — no polish pass, so assetPath and
    // rawAssetPath are the same file (rawAssetPath is still recorded for
    // schema/UI consistency with Human Studio items, even though there's
    // nothing to "regenerate from" here).
    const assetPath = await uploadClip(this.brandSlug, claimed.driveFileId, rawBytes);

    caption = withFolderTag(caption, folderTag(claimed.folderName));
    await this.contentRepo.setStatus(item.id, 'PENDING_APPROVAL', {
      topic,
      caption,
      assetPath,
      rawAssetPath: assetPath,
      hookOverlay,
    });

    // Still a note after the rewrite: no one would see it before it posts,
    // so it waits for the owner on the brand page like any Human Studio
    // clip instead of going out under that title. This only ever adds a
    // human look; it never skips one.
    if (looksLikeOwnerNote(topic)) {
      await logActivity(
        item.id,
        'Publishing',
        'Held for you — not posted automatically',
        'The title still read like a note to you rather than a public title after a rewrite. Give it a real title, then approve or reject it.',
      );
      return this.contentRepo.findById(item.id);
    }

    // Auto-approve: the one intentional bypass of ApprovalService.decide()
    // in this app. Still writes an ApprovalDecision row (so approval
    // history/reporting isn't silently missing a row for this item) and
    // logs it plainly in the activity trail so it's never ambiguous, on
    // the brand page, that nobody actually looked at this one.
    await prisma.approvalDecision.create({
      data: { contentItemId: item.id, decision: 'APPROVED', decidedBy: 'Auto Post (no human review)' },
    });
    const approved = await this.contentRepo.setStatus(item.id, 'APPROVED');
    await logActivity(item.id, 'Publishing', 'Auto-approved — no human review (Auto Post brand)', null);

    await this.publishFn(item.id, this.enabledPlatforms);
    return this.contentRepo.findById(approved.id);
  }

  /** Never lets a flaky review call block ingestion — same best-effort convention as every other step here. */
  private async safeManagerReview(input: Parameters<ManagerReviewer['review']>[0]) {
    try {
      return await this.managerReviewer.review(input);
    } catch (err) {
      console.error('[drive-auto-post-ingest] Manager review failed, approving by default', err);
      return { approved: true, feedback: 'Review unavailable — approved by default.' };
    }
  }
}
