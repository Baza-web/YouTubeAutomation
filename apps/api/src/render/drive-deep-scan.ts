import { parseExtraDriveFolders } from './drive-folders.js';
import { prisma } from '../prisma/client.js';
import { contentFingerprint, duplicateReason, type DriveListedFile, type DriveLister } from './drive-listing.js';
import { isPhotoMimeType, PHOTO_Q } from './photo-to-clip.js';

/**
 * Deep search for Human Studio brands (owner's request, 2026-12-16).
 *
 * The owner keeps one main folder per business ("1. BAZA GEMS",
 * "2. Maison Do'r" …) with thousands of folders inside it — one per
 * product (BZ1415, GGB024 …), each holding ten or twenty takes of the same
 * piece — and does not want to copy videos into a special folder for the
 * app. So the brand is pointed at the main folder and this looks through
 * everything inside it:
 *
 *  - every folder inside the main folder counts, however deep;
 *  - newest files first;
 *  - at most PER_FOLDER_LIMIT from one folder before the other folders have
 *    had their turn, so a review list is never twenty takes of one ring.
 *    A folder is only gone back to for more when nothing else is on offer.
 *
 * The real Drive this was built for has about 7,800 folders and 13,500
 * videos; listing all of it takes about two minutes, far too long for one
 * request. So the work is spread out and remembered (DriveScanState):
 *
 *  - the list of folders inside the main folder is rebuilt once a day, and
 *    topped up with newly made folders on every run;
 *  - videos are listed newest first across the whole Drive, a few pages per
 *    run, and the place reached is stored. Files outside the brand's
 *    folders are passed over. Each run first reads anything added since
 *    the last one, then carries on back in time from where it stopped;
 *  - photos (JPEG, PNG, WebP) count the same as videos and share the
 *    per-folder limit; each becomes a short moving clip when it is
 *    downloaded (photo-to-clip.ts);
 *  - every video found is stored as HELD (known, not in line). Picking from
 *    HELD into the queue is a separate step that applies the rules above.
 *
 * Nothing here changes anything in Drive: listing only.
 */

/** Most files taken from one folder inside the main folder before every other folder has had its turn. */
export const PER_FOLDER_LIMIT = 4;
/** A file bigger than this is passed over: it cannot be fetched and prepared inside one request. */
export const MAX_DEEP_VIDEO_BYTES = 200 * 1024 * 1024;

const FOLDER_REBUILD_MS = 24 * 60 * 60_000;
/** Once the sweep has reached the oldest file it starts again after this long, to catch files moved into the folders since. */
const RESCAN_AFTER_MS = 3 * 24 * 60 * 60_000;
const BACKLOG_PAGES_PER_RUN = 4;
const HEAD_PAGES_PER_RUN = 4;
const FOLDER_PAGES_MAX = 60;
const DEFAULT_BUDGET_MS = 45_000;

const FOLDER_Q = "mimeType = 'application/vnd.google-apps.folder' and trashed = false";
// Videos and photos (photos become short moving clips when downloaded — photo-to-clip.ts).
const VIDEO_Q = `(mimeType contains 'video/' or ${PHOTO_Q}) and trashed = false`;
const VIDEO_FIELDS = 'nextPageToken,files(id,name,mimeType,md5Checksum,size,parents,createdTime)';
/** Statuses that count as "this folder has given one": in line, on the review list or decided on. Clips the agent set aside, and extra copies, do not count. */
const TAKEN = ['QUEUED', 'USED', 'SHUFFLED', 'REJECTED'];

/** folder id → [folder name, parent folder id] for the main folder and everything inside it. */
type FolderMap = Record<string, [string, string | null]>;

