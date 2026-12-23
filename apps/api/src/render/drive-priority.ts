import { prisma } from '../prisma/client.js';
import { contentFingerprint, duplicateReason, type DriveListedFile, type DriveLister } from './drive-listing.js';
import { MAX_DEEP_VIDEO_BYTES } from './drive-deep-scan.js';
import { parseExtraDriveFolders } from './drive-folders.js';
import { isPhotoMimeType, PHOTO_Q } from './photo-to-clip.js';

/**
 * Priority folders (owner's request, 2026-12-23): besides its general Drive
 * folders a Human Studio brand can have a few folders whose videos always go
 * first — on every pull, hourly check and Reshuffle. Anyone the owner shares
 * the folder with can drop a video in, and it is next in line.
 *
 * These folders are small and must be noticed quickly, so they are listed
 * directly on every run instead of waiting for the slow sweep of the whole
 * Drive (drive-deep-scan.ts). That also catches an old video moved or copied
 * in, which the sweep would only meet days later:
 *  - moved in: its record becomes a priority one, back in line if it had
 *    only been skipped (Reshuffle) or set aside by the niche agent;
 *  - copied in: the copy is offered and the general one stands down.
 * A video already on the review list, posted or rejected is never offered
 * again. Being put here by hand is the owner's word that it belongs, so the
 * niche check is skipped; approval is still needed as always.
 *
 * Read-only for Drive: listing only.
 */
const MAX_FOLDERS_INSIDE = 300;
const FOLDERS_PER_QUERY = 40;
const MAX_PAGES = 5;
const FILE_Q = `(mimeType contains 'video/' or ${PHOTO_Q}) and trashed = false`;
const FOLDER_Q = "mimeType = 'application/vnd.google-apps.folder' and trashed = false";
/** Not decided on by the owner, so a video in one of these states may still be offered. */
const OPEN = ['HELD', 'QUEUED', 'SHUFFLED', 'OFF_TOPIC', 'DUPLICATE'];

const inside = (ids: string[]) => `(${ids.map((id) => `'${id}' in parents`).join(' or ')})`;

/** Lists everything matching `q` directly inside the folders. Null when a call failed or there was too much to read. */
async function listInside(lister: DriveLister, ids: string[], q: string, fields: string): Promise<DriveListedFile[] | null> {
  const out: DriveListedFile[] = [];
  for (let i = 0; i < ids.length; i += FOLDERS_PER_QUERY) {
    let pageToken: string | undefined;
    let page = 0;
    do {
      if (page++ >= MAX_PAGES) return null;
      const result = await lister.list({ q: `${inside(ids.slice(i, i + FOLDERS_PER_QUERY))} and ${q}`, fields, orderBy: 'createdTime desc', pageToken });
      if (!result) return null;
      out.push(...result.files);
      pageToken = result.nextPageToken;
    } while (pageToken);
  }
  return out;
}

/** Forgets priority clips that are no longer in a priority folder (moved out, or the folder was taken off). Returns how many. */
async function forgetPriority(brandId: string, stillThere: string[]): Promise<number> {
  const gone = await prisma.driveSourceClip.deleteMany({
    where: { brandId, isPriority: true, status: { in: ['HELD', 'QUEUED', 'DUPLICATE'] }, driveFileId: { notIn: stillThere } },
  });
  // Clips already shown keep their record; it just stops being a priority one.
  await prisma.driveSourceClip.updateMany({ where: { brandId, isPriority: true, driveFileId: { notIn: stillThere } }, data: { isPriority: false } });
  if (gone.count > 0) {
    // They may sit in a general folder now: the sweep looks from the newest file again.
    await prisma.driveScanState.updateMany({ where: { brandId }, data: { oldestSeen: null, backlogDoneAt: null } });
  }
  return gone.count;
}

/**
 * Brings the brand's priority clips up to date and puts them in line, up to
 * `limit` of them — on top of the general clips already queued, so a full
 * line never keeps a priority video waiting. Returns how many were queued.
 */
