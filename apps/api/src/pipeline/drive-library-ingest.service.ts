import type { Audience, Platform } from '@baza/shared';
import { prisma } from '../prisma/client.js';
import { BrandScopedContentRepository } from '../common/tenancy/brand-scoped.repository.js';
import { claimNextDriveClip, downloadDriveClip } from '../render/drive-source.js';
import { polishDriveClip } from '../render/drive-clip-polish.js';
import { extractPreviewFrames } from '../render/drive-frame-extractor.js';
import type { DriveCaptionWriter } from '../render/drive-caption-writer.interface.js';
import { logActivity } from '../activity/activity-log.service.js';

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
  ) {}

  /** Ingests at most one clip. Returns the created item, or null if there was nothing to claim/download. */
  async ingestNext(platform: Platform) {
    if (!this.brandDriveConnectedAccountId) return null;
    const claimed = await claimNextDriveClip(this.brandId);
    if (!claimed) return null;

    const rawBytes = await downloadDriveClip(this.brandSlug, claimed.driveFileId, this.brandDriveConnectedAccountId);
    if (!rawBytes) return null;

    // Real stills from the actual clip, so the caption writer can look at
    // the footage instead of guessing from the filename (ai-drive-caption-writer.ts).
    const previewFrames = await extractPreviewFrames(rawBytes);

    const moodboard = await prisma.moodboard.findUnique({ where: { brandId: this.brandId } });
    const { topic, caption, hookOverlay } = await this.captionWriter.write({
      fileName: claimed.fileName,
      niche: this.brandNiche,
      audience: this.brandAudience,
      toneNotes: moodboard?.toneNotes ?? null,
      contentPillars: moodboard ? (JSON.parse(moodboard.contentPillars) as string[]) : [],
      platform,
      previewFrames,
    });

    // Finishing pass: burns in the hook line above + mixes in the same
    // royalty-free music bed the AUTOMATED pipeline uses, under the clip's
    // own original audio (see drive-clip-polish.ts). Best-effort — falls
    // back to the raw clip unmodified on any failure, never blocks ingestion.
    const { bytes: polishedBytes, musicAdded } = await polishDriveClip(rawBytes, this.brandRenderStyle, hookOverlay, true);
    const [rawAssetPath, assetPath] = await Promise.all([
      uploadClip(this.brandSlug, `${claimed.driveFileId}-raw`, rawBytes),
      uploadClip(this.brandSlug, claimed.driveFileId, polishedBytes),
    ]);

    const item = await this.contentRepo.create({
      platform,
      topic,
      caption,
      madeForKids: this.brandAudience === 'MADE_FOR_KIDS',
    });
    const result = await this.contentRepo.setStatus(item.id, 'PENDING_APPROVAL', {
      assetPath,
      rawAssetPath,
      hookOverlay,
      musicAdded,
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
      'Video Editor',
      'Polished your clip',
      musicAdded ? 'burned in the hook text and mixed in royalty-free music' : 'burned in the hook text (no music added)',
    );
    return result;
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