function parseFolders(json: string): FolderMap {
  try {
    const value = JSON.parse(json) as FolderMap;
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
}

async function listFolders(lister: DriveLister, createdAfter?: Date): Promise<DriveListedFile[] | null> {
  const out: DriveListedFile[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < FOLDER_PAGES_MAX; page++) {
    const result = await lister.list({
      q: createdAfter ? `${FOLDER_Q} and createdTime > '${createdAfter.toISOString()}'` : FOLDER_Q,
      fields: 'nextPageToken,files(id,name,parents)',
      pageToken,
    });
    if (!result) return null;
    out.push(...result.files);
    pageToken = result.nextPageToken;
    if (!pageToken) break;
  }
  return out;
}

/**
 * Adds to `base` every listed folder that sits, directly or through other
 * listed folders, inside a folder already in it. `rootId` may be several
 * main folders (a brand can use more than one — drive-folders.ts).
 */
export function foldersInside(rootId: string | string[], listed: DriveListedFile[], base: FolderMap = {}): FolderMap {
  const map: FolderMap = { ...base };
  for (const root of Array.isArray(rootId) ? rootId : [rootId]) if (!map[root]) map[root] = ['', null];
  const byParent = new Map<string, DriveListedFile[]>();
  for (const folder of listed) {
    for (const parent of folder.parents ?? []) {
      const siblings = byParent.get(parent);
      if (siblings) siblings.push(folder);
      else byParent.set(parent, [folder]);
    }
  }
  const stack = Object.keys(map);
  while (stack.length > 0) {
    const id = stack.pop()!;
    for (const child of byParent.get(id) ?? []) {
      if (map[child.id]) continue;
      map[child.id] = [child.name, id];
      stack.push(child.id);
    }
  }
  return map;
}

interface HeldRow {
  id: string;
  folderId: string | null;
}

/**
 * Which HELD clips go into the queue next. Newest first, skipping any
 * folder that has already given PER_FOLDER_LIMIT. Videos sitting directly in
 * a main folder (`openFolderId`, one or several) are not limited: a main
 * folder is not a product folder. With `goRoundAgain` — only once the whole search has
 * finished, so no folder is still waiting to be found — the places still
 * free after that are filled from the folders that have given the fewest,
 * one at a time, so no folder runs ahead of the others.
 */
export function chooseFromHeld(
  held: HeldRow[],
  takenByFolder: Map<string, number>,
  room: number,
  goRoundAgain: boolean,
  openFolderId: string | string[] | null = null,
): string[] {
  if (room <= 0) return [];
  const taken = new Map(takenByFolder);
  const key = (row: HeldRow) => row.folderId ?? '';
  const openIds = new Set(openFolderId === null ? [] : Array.isArray(openFolderId) ? openFolderId : [openFolderId]);
  const open = (row: HeldRow) => row.folderId !== null && openIds.has(row.folderId);
  const picks: string[] = [];
  const rest: HeldRow[] = [];
  for (const row of held) {
    const count = taken.get(key(row)) ?? 0;
    if (picks.length < room && (open(row) || count < PER_FOLDER_LIMIT)) {
      picks.push(row.id);
      taken.set(key(row), count + 1);
    } else {
      rest.push(row);
    }
  }
  if (!goRoundAgain) return picks;
  while (picks.length < room && rest.length > 0) {
    let best = 0;
    let bestCount = Infinity;
    for (let i = 0; i < rest.length; i++) {
      const count = taken.get(key(rest[i]!)) ?? 0;
      if (count < bestCount) {
        best = i;
        bestCount = count;
      }
    }
    const [row] = rest.splice(best, 1);
    picks.push(row!.id);
    taken.set(key(row!), bestCount + 1);
  }
  return picks;
}

/** Priority folders of the same business's other brands (never one this brand uses itself). */
async function otherBrandsPriorityFolders(brandId: string): Promise<Set<string>> {
  const own = await prisma.brand.findUnique({ where: { id: brandId }, select: { accountId: true, priorityDriveFolders: true } });
  if (!own) return new Set();
  const others = await prisma.brand.findMany({
    where: { accountId: own.accountId, id: { not: brandId }, priorityDriveFolders: { not: '[]' } },
    select: { priorityDriveFolders: true },
  });
  const ids = new Set(others.flatMap((other) => parseExtraDriveFolders(other.priorityDriveFolders).map((folder) => folder.id)));
  for (const folder of parseExtraDriveFolders(own.priorityDriveFolders)) ids.delete(folder.id);
  return ids;
}

async function planPicks(brandId: string, rootId: string[], limit: number, goRoundAgain: boolean): Promise<{ picks: string[]; room: number }> {
  const [queued, takenRows, held] = await Promise.all([
    prisma.driveSourceClip.count({ where: { brandId, status: 'QUEUED' } }),
    prisma.driveSourceClip.groupBy({ by: ['folderId'], where: { brandId, status: { in: TAKEN }, folderId: { not: null } }, _count: { _all: true } }),
    prisma.driveSourceClip.findMany({
      where: { brandId, status: 'HELD', isPriority: false }, // priority clips are queued by drive-priority.ts
      orderBy: [{ driveCreatedAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'asc' }],
      select: { id: true, folderId: true },
    }),
  ]);
  const room = limit - queued;
  const taken = new Map(takenRows.map((row) => [row.folderId ?? '', row._count._all]));
  return { picks: chooseFromHeld(held, taken, room, goRoundAgain, rootId), room };
}

/**
 * One run of the deep search for one brand: tops up the folder list, reads
 * what is new in Drive, carries the sweep further back if more is needed,
 * then moves the chosen clips into the queue. Returns how many were queued.
 * Never throws for a Drive failure — a call that does not come back just
 * means this run finds less, and the next one carries on.
 */
export async function syncDeepDriveQueue(
  brand: { id: string; slug: string; driveFolderId: string; driveFolderIds?: string[] },
  lister: DriveLister,
  opts: { limit: number; now?: Date; budgetMs?: number },
): Promise<number> {
  const now = opts.now ?? new Date();
  const deadline = Date.now() + (opts.budgetMs ?? DEFAULT_BUDGET_MS);
  // The brand's main folders: usually one, sometimes several (drive-folders.ts).
  const rootId = brand.driveFolderIds && brand.driveFolderIds.length > 0 ? [...new Set(brand.driveFolderIds)] : [brand.driveFolderId];
  const rootKey = rootId.join(',');

  let state = await prisma.driveScanState.findUnique({ where: { brandId: brand.id } });
  if (state && state.rootFolderId !== rootKey) {
    const before = state.rootFolderId.split(',').filter(Boolean);
    if (before.every((id) => rootId.includes(id))) {
      // Folders were only added. What was already found stays; the folder
      // list is rebuilt and the sweep starts again from the newest file, so
      // the new folders' videos are found too (files already known are passed over).
      state = await prisma.driveScanState.update({
        where: { brandId: brand.id },
        data: { rootFolderId: rootKey, foldersFullAt: null, oldestSeen: null, backlogDoneAt: null },
      });
    } else {
      // A folder was taken away (or swapped for another). What was found but
      // never put in line may belong to it: forget it and start afresh.
      // (Clips already in line, on the review list or decided on are kept.)
      await prisma.driveSourceClip.deleteMany({ where: { brandId: brand.id, status: 'HELD', isPriority: false } });
      await prisma.driveScanState.delete({ where: { brandId: brand.id } }).catch(() => undefined);
      state = null;
    }
  }
  if (!state) {
    state = await prisma.driveScanState
      .create({ data: { brandId: brand.id, rootFolderId: rootKey, folders: '{}', photosIncluded: true } })
      .catch(() => prisma.driveScanState.findUnique({ where: { brandId: brand.id } }));
    if (!state) return 0;
  }
  if (!state.photosIncluded) {
    // Made before photos were offered: the sweep passed over every photo it
    // met. Start it again from the newest file, once — videos already found
    // are passed over, photos are picked up this time.
    state = await prisma.driveScanState.update({
      where: { brandId: brand.id },
      data: { photosIncluded: true, oldestSeen: null, backlogDoneAt: null },
    });
  }

  // 1. The folders inside the main folder.
  let folders = parseFolders(state.folders);
  const fullDue = !state.foldersFullAt || now.getTime() - state.foldersFullAt.getTime() > FOLDER_REBUILD_MS;
  if (fullDue) {
    const all = await listFolders(lister);
    if (all) {
      folders = foldersInside(rootId, all);
      await prisma.driveScanState.update({
        where: { brandId: brand.id },
        data: { folders: JSON.stringify(folders), foldersFullAt: now, foldersRefreshedAt: now },
      });
    }
  } else {
    // Folders made since the last look (a new product folder, say). A few minutes of overlap covers clock differences.
    const since = new Date((state.foldersRefreshedAt ?? state.foldersFullAt ?? now).getTime() - 10 * 60_000);
    const fresh = await listFolders(lister, since);
    if (fresh) {
      const before = Object.keys(folders).length;
      folders = foldersInside(rootId, fresh, folders);
      await prisma.driveScanState.update({
        where: { brandId: brand.id },
        data: { foldersRefreshedAt: now, ...(Object.keys(folders).length !== before ? { folders: JSON.stringify(folders) } : {}) },
      });
    }
  }
  // Even with no folder list at all, files directly in a main folder can still be found.
  for (const root of rootId) if (!folders[root]) folders[root] = ['', null];

  // 2. Every file this brand already has a record of.
  const rows = await prisma.driveSourceClip.findMany({
    where: { brandId: brand.id },
    select: { driveFileId: true, contentHash: true, fileName: true, folderId: true, driveCreatedAt: true },
  });
  const known = new Map(rows.map((row) => [row.driveFileId, row]));
  const seenContent = new Map<string, string>();
  for (const row of rows) if (row.contentHash && !seenContent.has(row.contentHash)) seenContent.set(row.contentHash, row.fileName);

  // Brands can share a main folder. A video put in another brand's priority
  // folder is meant for that brand, so it is not picked up here as a general one.
  const notOurs = await otherBrandsPriorityFolders(brand.id);
  const inOtherPriority = (folderId: string) => {
    const seen = new Set<string>();
    for (let id: string | null = folderId; id && !seen.has(id); id = folders[id]?.[1] ?? null) {
      if (notOurs.has(id)) return true;
      seen.add(id);
    }
    return false;
  };

  const record = async (files: DriveListedFile[]) => {
    const creates: Array<Record<string, unknown>> = [];
    for (const file of files) {
      const folderId = (file.parents ?? []).find((parent) => folders[parent]);
      if (!folderId) continue; // not inside this brand's folders
      if (!known.has(file.id) && inOtherPriority(folderId)) continue;
      const folderName = folders[folderId]![0].trim() || null;
      const created = file.createdTime ? new Date(file.createdTime) : null;
      const content = contentFingerprint(file);
      const row = known.get(file.id);
      if (row) {
        // A file pulled before the deep search existed: note where it sits, so it counts towards its folder's share.
        if (row.folderId === null || row.driveCreatedAt === null || row.contentHash === null) {
          const contentHash = row.contentHash ?? content;
          await prisma.driveSourceClip
            .updateMany({ where: { brandId: brand.id, driveFileId: file.id }, data: { folderId, folderName, driveCreatedAt: created, contentHash } })
            .catch(() => undefined);
          known.set(file.id, { ...row, folderId, driveCreatedAt: created, contentHash });
          if (contentHash && !seenContent.has(contentHash)) seenContent.set(contentHash, row.fileName);
        }
        continue;
      }
      if (Number(file.size ?? 0) > MAX_DEEP_VIDEO_BYTES) continue;
      // The same video stored in Drive a second time is remembered but never offered.
      const copyOf = content ? seenContent.get(content) : undefined;
      creates.push({
        brandId: brand.id,
        driveFileId: file.id,
        fileName: file.name,
        contentHash: content,
        folderId,
        folderName,
        driveCreatedAt: created,
        isPhoto: isPhotoMimeType(file.mimeType),
        ...(copyOf ? { status: 'DUPLICATE', usedAt: now, skipReason: duplicateReason(copyOf) } : { status: 'HELD' }),
      });
      known.set(file.id, { driveFileId: file.id, contentHash: content, fileName: file.name, folderId, driveCreatedAt: created });
      if (content && !copyOf) seenContent.set(content, file.name);
    }
    if (creates.length > 0) {
      // skipDuplicates: another run got to the same file first (unique brandId + driveFileId).
      await prisma.driveSourceClip.createMany({ data: creates as never, skipDuplicates: true });
    }
  };

  let newest = state.newestSeen;
  let oldest = state.oldestSeen;
  let doneAt = state.backlogDoneAt;
  if (doneAt && now.getTime() - doneAt.getTime() > RESCAN_AFTER_MS) {
    oldest = null;
    doneAt = null;
  }
  const save = () =>
    prisma.driveScanState
      .update({ where: { brandId: brand.id }, data: { newestSeen: newest, oldestSeen: oldest, backlogDoneAt: doneAt } })
      .catch(() => undefined);

  // 3. Anything added to Drive since the last run.
  if (newest) {
    let pageToken: string | undefined;
    let top: Date | null = null;
    let finished = false;
    for (let page = 0; page < HEAD_PAGES_PER_RUN && Date.now() < deadline; page++) {
      const result = await lister.list({
        q: `${VIDEO_Q} and createdTime >= '${newest.toISOString()}'`,
        fields: VIDEO_FIELDS,
        orderBy: 'createdTime desc',
        pageToken,
      });
      if (!result) break;
      if (!top && result.files[0]?.createdTime) top = new Date(result.files[0].createdTime);
      await record(result.files);
      pageToken = result.nextPageToken;
      if (!pageToken) {
        finished = true;
        break;
      }
    }
    if (finished) {
      if (top && top > newest) newest = top;
    } else if (top) {
      // More was added than one run reads (or a call failed part way). The
      // sweep starts again from the newest file, so nothing in between is missed.
      newest = top;
      oldest = null;
      doneAt = null;
    }
    await save();
  }

  // 4. Carry the sweep further back — always one page while there is more
  // to read, and more pages while the queue cannot be filled from folders
  // that have not had their share yet.
  for (let page = 0; !doneAt && page < BACKLOG_PAGES_PER_RUN && Date.now() < deadline; page++) {
    if (page > 0) {
      const plan = await planPicks(brand.id, rootId, opts.limit, false);
      if (plan.picks.length >= plan.room) break;
    }
    const result = await lister.list({
      q: oldest ? `${VIDEO_Q} and createdTime <= '${oldest.toISOString()}'` : VIDEO_Q,
      fields: VIDEO_FIELDS,
      orderBy: 'createdTime desc',
    });
    if (!result) break;
    await record(result.files);
    const first = result.files[0]?.createdTime;
    const last = result.files[result.files.length - 1]?.createdTime;
    if (!newest && first) newest = new Date(first);
    if (!result.nextPageToken || !last) {
      doneAt = now;
    } else {
      const reached = new Date(last);
      // Guard against standing still when a whole page shares one timestamp.
      oldest = oldest && reached.getTime() >= oldest.getTime() ? new Date(oldest.getTime() - 1) : reached;
    }
    await save();
  }

  // 5. Move the chosen clips into the queue. A folder gives more than its
  // share only when the search has reached the oldest video: until then
  // there may be folders not found yet, and they come first.
  const { picks } = await planPicks(brand.id, rootId, opts.limit, doneAt !== null);
  if (picks.length === 0) return 0;
  const moved = await prisma.driveSourceClip.updateMany({
    where: { id: { in: picks }, brandId: brand.id, status: 'HELD' },
    data: { status: 'QUEUED' },
  });
  return moved.count;
}

export interface DriveScanProgress {
  /** Folders inside the main folder(s) (the main folders themselves not counted). */
  folders: number;
  /** Videos and photos found in those folders so far, extra copies left out. */
  found: number;
  /** Of those, how many are photos. */
  photos: number;
  /** Of those, how many have not been offered yet. */
  notOfferedYet: number;
  /** The sweep has reached files added to Drive on this date. Null before the first run. */
  reachedBackTo: Date | null;
  /** True once every video in the Drive has been passed at least once. */
  finished: boolean;
}

/** How far the deep search has got for a brand, for the brand page. Null when it has never run. */
export async function driveScanProgress(brandId: string): Promise<DriveScanProgress | null> {
  const state = await prisma.driveScanState.findUnique({ where: { brandId } });
  if (!state) return null;
  const [found, photos, notOfferedYet] = await Promise.all([
    prisma.driveSourceClip.count({ where: { brandId, folderId: { not: null }, status: { not: 'DUPLICATE' } } }),
    prisma.driveSourceClip.count({ where: { brandId, folderId: { not: null }, status: { not: 'DUPLICATE' }, isPhoto: true } }),
    prisma.driveSourceClip.count({ where: { brandId, status: 'HELD' } }),
  ]);
  const roots = state.rootFolderId.split(',').filter(Boolean).length || 1;
  return {
    folders: Math.max(0, Object.keys(parseFolders(state.folders)).length - roots),
    found,
    photos,
    notOfferedYet,
    reachedBackTo: state.oldestSeen,
    finished: state.backlogDoneAt !== null,
  };
}
