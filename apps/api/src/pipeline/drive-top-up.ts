import type { Audience, Platform } from '@baza/shared';
import { prisma } from '../prisma/client.js';
import { buildAgentPipelineForBrand, socialConnectionService } from '../bootstrap.js';
import {
  DRIVE_PULL_LIMIT,
  syncDriveQueue,
  syncPriorityQueue,
  driveFileForItem,
  markDriveClipRejected,
  recycleShuffledClips,
} from '../render/drive-source.js';
import { logActivity } from '../activity/activity-log.service.js';
import { ensureRulingsMatchNiche } from '../agents/niche-reset.js';

/** Most clips one pull will set aside as off-topic before stopping; the next pull carries on. */
const MAX_SET_ASIDE_PER_PULL = 8;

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
  /** Clips this pull set aside because they do not fit the brand's niche (see drive-library-ingest.service.ts). */
  setAside: number;
  /** Clips waiting for approval once this pull finished. */
  waiting: number;
  /** True when the brand already holds DRIVE_PULL_LIMIT clips, so nothing more was loaded. */
  full: boolean;
  /** Clips an earlier Reshuffle had set aside that this pull put back in line (the folder had nothing newer). */
  recycled?: number;
  /** Clips still in line once this pull finished — 0 with nothing loaded means the folder has nothing left to offer. */
  inLine?: number;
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
  if (brand.contentMode !== 'DRIVE_LIBRARY') return { queued: 0, loaded: 0, setAside: 0, waiting, full: false, skipped: 'not-human-studio' };
  if (!brand.driveFolderId) return { queued: 0, loaded: 0, setAside: 0, waiting, full: false, skipped: 'no-folder' };
  // Never load on the strength of a verdict given for a niche the brand no longer has.
  await ensureRulingsMatchNiche(brand.id);
  if (waiting >= DRIVE_PULL_LIMIT) return { queued: 0, loaded: 0, setAside: 0, waiting, full: true };

  const connected = socialConnectionService.isConfigured
    ? await socialConnectionService.getConnectedAccount(brand.id, 'GOOGLE_DRIVE')
    : null;
  if (!connected) return { queued: 0, loaded: 0, setAside: 0, waiting, full: false, skipped: 'drive-not-connected' };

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
      : // Enough in line already, but a priority video may have been added since: it goes first.
        await syncPriorityQueue(brand, connected.composioConnectedAccountId);
  // Priority videos skipped with an earlier Reshuffle also come before any general one.
  const priorityInLine = await prisma.driveSourceClip.count({ where: { brandId: brand.id, status: 'QUEUED', isPriority: true } });
  const priorityBack = priorityInLine < slots ? await recycleShuffledClips(brand.id, slots - priorityInLine, new Date(), true) : 0;
  // The folder could not cover the free places with videos the owner has
  // not seen: clips an earlier Reshuffle set aside get their turn again.
  // (Rejected clips never do — see recycleShuffledClips.)
  const inQueue = alreadyQueued + queued + priorityBack;
  const recycled = priorityBack + (inQueue < slots ? await recycleShuffledClips(brand.id, slots - inQueue) : 0);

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
  let setAside = 0;
  // A clip that fails the niche check costs a download and one AI look but
  // fills no slot, so the loop carries on to the next one — bounded, so a
  // folder full of unrelated footage cannot run up a bill in one pull.
  while (loaded < maxClips && setAside < MAX_SET_ASIDE_PER_PULL && Date.now() < deadline) {
    // Re-counted every time rather than assumed: another pull may be
    // running alongside this one (hourly check + a click, two rejects).
    waiting = await countWaiting();
    if (waiting >= DRIVE_PULL_LIMIT) break;
    const outcome = await driveLibrary.ingestNext(enabledPlatforms[0] ?? 'YOUTUBE');
    if (!outcome) break;
    // The niche agent could not be reached: nothing is loaded unchecked,
    // and the next pull tries again.
    if (outcome.kind === 'not-judged') break;
    if (outcome.kind === 'off-topic') setAside++;
    else loaded++;
  }

  waiting = await countWaiting();
  const inLine = await prisma.driveSourceClip.count({ where: { brandId: brand.id, status: 'QUEUED' } });
  return { queued, loaded, setAside, waiting, full: waiting >= DRIVE_PULL_LIMIT, recycled, inLine };
}

/**
 * After the owner rejects a Human Studio clip: remembers that this Drive
 * file was turned down, so it is never drafted again, and says so on the
 * item's trail. The file itself stays exactly where it is — a reject only
 * ever happens inside the app, and nothing here deletes, moves or trashes
 * anything in the owner's Drive (owner's rule, 2026-12-06). Never throws:
 * the reject has already been recorded and must stand either way.
 */
export async function noteRejectedDriveClip(
  brand: { id: string; slug: string },
  item: { id: string; rawAssetPath: string | null },
): Promise<'noted' | 'not-from-drive' | 'failed'> {
  try {
    const source = await driveFileForItem(brand.id, item.rawAssetPath);
    if (!source) return 'not-from-drive';
    await markDriveClipRejected(brand.id, source.driveFileId);
    await logActivity(
      item.id,
      'CEO',
      'Rejected in the app only',
      `"${source.fileName}" is still in your Drive folder, untouched. It will not be loaded here again.`,
    );
    return 'noted';
  } catch (err) {
    console.error('[drive-top-up] noteRejectedDriveClip threw', brand.slug, err);
    return 'failed';
  }
}
