import { Composio } from '@composio/core';
import { prisma } from '../prisma/client.js';
import { composioDriveLister, contentFingerprint, driveListerForTests, duplicateReason, withTimeout, type DriveListedFile } from './drive-listing.js';
import { syncDeepDriveQueue } from './drive-deep-scan.js';
import { looksLikePhoto, photoToClip } from './photo-to-clip.js';
import { brandDriveFolderIds } from './drive-folders.js';
import { syncPriorityFolders } from './drive-priority.js';

const VIDEO_ONLY_Q = "mimeType contains 'video/' and trashed = false";

/**
 * The owner's cap (2026-12-06): a brand never has more than this many Drive
 * videos loaded for review at once, and one pull never takes more than this
 * many new files from the folder. Used for the queue here and for the
 * "waiting for approval" count wherever clips are ingested.
 */
export const DRIVE_PULL_LIMIT = 20;
/** Files asked for per listing call. Larger than the limit so files already pulled don't hide newer ones behind them. */
const LIST_PAGE_SIZE = 100;
/** Stops a very large folder from being walked forever in one pull. */
const MAX_LIST_PAGES = 10;
const DOWNLOAD_TIMEOUT_MS = 20_000;

/**
 * A Drive often holds the same video two or three times (seen live,
 * 2026-12-09: a dozen clips each stored three times under one name). Left
 * alone, every copy is looked at, loaded and offered for approval — the
 * owner rejected one video three times over. Of each set of identical
 * files this keeps one and marks the rest DUPLICATE:
 *  - a copy already loaded, rejected by the owner, set aside or skipped
 *    with Reshuffle stands for the whole set — the others are never queued
 *    behind it;
 *  - otherwise one queued copy is kept — one the agent has already matched
 *    if there is one, else the first.
 * A clip the owner asked for by hand ("Bring it in anyway") is never
 * marked. Nothing in Drive is touched; this is bookkeeping only.
 */
export async function setAsideDuplicates(brandId: string): Promise<number> {
  try {
    return await prisma.$executeRaw`
      UPDATE "DriveSourceClip" d
      SET status = 'DUPLICATE', "usedAt" = now(), "screeningSince" = NULL,
          "skipReason" = 'Another copy of a video this brand already has (' || o."fileName" || ').'
      FROM "DriveSourceClip" o
      WHERE d."brandId" = ${brandId} AND d.status = 'QUEUED' AND d."forceInclude" = false
        AND d."contentHash" IS NOT NULL AND d."contentHash" <> ''
        AND o.id = (
          SELECT k.id FROM "DriveSourceClip" k
          WHERE k."brandId" = d."brandId" AND k."contentHash" = d."contentHash" AND k.status <> 'DUPLICATE'
          ORDER BY CASE k.status WHEN 'USED' THEN 0 WHEN 'REJECTED' THEN 1 WHEN 'OFF_TOPIC' THEN 2 WHEN 'SHUFFLED' THEN 3 ELSE 4 END,
                   k."isPriority" DESC, k."forceInclude" DESC, CASE WHEN k."nicheVerdict" = 'MATCH' THEN 0 ELSE 1 END, k."createdAt", k.id
          LIMIT 1
        )
        AND o.id <> d.id`;
  } catch (err) {
    console.error('[drive-source] setAsideDuplicates threw', brandId, err);
    return 0;
  }
}

/**
 * Brand-supplied video clips from Google Drive (Composio's `googledrive`
 * toolkit, same `@composio/core` client already used for YouTube/Gemini —
 * no separate API key). Opt-in per brand (Brand.driveFolderId) and only
 * does anything once the brand has also connected GOOGLE_DRIVE
 * (SocialConnectionService) — same per-brand Composio "user" convention
 * (brand.slug) everything else in this app uses.
 *
 * Split into three steps so each can be bounded/best-effort on its own:
 *  - syncDriveQueue: lists the folder and queues new files. Listing can be
 *    slow/paginated, so it's called from its own cron tick (drive-sync),
 *    never from inside a render.
 *  - claimNextDriveClip: FIFO-claims one already-queued row — a fast,
 *    Prisma-only read+update, cheap enough to call from inside render().
 *  - downloadDriveClip: fetches the claimed file's real bytes — the one
 *    step with real network/time cost inside the render step itself.
 *
 * Like gemini-image-background.ts and pixabay-footage.ts, every function
 * here is best-effort: any failure (no key, no connection, bad folder,
 * timeout) returns null/0 rather than throwing, so a flaky Drive call
 * never fails a render — the renderer just falls through to its next
 * background source instead.
 */
