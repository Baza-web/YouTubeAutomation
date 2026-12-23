import { prisma } from '../prisma/client.js';
import { logActivity } from '../activity/activity-log.service.js';

/**
 * Owner's rule (2026-12-23): a video that came from the owner's Drive does
 * not need a second copy here for ever. 30 days after it was posted, the
 * site's own stored copy is removed. The original in Drive is never touched
 * (nothing here can reach Drive), and AI Studio videos are always kept,
 * because no other copy of those exists.
 *
 * What stays: the item, its caption, its post links, its cover photo and
 * rawAssetPath, which is how the app knows which Drive file it came from.
 * A removed video is an item with rawAssetPath set and assetPath null.
 */
export const KEEP_POSTED_VIDEO_DAYS = 30;
const DRIVE_MODES = ['DRIVE_LIBRARY', 'DRIVE_AUTO_POST'];
const BLOB_HOST_SUFFIX = '.public.blob.vercel-storage.com';
const FOLDER = 'drive-library/';

export interface StoredFile {
  url: string;
  uploadedAt: Date;
  size: number;
}

export interface VideoStore {
  list(prefix: string): Promise<StoredFile[]>;
  remove(urls: string[]): Promise<void>;
}

export interface PostedVideoCleanup {
  removed: number;
  files: number;
  bytes: number;
  /** Due, but something still needs the file (a copy not posted yet, an ad). */
  kept: number;
  failed: number;
}

const blobStore: VideoStore = {
  async list(prefix) {
    const { list } = await import('@vercel/blob');
    const files: StoredFile[] = [];
    let cursor: string | undefined;
    do {
      const page = await list({ prefix, cursor, limit: 500 });
      files.push(...page.blobs.map(({ url, uploadedAt, size }) => ({ url, uploadedAt, size })));
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);
    return files;
  },
  async remove(urls) {
    const { del } = await import('@vercel/blob');
    await del(urls);
  },
};

/** The path of a Drive video inside the site's own file store; null for anything else. */
export function storedDriveVideoPath(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    const path = decodeURIComponent(url.pathname).replace(/^\//, '');
    return url.protocol === 'https:' && url.hostname.endsWith(BLOB_HOST_SUFFIX) && path.startsWith(FOLDER) ? path : null;
  } catch {
    return null;
  }
}

/** True while anything other than a long-posted or rejected item points at one of these files. */
async function stillNeeded(urls: string[], cutoff: Date): Promise<boolean> {
  const [items, ads] = await Promise.all([
    prisma.contentItem.count({
      where: {
        AND: [
          { OR: [{ assetPath: { in: urls } }, { rawAssetPath: { in: urls }, assetPath: { not: null } }] },
          {
            NOT: {
              OR: [
                { status: 'REJECTED' },
                { status: 'PUBLISHED', publishClaimedAt: null, publishLogs: { some: {}, every: { publishedAt: { lt: cutoff } } } },
              ],
            },
          },
        ],
      },
    }),
    prisma.adAssetRef.count({ where: { sourceUrl: { in: urls } } }),
  ]);
  return items + ads > 0;
}

export async function removePostedDriveVideos(
  budgetMs: number,
  options: { store?: VideoStore; now?: Date; brandId?: string } = {},
): Promise<PostedVideoCleanup> {
  const store = options.store ?? blobStore;
  const started = Date.now();
  const cutoff = new Date((options.now ?? new Date()).getTime() - KEEP_POSTED_VIDEO_DAYS * 86_400_000);
  const summary: PostedVideoCleanup = { removed: 0, files: 0, bytes: 0, kept: 0, failed: 0 };

  const due = await prisma.contentItem.findMany({
    where: {
      ...(options.brandId ? { brandId: options.brandId } : {}),
      brand: { contentMode: { in: DRIVE_MODES } },
      status: 'PUBLISHED',
      publishClaimedAt: null,
      assetPath: { not: null },
      rawAssetPath: { not: null },
      publishLogs: { some: {}, every: { publishedAt: { lt: cutoff } } },
    },
    select: { id: true, assetPath: true, rawAssetPath: true },
    orderBy: { createdAt: 'asc' },
  });

  for (const item of due) {
    if (Date.now() - started > budgetMs) break;
    const assetPath = item.assetPath!;
    const rawAssetPath = item.rawAssetPath!;
    const asset = storedDriveVideoPath(assetPath);
    const raw = storedDriveVideoPath(rawAssetPath);
    if (!asset || !raw) continue;
    try {
      if (await stillNeeded([assetPath, rawAssetPath], cutoff)) {
        summary.kept += 1;
        continue;
      }
      // The posted file and the untouched clip, plus earlier saves of the
      // same item from the editor ("<item id>-edit-<time>.mp4").
      const folder = raw.slice(0, raw.lastIndexOf('/') + 1);
      const automatic = raw.replace(/-raw\.mp4$/, '.mp4');
      const listed = (await Promise.all([...new Set([asset, raw, automatic, `${folder}${item.id}-`])].map((prefix) => store.list(prefix)))).flat();
      // A clip that is loaded again reuses its name, so a file saved inside
      // the 30 days belongs to newer work: leave the whole item for later.
      if (listed.some((file) => [assetPath, rawAssetPath].includes(file.url) && file.uploadedAt >= cutoff)) {
        summary.kept += 1;
        continue;
      }
      const files: StoredFile[] = [];
      for (const file of new Map(listed.map((entry) => [entry.url, entry])).values()) {
        if (file.uploadedAt < cutoff && !(await stillNeeded([file.url], cutoff))) files.push(file);
      }
      if (files.length > 0) await store.remove(files.map((file) => file.url));
      // Files first, then the record: a run cut off in between simply tries
      // again. updatedAt is kept, other agents read it as "when it was posted".
      const pointing = await prisma.contentItem.findMany({
        where: { assetPath, status: { in: ['PUBLISHED', 'REJECTED'] } },
        select: { id: true, updatedAt: true },
      });
      for (const row of pointing) {
        await prisma.contentItem.update({ where: { id: row.id }, data: { assetPath: null, updatedAt: row.updatedAt } });
      }
      await logActivity(
        item.id,
        'Storage',
        'Removed the stored copy',
        `posted more than ${KEEP_POSTED_VIDEO_DAYS} days ago · the original in Google Drive was not touched`,
      );
      summary.removed += 1;
      summary.files += files.length;
      summary.bytes += files.reduce((total, file) => total + file.size, 0);
    } catch (err) {
      console.error('[posted-video-cleanup] could not finish', item.id, err);
      summary.failed += 1;
    }
  }
  return summary;
}