export async function syncPriorityFolders(brandId: string, getLister: () => Promise<DriveLister | null>, limit: number): Promise<number> {
  const brand = await prisma.brand.findUnique({ where: { id: brandId }, select: { contentMode: true, priorityDriveFolders: true } });
  if (!brand || brand.contentMode !== 'DRIVE_LIBRARY') return 0;
  const roots = parseExtraDriveFolders(brand.priorityDriveFolders);
  if (roots.length === 0) {
    await forgetPriority(brandId, []);
    return 0;
  }
  const lister = await getLister();
  if (!lister) return 0;

  // The folders, and every folder inside them.
  const names = new Map(roots.map((root) => [root.id, root.name]));
  let level = [...names.keys()];
  while (level.length > 0 && names.size < MAX_FOLDERS_INSIDE) {
    const children = await listInside(lister, level, FOLDER_Q, 'nextPageToken,files(id,name,parents)');
    if (!children) return 0;
    level = [];
    for (const child of children) {
      if (names.has(child.id)) continue;
      names.set(child.id, child.name);
      level.push(child.id);
    }
  }
  const files = await listInside(lister, [...names.keys()], FILE_Q, 'nextPageToken,files(id,name,mimeType,md5Checksum,size,parents,createdTime)');
  if (!files) return 0;

  const hashes = files.map(contentFingerprint).filter(Boolean);
  const rows = await prisma.driveSourceClip.findMany({
    where: { brandId, OR: [{ driveFileId: { in: files.map((file) => file.id) } }, { contentHash: { in: hashes } }] },
    select: { id: true, driveFileId: true, fileName: true, contentHash: true, status: true, isPriority: true, folderId: true, ownerSaidNo: true },
  });
  const byFile = new Map(rows.map((row) => [row.driveFileId, row]));
  const offered = new Set<string>();

  for (const file of files) {
    if (Number(file.size ?? 0) > MAX_DEEP_VIDEO_BYTES) continue;
    const content = contentFingerprint(file);
    const row = byFile.get(file.id);
    const folderId = (file.parents ?? []).find((parent) => names.has(parent)) ?? null;
    const place = {
      isPriority: true,
      folderId,
      folderName: (folderId && names.get(folderId)?.trim()) || null,
      driveCreatedAt: file.createdTime ? new Date(file.createdTime) : null,
    };
    const twins = content ? rows.filter((other) => other.contentHash === content && other.driveFileId !== file.id) : [];
    const decided = twins.find((twin) => twin.ownerSaidNo || !OPEN.includes(twin.status));
    const repeat = !!content && offered.has(content);

    if (row && (row.ownerSaidNo || !OPEN.includes(row.status))) {
      // On the review list, posted or turned down: only note where it sits.
      if (!row.isPriority) await prisma.driveSourceClip.updateMany({ where: { id: row.id }, data: { isPriority: true } });
      if (content) offered.add(content);
      continue;
    }
    if (decided || repeat) {
      const reason = duplicateReason(decided?.fileName ?? file.name);
      if (!row) {
        await prisma.driveSourceClip.createMany({
          data: [{ brandId, driveFileId: file.id, fileName: file.name, contentHash: content, ...place, status: 'DUPLICATE', usedAt: new Date(), skipReason: reason }],
          skipDuplicates: true,
        });
      } else if (row.status !== 'DUPLICATE' || !row.isPriority) {
        await prisma.driveSourceClip.updateMany({
          where: { id: row.id, status: { in: OPEN } },
          data: { ...place, status: 'DUPLICATE', usedAt: new Date(), skipReason: reason },
        });
      }
      continue;
    }
    if (content) offered.add(content);
    if (!row) {
      await prisma.driveSourceClip.createMany({
        data: [{ brandId, driveFileId: file.id, fileName: file.name, contentHash: content, ...place, isPhoto: isPhotoMimeType(file.mimeType), status: 'HELD' }],
        skipDuplicates: true,
      });
    } else if (!row.isPriority || row.status === 'OFF_TOPIC' || row.status === 'DUPLICATE') {
      // Just moved here. One skipped or set aside before is back in line.
      await prisma.driveSourceClip.updateMany({
        where: { id: row.id, status: { in: OPEN } },
        data: { ...place, status: 'HELD', usedAt: null, skipReason: null, screeningSince: null },
      });
    } else if (row.folderId !== folderId) {
      await prisma.driveSourceClip.updateMany({ where: { id: row.id }, data: place });
    }
    // The same video in a general folder stands down for this one.
    const standDown = twins.filter((twin) => twin.status !== 'DUPLICATE').map((twin) => twin.id);
    if (standDown.length > 0) {
      await prisma.driveSourceClip.updateMany({
        where: { id: { in: standDown }, status: { in: OPEN } },
        data: { status: 'DUPLICATE', isPriority: false, usedAt: new Date(), screeningSince: null, skipReason: duplicateReason(file.name) },
      });
    }
  }
  await forgetPriority(brandId, files.map((file) => file.id));

  const room = limit - (await prisma.driveSourceClip.count({ where: { brandId, isPriority: true, status: 'QUEUED' } }));
  if (room <= 0) return 0;
  const next = await prisma.driveSourceClip.findMany({
    where: { brandId, isPriority: true, status: 'HELD' },
    orderBy: [{ driveCreatedAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'asc' }],
    take: room,
    select: { id: true },
  });
  if (next.length === 0) return 0;
  const moved = await prisma.driveSourceClip.updateMany({ where: { id: { in: next.map((clip) => clip.id) }, status: 'HELD' }, data: { status: 'QUEUED' } });
  return moved.count;
}