export async function syncDriveQueue(
  brand: { id: string; slug: string; driveFolderId: string },
  connectedAccountId: string,
): Promise<number> {
  // Human Studio brands look through every folder inside the chosen one,
  // newest first, a few per folder (drive-deep-scan.ts). The whole of
  // "My Drive" ('root') is left as it was: looking through everything in
  // the account would mix every business into one brand.
  // A brand can use more than one folder (drive-folders.ts); every caller
  // passes the main one, the others are read from the brand here.
  let folderIds = [brand.driveFolderId];
  if (brand.driveFolderId !== 'root') {
    try {
      const mode = await prisma.brand.findUnique({ where: { id: brand.id }, select: { contentMode: true, extraDriveFolders: true } });
      if (mode) folderIds = brandDriveFolderIds({ driveFolderId: brand.driveFolderId, extraDriveFolders: mode.extraDriveFolders });
      if (mode?.contentMode === 'DRIVE_LIBRARY') {
        const lister = driveListerForTests() ?? (await composioDriveLister(brand.slug, connectedAccountId));
        if (!lister) return 0;
        const first = await syncPriorityFolders(brand.id, async () => lister, DRIVE_PULL_LIMIT);
        const added = first + (await syncDeepDriveQueue({ ...brand, driveFolderIds: folderIds }, lister, { limit: DRIVE_PULL_LIMIT }));
        await setAsideDuplicates(brand.id);
        return added;
      }
    } catch (err) {
      console.error('[drive-source] deep search threw', brand.slug, err);
      return 0;
    }
  }

  const apiKey = process.env.COMPOSIO_API_KEY;
  if (!apiKey) return 0;
  try {
    // Never holds more than DRIVE_PULL_LIMIT clips in the queue: a pull only
    // takes what's needed to fill it back up, so a folder of hundreds of
    // videos can't flood a brand in one go.
    const alreadyQueued = await prisma.driveSourceClip.count({ where: { brandId: brand.id, status: 'QUEUED' } });
    const room = DRIVE_PULL_LIMIT - alreadyQueued;

    // Every file this brand has ever pulled (queued, used, or rejected) —
    // the listing is walked past these to reach files not seen before.
    const knownRows = await prisma.driveSourceClip.findMany({
      where: { brandId: brand.id },
      select: { driveFileId: true, contentHash: true, fileName: true },
    });
    const known = new Set(knownRows.map((clip) => clip.driveFileId));
    // Files pulled before fingerprints existed — filled in as the listing passes them.
    const needHash = new Set(knownRows.filter((clip) => clip.contentHash === null).map((clip) => clip.driveFileId));
    const seenContent = new Map<string, string>();
    for (const clip of knownRows) if (clip.contentHash) seenContent.set(clip.contentHash, clip.fileName);
    if (room <= 0 && needHash.size === 0) return 0;

    const composio = new Composio({ apiKey });
    // Composio's session auto-discovery by userId doesn't reliably find an
    // existing connected account (confirmed empirically — it threw "No
    // active connection found" even for a genuinely ACTIVE account) — the
    // connected account has to be wired in explicitly.
    const session = await composio.create(brand.slug, {
      toolkits: ['googledrive'],
      connectedAccounts: { googledrive: connectedAccountId },
    });

    let added = 0;
    let pageToken: string | undefined;
    let reachedEnd = false;
    for (let page = 0; page < MAX_LIST_PAGES && (added < room || needHash.size > 0); page++) {
      const result = await withTimeout(
        session.execute('GOOGLEDRIVE_FIND_FILE', {
          // One folder: Drive's own folder filter, as always. Several: one
          // listing across all of them, oldest first, so no folder is left
          // waiting behind another.
          ...(folderIds.length === 1
            ? { folder_id: folderIds[0], q: VIDEO_ONLY_Q }
            : { q: `(${folderIds.map((id) => `'${id}' in parents`).join(' or ')}) and ${VIDEO_ONLY_Q}` }),
          fields: 'nextPageToken,files(id,name,md5Checksum,size)',
          pageSize: LIST_PAGE_SIZE,
          orderBy: 'createdTime',
          ...(pageToken ? { pageToken } : {}),
        }),
        15_000,
        'Drive folder listing',
      );
      if (result.resultType !== 'completed') {
        console.error('[drive-source] syncDriveQueue: tool call did not complete', brand.slug, result);
        break;
      }
      const data = result.data as { files?: DriveListedFile[]; nextPageToken?: string } | undefined;
      for (const file of data?.files ?? []) {
        const content = contentFingerprint(file);
        if (known.has(file.id)) {
          if (needHash.delete(file.id)) {
            await prisma.driveSourceClip
              .updateMany({ where: { brandId: brand.id, driveFileId: file.id, contentHash: null }, data: { contentHash: content } })
              .catch(() => undefined);
            if (content && !seenContent.has(content)) seenContent.set(content, file.name);
          }
          continue;
        }
        if (added >= room) continue;
        // The same video uploaded to Drive a second time: remembered (so
        // the listing walks past it) but never queued, looked at or loaded.
        const copyOf = content ? seenContent.get(content) : undefined;
        const inserted = await prisma.driveSourceClip
          .create({
            data: copyOf
              ? { brandId: brand.id, driveFileId: file.id, fileName: file.name, contentHash: content, status: 'DUPLICATE', usedAt: new Date(), skipReason: duplicateReason(copyOf) }
              : { brandId: brand.id, driveFileId: file.id, fileName: file.name, contentHash: content, status: 'QUEUED' },
          })
          .catch(() => null); // unique(brandId, driveFileId) — a concurrent pull got there first
        if (inserted && !copyOf) added++;
        if (content && !copyOf) seenContent.set(content, file.name);
        known.add(file.id);
      }
      pageToken = data?.nextPageToken || undefined;
      if (!pageToken) {
        reachedEnd = true;
        break;
      }
    }
    // The whole folder was listed and these were not in it (moved, or no
    // longer a video): stop asking, so the listing is not walked every time.
    if (reachedEnd && needHash.size > 0) {
      await prisma.driveSourceClip
        .updateMany({ where: { brandId: brand.id, driveFileId: { in: [...needHash] }, contentHash: null }, data: { contentHash: '' } })
        .catch(() => undefined);
    }
    await setAsideDuplicates(brand.id);
    return added;
  } catch (err) {
    console.error('[drive-source] syncDriveQueue threw', brand.slug, err);
    return 0;
  }
}

