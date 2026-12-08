import { Composio } from '@composio/core';
import { prisma } from '../prisma/client.js';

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

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer!);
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
  const apiKey = process.env.COMPOSIO_API_KEY;
  if (!apiKey) return 0;
  try {
    // Never holds more than DRIVE_PULL_LIMIT clips in the queue: a pull only
    // takes what's needed to fill it back up, so a folder of hundreds of
    // videos can't flood a brand in one go.
    const alreadyQueued = await prisma.driveSourceClip.count({ where: { brandId: brand.id, status: 'QUEUED' } });
    const room = DRIVE_PULL_LIMIT - alreadyQueued;
    if (room <= 0) return 0;

    // Every file this brand has ever pulled (queued, used, or rejected) —
    // the listing is walked past these to reach files not seen before.
    const known = new Set(
      (await prisma.driveSourceClip.findMany({ where: { brandId: brand.id }, select: { driveFileId: true } })).map(
        (clip) => clip.driveFileId,
      ),
    );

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
    for (let page = 0; page < MAX_LIST_PAGES && added < room; page++) {
      const result = await withTimeout(
        session.execute('GOOGLEDRIVE_FIND_FILE', {
          folder_id: brand.driveFolderId,
          q: "mimeType contains 'video/' and trashed = false",
          fields: 'nextPageToken,files(id,name)',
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
      const data = result.data as { files?: { id: string; name: string }[]; nextPageToken?: string } | undefined;
      for (const file of data?.files ?? []) {
        if (added >= room) break;
        if (known.has(file.id)) continue;
        const inserted = await prisma.driveSourceClip
          .create({ data: { brandId: brand.id, driveFileId: file.id, fileName: file.name, status: 'QUEUED' } })
          .catch(() => null); // unique(brandId, driveFileId) — a concurrent pull got there first
        if (inserted) added++;
        known.add(file.id);
      }
      pageToken = data?.nextPageToken || undefined;
      if (!pageToken) break;
    }
    return added;
  } catch (err) {
    console.error('[drive-source] syncDriveQueue threw', brand.slug, err);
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
    const result = await withTimeout(
      session.execute('GOOGLEDRIVE_FIND_FILE', {
        folder_id: parentId,
        q: "mimeType = 'application/vnd.google-apps.folder' and trashed = false",
        fields: 'files(id,name)',
        pageSize: 100,
        orderBy: 'name',
      }),
      15_000,
      'Drive folder children list',
    );
    if (result.resultType !== 'completed') {
      console.error('[drive-source] listDriveFolderChildren: tool call did not complete', brandSlug, result);
      return [];
    }
    const files = (result.data as { files?: { id: string; name: string }[] } | undefined)?.files ?? [];
    return files.map((f) => ({ id: f.id, name: f.name }));
  } catch (err) {
    console.error('[drive-source] listDriveFolderChildren threw', brandSlug, err);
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
): Promise<{ driveFileId: string; fileName: string; forceInclude: boolean; nicheVerdict: string | null } | null> {
  try {
    for (let attempt = 0; attempt < 5; attempt++) {
      const next = await prisma.driveSourceClip.findFirst({
        where: { brandId, status: 'QUEUED', OR: [{ screeningSince: null }, { screeningSince: { lt: new Date(Date.now() - SCREENING_CLAIM_MS) } }] },
        // A clip the owner asked for by hand ("Bring it in anyway") goes
        // first, then clips the niche agent has already passed, then the rest.
        orderBy: [{ forceInclude: 'desc' }, { nicheCheckedAt: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }],
      });
      if (!next) return null;
      const claimed = await prisma.driveSourceClip.updateMany({
        where: { id: next.id, status: 'QUEUED' },
        data: { status: 'USED', usedAt: new Date(), screeningSince: null },
      });
      if (claimed.count === 1) {
        return { driveFileId: next.driveFileId, fileName: next.fileName, forceInclude: next.forceInclude, nicheVerdict: next.nicheVerdict };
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
          nicheVerdict: null,
          OR: [{ screeningSince: null }, { screeningSince: { lt: stale } }],
        },
        // A clip that was taken before and never judged (its download
        // failed) goes behind the ones not tried yet, so it cannot hold
        // up the line.
        orderBy: [{ screeningSince: { sort: 'asc', nulls: 'first' } }, { createdAt: 'asc' }],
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
      where: { brandId, driveFileId },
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
  const match = rawAssetPath?.match(/\/([A-Za-z0-9_-]{10,})-raw\.mp4(?:[?#].*)?$/);
  if (!match) return null;
  const clip = await prisma.driveSourceClip.findUnique({
    where: { brandId_driveFileId: { brandId, driveFileId: match[1]! } },
  });
  return clip ? { driveFileId: clip.driveFileId, fileName: clip.fileName, forceInclude: clip.forceInclude } : null;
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
      return Buffer.from(await res.arrayBuffer());
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}
