import { prisma } from '../prisma/client.js';
import { driveFileIdFromAssetPath } from './drive-source.js';

/**
 * Owner's rule (2026-12-22): a Human Studio caption ends with the product
 * code of the Drive folder the clip came from, so a buyer who asks about a
 * post can be matched to the stone — folder "GB 1111" → caption ends
 * "[GB1111]".
 *
 * Only folders whose name starts with a stock code get a tag ("GB 2048",
 * "SG 053", "BZ1320 Bi Color - 8.03 Carats", "OBK-IMD010 Grossular Garnet",
 * "BWY001"). Folders named for a kind of content rather than one piece
 * ("Edited", "Teal Sapphire", "For Social Media", "GIA Certificates") get
 * none: "[Edited]" would mean nothing to a buyer.
 */
const CODE = /^\s*([A-Za-z]{1,6}(?:-[A-Za-z]{1,6})?)[\s_-]*(\d{2,6})(?![\d.,])/;

export function folderTag(folderName: string | null | undefined): string | null {
  const m = folderName?.match(CODE);
  if (!m) return null;
  return `${m[1]!.toUpperCase()}${m[2]}`;
}

/** The caption with "[TAG]" as its last line. Idempotent; an older trailing tag is replaced. */
export function withFolderTag(caption: string, tag: string | null): string {
  if (!tag) return caption;
  const body = caption.replace(/\s*\[[A-Z]{1,6}(?:-[A-Z]{1,6})?\d{2,6}\]\s*$/, '').trimEnd();
  return body ? `${body}\n\n[${tag}]` : `[${tag}]`;
}

/** The tag for a Human Studio / Auto Post item, read from the Drive folder its clip came from. */
export async function folderTagForItem(brandId: string, rawAssetPath: string | null | undefined): Promise<string | null> {
  const driveFileId = driveFileIdFromAssetPath(rawAssetPath);
  if (!driveFileId) return null;
  const clip = await prisma.driveSourceClip
    .findUnique({ where: { brandId_driveFileId: { brandId, driveFileId } }, select: { folderName: true } })
    .catch(() => null);
  return folderTag(clip?.folderName);
}
