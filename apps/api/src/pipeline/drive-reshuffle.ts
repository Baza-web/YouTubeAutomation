import { prisma } from '../prisma/client.js';
import { DRIVE_PULL_LIMIT, driveFileIdFromAssetPath } from '../render/drive-source.js';

/** How long after a Reshuffle the brand page keeps loading replacements by itself. */
export const RESHUFFLE_FILL_WINDOW_MS = 45 * 60_000;

export interface ReshuffleResult {
  /** Waiting videos taken off the review list. */
  removed: number;
  /** Waiting videos left where they were (already posted somewhere, or not from the Drive folder). */
  kept: number;
  /** Of those, how many stayed because they come from a priority folder and nothing newer is there to replace them. */
  keptPriority?: number;
  /** Set when nothing was done. */
  skipped?: 'not-human-studio' | 'no-folder';
}

/**
 * The "Reshuffle" button on a Human Studio brand: the videos waiting for
 * approval are taken off the review list so a fresh set can load in their
 * place (topUpDriveLibrary fills the list back up).
 *
 * A reshuffle is not a reject. The videos it removes were never decided
 * on, so:
 *  - nothing is recorded as rejected and nothing is taught to the niche
 *    agent — only a real approve or reject does that;
 *  - their Drive clips are parked as SHUFFLED rather than REJECTED. They
 *    stay out of the way while the folder still has videos the owner has
 *    not seen, and come round again afterwards (recycleShuffledClips);
 *  - the draft title and caption written for them are dropped, and written
 *    afresh if the clip is loaded again.
 *
 * Only a video that is purely waiting is removed. One that is also live or
 * scheduled on another social (a card from a several-socials approval), or
 * that has ever been sent to a platform, stays on the list. Nothing in the
 * owner's Drive is touched.
 */
export async function reshuffleDriveLibrary(
  brand: { id: string; contentMode: string; driveFolderId: string | null },
  now = new Date(),
): Promise<ReshuffleResult> {
  if (brand.contentMode !== 'DRIVE_LIBRARY') return { removed: 0, kept: 0, skipped: 'not-human-studio' };
  if (!brand.driveFolderId) return { removed: 0, kept: 0, skipped: 'no-folder' };

  // The same 20 the review list shows (brand-engine.tsx: priority videos, then newest first).
  const list = await prisma.contentItem.findMany({
    where: { brandId: brand.id, status: 'PENDING_APPROVAL' },
    orderBy: { createdAt: 'desc' },
    select: { id: true, rawAssetPath: true, copyOfId: true, nicheVerdict: true, _count: { select: { publishLogs: true } } },
  });
  const waiting = list
    .sort((a, b) => Number(b.nicheVerdict === 'PRIORITY') - Number(a.nicheVerdict === 'PRIORITY'))
    .slice(0, DRIVE_PULL_LIMIT);
  if (waiting.length === 0) {
    // Nothing to remove — but the press still counts: clips set aside by an
    // earlier reshuffle are now old enough to come back.
    await prisma.brand.update({
      where: { id: brand.id },
      data: { reshuffledAt: now, reshuffleFillUntil: new Date(now.getTime() + RESHUFFLE_FILL_WINDOW_MS) },
    });
    return { removed: 0, kept: 0 };
  }

  const ids = waiting.map((item) => item.id);
  const copies = await prisma.contentItem.findMany({ where: { brandId: brand.id, copyOfId: { in: ids } }, select: { copyOfId: true } });
  const hasCopies = new Set(copies.map((copy) => copy.copyOfId));
  const fileIds = waiting.map((item) => driveFileIdFromAssetPath(item.rawAssetPath)).filter((value): value is string => !!value);
  const clips = await prisma.driveSourceClip.findMany({
    where: { brandId: brand.id, driveFileId: { in: fileIds } },
    select: { driveFileId: true, isPriority: true },
  });
  const ownClip = new Set(clips.map((clip) => clip.driveFileId));
  // Priority videos stay at the front: one is only swapped out when another
  // priority video, not shown yet, can take its place.
  const priority = new Set(clips.filter((clip) => clip.isPriority).map((clip) => clip.driveFileId));
  let priorityFresh =
    priority.size > 0 ? await prisma.driveSourceClip.count({ where: { brandId: brand.id, isPriority: true, status: { in: ['HELD', 'QUEUED'] } } }) : 0;
  let keptPriority = 0;

  const removable: Array<{ id: string; driveFileId: string }> = [];
  for (const item of waiting) {
    const driveFileId = driveFileIdFromAssetPath(item.rawAssetPath);
    if (!driveFileId || !ownClip.has(driveFileId)) continue; // not one of this brand's Drive clips
    if (item.copyOfId || hasCopies.has(item.id)) continue; // the video is in use on another social
    if (item._count.publishLogs > 0) continue; // it has been sent to a platform before
    if (priority.has(driveFileId) && priorityFresh-- <= 0) {
      keptPriority += 1;
      continue;
    }
    removable.push({ id: item.id, driveFileId });
  }

  const removed = await prisma.$transaction(async (tx) => {
    // Re-read inside the transaction: a video approved a moment ago stays.
    const still = await tx.contentItem.findMany({
      where: { id: { in: removable.map((item) => item.id) }, brandId: brand.id, status: 'PENDING_APPROVAL' },
      select: { id: true },
    });
    const stillIds = new Set(still.map((item) => item.id));
    const going = removable.filter((item) => stillIds.has(item.id));
    const goingIds = going.map((item) => item.id);
    if (goingIds.length > 0) {
      await tx.driveSourceClip.updateMany({
        where: { brandId: brand.id, driveFileId: { in: going.map((item) => item.driveFileId) }, status: 'USED' },
        data: { status: 'SHUFFLED', shuffledAt: now },
      });
      await tx.activityLogEntry.deleteMany({ where: { contentItemId: { in: goingIds } } });
      await tx.approvalDecision.deleteMany({ where: { contentItemId: { in: goingIds } } });
      await tx.contentItem.deleteMany({ where: { id: { in: goingIds }, brandId: brand.id, status: 'PENDING_APPROVAL' } });
    }
    await tx.brand.update({
      where: { id: brand.id },
      data: { reshuffledAt: now, reshuffleFillUntil: new Date(now.getTime() + RESHUFFLE_FILL_WINDOW_MS) },
    });
    return goingIds.length;
  });

  return { removed, kept: waiting.length - removed, ...(keptPriority > 0 ? { keptPriority } : {}) };
}

/** The page stops loading replacements by itself: the list is full again, or the folder has nothing left to offer. */
export async function endReshuffleFill(brandId: string): Promise<void> {
  await prisma.brand.updateMany({ where: { id: brandId, reshuffleFillUntil: { not: null } }, data: { reshuffleFillUntil: null } }).catch(() => undefined);
}