/**
 * Only the quick look at the brand's priority folders (drive-priority.ts) —
 * for a pull that already has enough general clips in line. Best-effort.
 */
export async function syncPriorityQueue(brand: { id: string; slug: string }, connectedAccountId: string): Promise<number> {
  try {
    return await syncPriorityFolders(
      brand.id,
      async () => driveListerForTests() ?? (await composioDriveLister(brand.slug, connectedAccountId)),
      DRIVE_PULL_LIMIT,
    );
  } catch (err) {
    console.error('[drive-source] syncPriorityQueue threw', brand.slug, err);
    return 0;
  }
}

/**
 * Lists the direct subfolders of one Drive folder (pass 'root' for the top
 * level of "My Drive"), so the brand page can offer a real click-in folder
 * browser — Drive A → Folder Aaa → Abb — instead of one flat list of every
 * folder in the account. Best-effort like everything else here: any failure
 * just comes back as an empty list rather than throwing.
 */
export async function listDriveFolderChildren(
  brandSlug: string,
  connectedAccountId: string,
  parentId: string,
): Promise<{ id: string; name: string }[]> {
  const apiKey = process.env.COMPOSIO_API_KEY;
  if (!apiKey) return [];
  try {
    const composio = new Composio({ apiKey });
    const session = await composio.create(brandSlug, {
      toolkits: ['googledrive'],
      connectedAccounts: { googledrive: connectedAccountId },
    });
    // Every page, not just the first 100: a big Drive has more folders at one level than one page holds.
    const files: { id: string; name: string }[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < 5; page++) {
      const result = await withTimeout(
        session.execute('GOOGLEDRIVE_FIND_FILE', {
          folder_id: parentId,
          q: "mimeType = 'application/vnd.google-apps.folder' and trashed = false",
          fields: 'nextPageToken,files(id,name)',
          pageSize: 1000,
          orderBy: 'name_natural',
          ...(pageToken ? { pageToken } : {}),
        }),
        15_000,
        'Drive folder children list',
      );
      if (result.resultType !== 'completed') {
        console.error('[drive-source] listDriveFolderChildren: tool call did not complete', brandSlug, result);
        if (page === 0) return [];
        break;
      }
      const data = result.data as { files?: { id: string; name: string }[]; nextPageToken?: string } | undefined;
      files.push(...(data?.files ?? []));
      pageToken = data?.nextPageToken;
      if (!pageToken) break;
    }
    return files.map((f) => ({ id: f.id, name: f.name }));
  } catch (err) {
    console.error('[drive-source] listDriveFolderChildren threw', brandSlug, err);
    return [];
  }
}

