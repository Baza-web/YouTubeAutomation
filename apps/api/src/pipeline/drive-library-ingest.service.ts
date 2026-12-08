import type { Audience, Platform } from '@baza/shared';
import { prisma } from '../prisma/client.js';
import { BrandScopedContentRepository } from '../common/tenancy/brand-scoped.repository.js';
import { claimNextDriveClip, downloadDriveClip, markDriveClipOffTopic } from '../render/drive-source.js';
import { polishDriveClip } from '../render/drive-clip-polish.js';
import { extractPreviewFrames } from '../render/drive-frame-extractor.js';
import type { DriveCaptionWriter } from '../render/drive-caption-writer.interface.js';
import { logActivity } from '../activity/activity-log.service.js';
import type { ManagerReviewer } from '../review/manager-reviewer.interface.js';

/** What one ingest attempt did: drafted a clip, or set one aside because it does not fit the brand's niche. */
export type DriveIngestOutcome =
  | { kind: 'loaded'; item: { id: string } }
  | { kind: 'off-topic'; fileName: string; reason: string };

/**
 * "Drive library" brands skip brainstorm/script/render entirely — the
 * Drive clip itself IS the content. This claims the next queued clip (see
 * drive-source.ts), downloads it, pulls a few real preview frames from it
 * (drive-frame-extractor.ts) so the caption writer can actually look at the
 * footage instead of guessing from the filename, has it title the clip
 * (also writing the short on-screen hook line), runs a finishing pass
 * (drive-clip-polish.ts: burns in that hook line + mixes in a royalty-free
 * music bed under the clip's own audio), uploads both the pristine original
 * (rawAssetPath — so "Regenerate", actions.ts, can re-polish from scratch
 * with different wording instead of stacking onto an already-polished
 * video) and the polished result (assetPath, what the publisher actually
 * posts) to the same blob storage FfmpegVideoRenderer uses, and drops it
 * straight into PENDING_APPROVAL — ready for the human to pick a schedule
 * time and approve, same as any other content item.
 */
export class DriveLibraryIngestService {
  constructor(
    private readonly contentRepo: BrandScopedContentRepository,
    private readonly brandId: string,
    private readonly brandSlug: string,
    private readonly brandNiche: string,
    private readonly brandAudience: Audience,
    private readonly brandRenderStyle: string | null,
    private readonly brandDriveConnectedAccountId: string | null,
    private readonly captionWriter: DriveCaptionWriter,
    private readonly managerReviewer: ManagerReviewer,
  ) {}

