import type { Audience, Platform } from '@baza/shared';
import { prisma } from '../prisma/client.js';
import { buildAgentPipelineForBrand, socialConnectionService } from '../bootstrap.js';
import {
  DRIVE_PULL_LIMIT,
  syncDriveQueue,
  driveFileForItem,
  trashDriveFile,
  markDriveClipRejected,
} from '../render/drive-source.js';
import { logActivity } from '../activity/activity-log.service.js';

/** The brand columns everything here needs — a plain Brand row satisfies it. */
export interface DriveBrandRow {
  id: string;
  slug: string;
  niche: string;
  audience: string;
  renderStyle: string | null;
  useAiBackground: boolean;
  driveFolderId: string | null;
  enabledPlatforms: string;
  contentMode: string;
}

export interface DriveTopUpResult {
  /** New files added to the queue by this pull. */
  queued: number;
  /** Clips drafted into "waiting for approval" by this pull. */
  loaded: number;
  /** Clips waiting for approval once this pull finished. */
  waiting: number;
  /** True when the brand already holds DRIVE_PULL_LIMIT clips, so nothing more was loaded. */
  full: boolean;
  /** Set when the pull could not run at all. */
  skipped?: 'not-human-studio' | 'no-folder' | 'drive-not-connected';
}

/**
 * The one place a Human Studio brand's review queue gets filled — the hourly
 * check, the "Pull from Drive" button and the refill after a reject all call
 * this, so the owner's cap is enforced identically everywhere: a brand never
 * has more than DRIVE_PULL_LIMIT (20) Drive clips waiting for approval, and
 * a single pull never loads more than that.
 *
 * Each clip takes roughly 30–60 seconds (download, AI caption, ffmpeg
 * polish), so one call loads as many as fit inside `budgetMs` and leaves the
 * rest queued for the next call rather than risking the request timing out
 * half way through a clip.
 */
export async function topUpDriveLibrary(
  brand: DriveBrandRow,
  opts: { maxClips?: number; budgetMs?: number } = {},
): Promise<DriveTopUpResult> {
  const countWaiting = () =>
    prisma.contentItem.count({ where: { brandId: brand.id, status: 'PENDING_APPROVAL' } });

  let waiting = await countWaiting();
  if (brand.contentMode !== 'DRIVE_LIBRARY') return { queued: 0, loaded: 0, waiting, full: false, skipped: 'not-human-studio' };
  if (!brand.driveFolderId) return { queued: 0, loaded: 0, waiting, full: false, skipped: 'no-folder' };
  if (waiting >= DRIVE_PULL_LIMIT) return { queued: 0, loaded: 0, waiting, full: true };

  const connected = socialConnectionService.isConfigured
    ? await socialConnectionService.getConnectedAccount(brand.id, 'GOOGLE_DRIVE')
    : null;
  if (!connected) return { queued: 0, loaded: 0, waiting, full: false, skipped: 'drive-not-connected' };

  // Only goes back to Drive when the queue can't cover the free slots —
  // a refill after a reject usually finds the next clip already queued.
  const slots = DRIVE_PULL_LIMIT - waiting;
  const alreadyQueued = await prisma.driveSourceClip.count({ where: { brandId: brand.id, status: 'QUEUED' } });
  const queued =
    alreadyQueued < slots
      ? await syncDriveQueue(
          { id: brand.id, slug: brand.slug, driveFolderId: brand.driveFolderId },
          connected.composioConnectedAccountId,
        )
      : 0;

  const enabledPlatforms = JSON.parse(brand.enabledPlatforms) as Platform[];
  const { driveLibrary } = await buildAgentPipelineForBrand({
    id: brand.id,
    slug: brand.slug,
    niche: brand.niche,
    audience: brand.audience as Audience,
    renderStyle: brand.renderStyle,
    useAiBackground: brand.useAiBackground,
    driveFolderId: brand.driveFolderId,
    enabledPlatforms,
  });

  const maxClips = Math.min(opts.maxClips ?? DRIVE_PULL_LIMIT, DRIVE_PULL_LIMIT);
  const deadline = Date.now() + (opts.budgetMs ?? 60_000);
  let loaded = 0;
  while (loaded < maxClips && Date.now() < deadline) {
    // Re-counted every time rather than assumed: another pull may be
    // running alongside this one (hourly check + a click, two rejects).
    waiting = await countWaiting();
    if (waiting >= DRIVE_PULL_LIMIT) break;
    const item = await driveLibrary.ingestNext(enabledPlatforms[0] ?? 'YOUTUBE');
    if (!item) break;
    loaded++;
  }

  waiting = await countWaiting();
  return { queued, loaded, waiting, full: waiting >= DRIVE_PULL_LIMIT };
}

/**
 * After the owner rejects a Human Studio clip: takes the original file out
 * of the Drive folder (to Drive's trash — recoverable there for 30 days, so
 * a mis-tap isn't permanent) and writes what happened onto the item's
 * trail. Only ever touches a file this same brand pulled; an item that
 * didn't come from Drive is left alone. Never throws — the reject itself
 * has already been recorded and must stand either way.
 */
export async function removeRejectedClipFromDrive(
  brand: { id: string; slug: string },
  item: { id: string; rawAssetPath: string | null },
): Promise<'removed' | 'failed' | 'not-from-drive'> {
  try {
    const source = await driveFileForItem(brand.id, item.rawAssetPath);
    if (!source) return 'not-from-drive';

    const connected = socialConnectionService.isConfigured
      ? await socialConnectionService.getConnectedAccount(brand.id, 'GOOGLE_DRIVE')
      : null;
    const removed = connected
      ? await trashDriveFile(brand.slug, connected.composioConnectedAccountId, source.driveFileId)
      : false;

    if (removed) {
      await markDriveClipRejected(brand.id, source.driveFileId);
      await logActivity(
        item.id,
        'CEO',
        'Removed from your Drive folder',
        `"${source.fileName}" moved to the Drive trash — you can restore it there for 30 days`,
      );
      return 'removed';
    }
    await logActivity(
      item.id,
      'CEO',
      'Could not remove from your Drive folder',
      connected
        ? `Drive refused to move "${source.fileName}" to the trash — delete it by hand if you want it gone. It will not be pulled again either way.`
        : `Google Drive is not connected, so "${source.fileName}" is still in the folder. It will not be pulled again.`,
    );
    return 'failed';
  } catch (err) {
    console.error('[drive-top-up] removeRejectedClipFromDrive threw', brand.slug, err);
    return 'failed';
  }
}