/**
 * Names of particular Drive folders, looked up by id — for folders a brand
 * uses that the short folder list (listDriveFolders) did not reach, so the
 * brand page can show a name instead of an id. Read-only; best-effort: a
 * folder that cannot be looked up is simply left out.
 */
export async function driveFolderNamesById(
  brandSlug: string,
  connectedAccountId: string,
  folderIds: string[],
): Promise<{ id: string; name: string }[]> {
  const apiKey = process.env.COMPOSIO_API_KEY;
  const ids = [...new Set(folderIds.filter((id) => id && id !== 'root'))].slice(0, 10);
  if (!apiKey || ids.length === 0) return [];
  try {
    const composio = new Composio({ apiKey });
    const session = await composio.create(brandSlug, {
      toolkits: ['googledrive'],
      connectedAccounts: { googledrive: connectedAccountId },
    });
    const found = await Promise.all(
      ids.map(async (id) => {
        try {
          const result = await withTimeout(
            session.execute('GOOGLEDRIVE_GET_FILE_METADATA', { fileId: id, fields: 'id,name' }),
            8_000,
            'Drive folder name',
          );
          if (result.resultType !== 'completed') return null;
          const name = (result.data as { name?: unknown } | undefined)?.name;
          return typeof name === 'string' && name ? { id, name } : null;
        } catch {
          return null;
        }
      }),
    );
    return found.filter((f): f is { id: string; name: string } => f !== null);
  } catch (err) {
    console.error('[drive-source] driveFolderNamesById threw', brandSlug, err);
    return [];
  }
}

/**
 * Lists the connected Drive account's folders (any depth, not just root) so
 * the brand edit form can offer a real picker instead of asking the operator
 * to copy a folder ID out of a Drive URL. Best-effort like everything else
 * here — an empty array just means the form falls back to the manual field.
 */
export async function listDriveFolders(
  brandSlug: string,
  connectedAccountId: string,
): Promise<{ id: string; name: string }[]> {
  const apiKey = process.env.COMPOSIO_API_KEY;
  if (!apiKey) return [];
  try {
    const composio = new Composio({ apiKey });
    const session = await composio.create(brandSlug, {
      toolkits: ['googledrive'],
      connectedAccounts: { googledrive: connectedAccountId },
    });
    const result = await withTimeout(
      session.execute('GOOGLEDRIVE_FIND_FILE', {
        q: "mimeType = 'application/vnd.google-apps.folder' and trashed = false",
        fields: 'files(id,name)',
        pageSize: 100,
        orderBy: 'name',
      }),
      15_000,
      'Drive folder list',
    );
    if (result.resultType !== 'completed') {
      console.error('[drive-source] listDriveFolders: tool call did not complete', brandSlug, result);
      return [];
    }
    const files = (result.data as { files?: { id: string; name: string }[] } | undefined)?.files ?? [];
    return files.map((f) => ({ id: f.id, name: f.name }));
  } catch (err) {
    console.error('[drive-source] listDriveFolders threw', brandSlug, err);
    return [];
  }
}

/**
 * FIFO-claims (marks USED) the oldest queued clip for this brand, or null if
 * the queue is empty. The claim itself is a conditional update, so two pulls
 * running at once (the hourly check, a manual pull, a refill after a
 * reject) can never both take the same clip and draft it twice.
 */