  /**
   * Handles at most one clip. Returns what happened to it, or null if there
   * was nothing to claim/download.
   *
   * Niche check (owner's rule, 2026-12-08: "get the videos which are
   * related to the niche, not just whatever"): the caption writer looks at
   * real frames of the clip anyway, so the same call also says whether the
   * footage belongs on this brand's channel. A clip that clearly does not
   * is set aside before anything is drafted, stored or shown for approval
   * — the caller simply moves on to the next one. Nothing happens to the
   * file in Drive, and the owner can overrule it from the "Not on topic"
   * list (that sets forceInclude, which skips the check here).
   */
  async ingestNext(platform: Platform): Promise<DriveIngestOutcome | null> {
    if (!this.brandDriveConnectedAccountId) return null;
    const claimed = await claimNextDriveClip(this.brandId);
    if (!claimed) return null;

    const rawBytes = await downloadDriveClip(this.brandSlug, claimed.driveFileId, this.brandDriveConnectedAccountId);
    if (!rawBytes) return null;

    // Real stills from the actual clip, so the caption writer can look at
    // the footage instead of guessing from the filename (ai-drive-caption-writer.ts).
    const previewFrames = await extractPreviewFrames(rawBytes);

    const moodboard = await prisma.moodboard.findUnique({ where: { brandId: this.brandId } });
    const contentPillars = moodboard ? (JSON.parse(moodboard.contentPillars) as string[]) : [];
    const toneNotes = moodboard?.toneNotes ?? null;

    const draft = await this.captionWriter.write({
      fileName: claimed.fileName,
      niche: this.brandNiche,
      audience: this.brandAudience,
      toneNotes,
      contentPillars,
      platform,
      previewFrames,
    });
    if (!draft.fitsNiche && !claimed.forceInclude) {
      const reason = draft.nicheReason || `Does not look like ${this.brandNiche} content.`;
      await markDriveClipOffTopic(this.brandId, claimed.driveFileId, reason);
      return { kind: 'off-topic', fileName: claimed.fileName, reason };
    }
    let { topic, caption, hookOverlay } = draft;

    // Content Creator's draft is created as an item right away (not just
    // held in memory) so the Manager review below — and any revision —
    // has a real contentItemId to log against; see pipeline.service.ts for
    // the same pattern on the AUTOMATED side.
    const item = await this.contentRepo.create({
      platform,
      topic,
      caption,
      madeForKids: this.brandAudience === 'MADE_FOR_KIDS',
    });
    await logActivity(
      item.id,
      'Content Creator',
      'Wrote the title, caption and on-screen hook',
      previewFrames.length > 0
        ? `looked at ${previewFrames.length} real frames from your clip "${claimed.fileName}"`
        : `no preview frames available — went off the filename "${claimed.fileName}" only`,
    );
    await logActivity(
      item.id,
      'Manager',
      claimed.forceInclude ? 'Niche check skipped — you asked for this clip' : 'Checked it fits the channel',
      claimed.forceInclude
        ? 'It was set aside as not on topic and you brought it in anyway.'
        : draft.nicheReason || `Fits ${this.brandNiche}.`,
    );

    const review = await this.safeManagerReview({
      niche: this.brandNiche,
      audience: this.brandAudience,
      toneNotes,
      topic,
      contentText: `Caption: ${caption}\nOn-screen hook: ${hookOverlay}`,
    });

    if (!review.approved) {
      await logActivity(item.id, 'Manager', 'Flagged the caption/hook for a revision', review.feedback);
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
      // Trusted without a second review call — bounds this to one extra
      // AI round-trip worst case, same reasoning as pipeline.service.ts's
      // generateScript(). The human approver is the real backstop either way.
      await logActivity(item.id, 'Content Creator', 'Revised the caption/hook to address Manager feedback', review.feedback);
    } else {
      await logActivity(item.id, 'Manager', 'Approved', review.feedback);
    }

    // Finishing pass: burns in the (possibly revised) hook line above and
    // leaves the clip's own sound exactly as shot (see drive-clip-polish.ts).
    // Drafts used to get the procedural chord-pad bed mixed in here too;
    // that was dropped on the owner's request — it isn't music anyone
    // would choose to publish. Real music is now a human choice, added in
    // the in-page clip editor (apps/web/app/clip-editor.tsx) from the
    // account's own library before approving. Best-effort — falls back to
    // the raw clip unmodified on any failure, never blocks ingestion.
    const { bytes: polishedBytes, musicAdded } = await polishDriveClip(rawBytes, this.brandRenderStyle, hookOverlay, false);
    const [rawAssetPath, assetPath] = await Promise.all([
      uploadClip(this.brandSlug, `${claimed.driveFileId}-raw`, rawBytes),
      uploadClip(this.brandSlug, claimed.driveFileId, polishedBytes),
    ]);

    const result = await this.contentRepo.setStatus(item.id, 'PENDING_APPROVAL', {
      topic,
      caption,
      assetPath,
      rawAssetPath,
      hookOverlay,
      musicAdded,
    });
    await logActivity(
      item.id,
      'Video Editor',
      'Polished your clip',
      musicAdded ? 'burned in the hook text and mixed in music' : 'burned in the hook text, kept your original sound — add music in the editor',
    );
    return { kind: 'loaded', item: result };
  }

  /** Never lets a flaky review call block ingestion — same best-effort convention as every other step here. */
  private async safeManagerReview(input: Parameters<ManagerReviewer['review']>[0]) {
    try {
      return await this.managerReviewer.review(input);
    } catch (err) {
      console.error('[drive-library-ingest] Manager review failed, approving by default', err);
      return { approved: true, feedback: 'Review unavailable — approved by default.' };
    }
  }
}

/**
 * Same Vercel Blob / local-tmp-fallback convention as FfmpegVideoRenderer.render
 * — see its doc comment. Exported (as uploadDriveLibraryClip, index.ts) so the
 * "Regenerate" action (actions.ts) can re-upload a re-polished clip under the
 * same naming/storage convention without duplicating this.
 */
export async function uploadClip(brandSlug: string, driveFileId: string, bytes: Buffer): Promise<string> {
  if (process.env.BLOB_READ_WRITE_TOKEN) {
    const { put } = await import('@vercel/blob');
    const blob = await put(`drive-library/${brandSlug}/${driveFileId}.mp4`, bytes, {
      access: 'public',
      contentType: 'video/mp4',
      addRandomSuffix: false,
    });
    return blob.url;
  }

  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { mkdir, writeFile } = await import('node:fs/promises');
  const assetPath = join(tmpdir(), 'baza-output', brandSlug, `${driveFileId}.mp4`);
  await mkdir(join(tmpdir(), 'baza-output', brandSlug), { recursive: true });
  await writeFile(assetPath, bytes);
  return assetPath;
}