export async function claimNextDriveClip(
  brandId: string,
): Promise<{ driveFileId: string; fileName: string; folderName: string | null; forceInclude: boolean; nicheVerdict: string | null; isPhoto: boolean; isPriority: boolean; trendAngle: string | null } | null> {
  try {
    for (let attempt = 0; attempt < 5; attempt++) {
      const next = await prisma.driveSourceClip.findFirst({
        where: { brandId, status: 'QUEUED', OR: [{ screeningSince: null }, { screeningSince: { lt: new Date(Date.now() - SCREENING_CLAIM_MS) } }] },
        // Priority folders come before everything (drive-priority.ts). Then
        // a clip the owner asked for by hand ("Bring it in anyway") goes
        // first, then clips the niche agent has already passed, then the rest.
        // Among the rest, the file added to Drive most recently (deep search) comes first.
        orderBy: [
          { isPriority: 'desc' },
          { forceInclude: 'desc' },
          { nicheCheckedAt: { sort: 'asc', nulls: 'last' } },
          { driveCreatedAt: { sort: 'desc', nulls: 'last' } },
          { createdAt: 'asc' },
        ],
      });
      if (!next) return null;
      const claimed = await prisma.driveSourceClip.updateMany({
        where: { id: next.id, status: 'QUEUED' },
        data: { status: 'USED', usedAt: new Date(), screeningSince: null },
      });
      if (claimed.count === 1) {
        return { driveFileId: next.driveFileId, fileName: next.fileName, folderName: next.folderName, forceInclude: next.forceInclude, nicheVerdict: next.nicheVerdict, isPhoto: next.isPhoto, isPriority: next.isPriority, trendAngle: next.trendAngle };
      }
    }
    return null;
  } catch {
    return null;
  }
}

/** How long the niche agent may hold a clip it is looking at before the claim counts as lost. */
const SCREENING_CLAIM_MS = 10 * 60_000;

/**
 * Hands the niche agent the oldest queued clip it has not judged yet, and
 * marks it as being looked at so two passes never take the same one. Clips
 * the owner asked for by hand are never screened.
 */
export async function claimClipForScreening(brandId: string): Promise<{ id: string; driveFileId: string; fileName: string } | null> {
  try {
    const stale = new Date(Date.now() - SCREENING_CLAIM_MS);
    for (let attempt = 0; attempt < 5; attempt++) {
      const next = await prisma.driveSourceClip.findFirst({
        where: {
          brandId,
          status: 'QUEUED',
          forceInclude: false,
          isPriority: false,
          nicheVerdict: null,
          OR: [{ screeningSince: null }, { screeningSince: { lt: stale } }],
        },
        // A clip that was taken before and never judged (its download
        // failed) goes behind the ones not tried yet, so it cannot hold
        // up the line.
        orderBy: [{ screeningSince: { sort: 'asc', nulls: 'first' } }, { driveCreatedAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'asc' }],
      });
      if (!next) return null;
      const claimed = await prisma.driveSourceClip.updateMany({
        where: { id: next.id, status: 'QUEUED', nicheVerdict: null, OR: [{ screeningSince: null }, { screeningSince: { lt: stale } }] },
        data: { screeningSince: new Date() },
      });
      if (claimed.count === 1) return { id: next.id, driveFileId: next.driveFileId, fileName: next.fileName };
    }
    return null;
  } catch {
    return null;
  }
}

/** The agent could not look at the clip this time (download failed) — it goes back in line untouched. */
export async function releaseScreeningClaim(clipId: string): Promise<void> {
  await prisma.driveSourceClip.updateMany({ where: { id: clipId }, data: { screeningSince: null } }).catch(() => undefined);
}

/**
 * Stores the niche agent's ruling on a file. A match stays queued, now
 * first in line to be loaded. Anything else leaves the queue for the "Not
 * on topic" list — the file in Drive is never touched either way.
 */
export async function recordNicheRuling(
  brandId: string,
  driveFileId: string,
  ruling: { verdict: 'MATCH' | 'UNSURE' | 'NO_MATCH'; sees: string; reason: string; model: string },
): Promise<void> {
  const judged = {
    nicheVerdict: ruling.verdict,
    nicheSees: ruling.sees.slice(0, 200) || null,
    nicheCheckedAt: new Date(),
    nicheModel: ruling.model || null,
    screeningSince: null,
  };
  await prisma.driveSourceClip
    .updateMany({
      // A clip marked as an extra copy while it was being looked at stays one.
      where: { brandId, driveFileId, status: { not: 'DUPLICATE' } },
      data:
        ruling.verdict === 'MATCH'
          ? judged
          : { ...judged, status: 'OFF_TOPIC', skipReason: ruling.reason.slice(0, 240) || null, usedAt: new Date() },
    })
    .catch(() => undefined);
}

/** A clip that was taken for loading but could not be judged this time goes back in line, as if it had never been taken. */
export async function returnClipToQueue(brandId: string, driveFileId: string): Promise<void> {
  await prisma.driveSourceClip
    .updateMany({ where: { brandId, driveFileId, status: 'USED' }, data: { status: 'QUEUED', usedAt: null } })
    .catch(() => undefined);
}

/**
 * The owner removed a waiting clip as off-niche (the "Remove off-niche
 * clips" button). It joins the "Not on topic" list, where it can still be
 * brought back, and becomes an example the niche agent learns from. The
 * Drive file is not touched.
 */
export async function markDriveClipOwnerRemoved(brandId: string, driveFileId: string, reason: string): Promise<void> {
  await prisma.driveSourceClip
    .updateMany({
      where: { brandId, driveFileId },
      data: { status: 'OFF_TOPIC', ownerSaidNo: true, forceInclude: false, skipReason: reason.slice(0, 240) || null, usedAt: new Date() },
    })
    .catch(() => undefined);
}

/** The Drive file id inside a stored original's address (".../<driveFileId>-raw.mp4"), or null. */
export function driveFileIdFromAssetPath(rawAssetPath: string | null | undefined): string | null {
  return rawAssetPath?.match(/\/([A-Za-z0-9_-]{10,})-raw\.mp4(?:[?#].*)?$/)?.[1] ?? null;
}

/**
 * Which Drive file a Human Studio item was made from. Not stored on the item
 * itself — the original footage is saved as ".../<driveFileId>-raw.mp4"
 * (drive-library-ingest.service.ts), so it is read back from there, and only
 * believed if this same brand really pulled a file with that id.
 */
export async function driveFileForItem(
  brandId: string,
  rawAssetPath: string | null,
): Promise<{ driveFileId: string; fileName: string; forceInclude: boolean } | null> {
  const driveFileId = driveFileIdFromAssetPath(rawAssetPath);
  if (!driveFileId) return null;
  const clip = await prisma.driveSourceClip.findUnique({
    where: { brandId_driveFileId: { brandId, driveFileId } },
  });
  return clip ? { driveFileId: clip.driveFileId, fileName: clip.fileName, forceInclude: clip.forceInclude || clip.isPriority } : null;
}

/**
 * Records that the owner rejected a pulled file, so it is never drafted
 * again. The file itself is not touched — nothing in this app deletes,
 * moves or trashes anything in the owner's Drive (owner's rule, 2026-12-06).
 */
export async function markDriveClipRejected(brandId: string, driveFileId: string): Promise<void> {
  await prisma.driveSourceClip
    .updateMany({ where: { brandId, driveFileId }, data: { status: 'REJECTED' } })
    .catch(() => undefined);
}

/**
 * Records that the niche check set a pulled file aside (Human Studio only).
 * Same promise as a reject: the row keeps the file from being queued again,
 * and the file itself is never touched.
 */
export async function markDriveClipOffTopic(brandId: string, driveFileId: string, reason: string): Promise<void> {
  await prisma.driveSourceClip
    .updateMany({ where: { brandId, driveFileId }, data: { status: 'OFF_TOPIC', skipReason: reason.slice(0, 240) || null } })
    .catch(() => undefined);
}

/** The clips the niche agent set aside for this brand, newest first — the owner's "Not on topic" list. */
export async function listOffTopicDriveClips(
  brandId: string,
  limit = 30,
): Promise<Array<{ id: string; fileName: string; skipReason: string | null; nicheVerdict: string | null; nicheSees: string | null }>> {
  return prisma.driveSourceClip.findMany({
    where: { brandId, status: 'OFF_TOPIC' },
    orderBy: { usedAt: 'desc' },
    take: limit,
    select: { id: true, fileName: true, skipReason: true, nicheVerdict: true, nicheSees: true },
  });
}

/**
 * The owner overruling the niche check on one set-aside clip: it goes back
 * in the queue, ahead of everything else, and is not checked again. Scoped
 * to the brand so one brand can never requeue another's file. Returns
 * whether a clip was actually requeued.
 */
export async function requeueOffTopicDriveClip(brandId: string, clipId: string): Promise<{ fileName: string } | null> {
  const clip = await prisma.driveSourceClip.findFirst({ where: { id: clipId, brandId, status: 'OFF_TOPIC' } });
  if (!clip) return null;
  const updated = await prisma.driveSourceClip.updateMany({
    where: { id: clip.id, brandId, status: 'OFF_TOPIC' },
    data: { status: 'QUEUED', forceInclude: true, ownerSaidNo: false, usedAt: null, screeningSince: null },
  });
  return updated.count === 1 ? { fileName: clip.fileName } : null;
}

/** A clip set aside by Reshuffle stays out of sight at least this long, unless a later Reshuffle asks for it sooner. */
export const SHUFFLE_REST_MS = 24 * 60 * 60_000;

/**
 * Brings clips that a Reshuffle set aside back into the queue — only ever
 * called when the folder has nothing newer to offer (drive-top-up.ts), so a
 * video the owner skipped comes round again after everything else has had
 * its turn. Never the batch the latest Reshuffle just removed: those stay
 * away until the owner reshuffles again or a day has passed. A REJECTED
 * clip is never touched here — a reject is for good. A returning clip
 * keeps the niche agent's ruling, so it is not looked at a second time.
 */
export async function recycleShuffledClips(brandId: string, want: number, now = new Date(), priorityOnly = false): Promise<number> {
  if (want <= 0) return 0;
  try {
    const brand = await prisma.brand.findUnique({ where: { id: brandId }, select: { reshuffledAt: true } });
    const rested = new Date(now.getTime() - SHUFFLE_REST_MS);
    const eligible = await prisma.driveSourceClip.findMany({
      where: {
        brandId,
        status: 'SHUFFLED',
        ...(priorityOnly ? { isPriority: true } : {}),
        OR: [
          { shuffledAt: null },
          { shuffledAt: { lt: rested } },
          ...(brand?.reshuffledAt ? [{ shuffledAt: { lt: brand.reshuffledAt } }] : []),
        ],
      },
      orderBy: [{ isPriority: 'desc' }, { shuffledAt: { sort: 'asc', nulls: 'first' } }, { createdAt: 'asc' }],
      take: want,
      select: { id: true },
    });
    if (eligible.length === 0) return 0;
    const back = await prisma.driveSourceClip.updateMany({
      where: { id: { in: eligible.map((clip) => clip.id) }, brandId, status: 'SHUFFLED' },
      data: { status: 'QUEUED', usedAt: null, screeningSince: null },
    });
    return back.count;
  } catch (err) {
    console.error('[drive-source] recycleShuffledClips threw', brandId, err);
    return 0;
  }
}

/** Downloads one claimed clip's real bytes. */
export async function downloadDriveClip(
  brandSlug: string,
  driveFileId: string,
  connectedAccountId: string,
): Promise<Buffer | null> {
  const apiKey = process.env.COMPOSIO_API_KEY;
  if (!apiKey) return null;
  try {
    const composio = new Composio({ apiKey });
    const session = await composio.create(brandSlug, {
      toolkits: ['googledrive'],
      connectedAccounts: { googledrive: connectedAccountId },
    });
    const result = await withTimeout(
      session.execute('GOOGLEDRIVE_DOWNLOAD_FILE', { fileId: driveFileId }),
      DOWNLOAD_TIMEOUT_MS,
      'Drive clip download',
    );
    if (result.resultType !== 'completed') return null;
    const fileUrl = (result.data as { downloaded_file_content?: { s3url?: string } } | undefined)
      ?.downloaded_file_content?.s3url;
    if (!fileUrl) return null;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
    try {
      const res = await fetch(fileUrl, { signal: controller.signal });
      if (!res.ok) return null;
      const bytes = Buffer.from(await res.arrayBuffer());
      // A photo (Human Studio offers those too) becomes a short moving clip
      // here, so everything after this — the niche check, captions, the
      // finishing pass, the editor, publishing — gets a video as always.
      return looksLikePhoto(bytes) ? await photoToClip(bytes) : bytes;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}
