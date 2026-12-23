/**
 * A brand can use more than one Drive folder (owner's request, 2026-12-16:
 * "I should be able to select multiple folders from the drive, if needed").
 *
 * Brand.driveFolderId stays the first ("main") folder, so every place that
 * only asks "does this brand use Drive at all?" keeps working unchanged.
 * Any further folders sit in Brand.extraDriveFolders as JSON
 * [{ "id": "...", "name": "..." }]. Picking, adding or removing a folder
 * only changes these fields on the brand — nothing in Drive is touched.
 */

export interface DriveFolderRef {
  id: string;
  name: string;
}

/** Most folders one brand can use at once. */
export const MAX_DRIVE_FOLDERS = 10;
/** Most priority folders one brand can use (drive-priority.ts). */
export const MAX_PRIORITY_FOLDERS = 2;

/** A priority folder added or taken off. The whole of "My Drive" cannot be a priority. */
export function changePriorityFolders(
  current: DriveFolderRef[],
  change: { mode: 'add' | 'remove'; folder?: DriveFolderRef },
): { folders: DriveFolderRef[] } | { error: string } {
  const folder = change.folder;
  if (!folder || !isDriveFolderId(folder.id)) return { error: 'That is not a Drive folder.' };
  if (change.mode === 'remove') return { folders: current.filter((f) => f.id !== folder.id) };
  if (folder.id === 'root') return { error: 'Pick one folder for priority videos, not the whole of My Drive.' };
  if (current.some((f) => f.id === folder.id)) return { folders: current };
  if (current.length >= MAX_PRIORITY_FOLDERS) return { error: `A brand can use at most ${MAX_PRIORITY_FOLDERS} priority folders. Remove one first.` };
  return { folders: [...current, { id: folder.id, name: folder.name.trim().slice(0, 200) }] };
}

/** A Drive file id, or 'root' for the whole of "My Drive". Anything else is refused. */
export function isDriveFolderId(value: string): boolean {
  return value === 'root' || /^[A-Za-z0-9_-]{5,128}$/.test(value);
}

export function parseExtraDriveFolders(json: string | null | undefined): DriveFolderRef[] {
  if (!json) return [];
  try {
    const value = JSON.parse(json) as unknown;
    if (!Array.isArray(value)) return [];
    const out: DriveFolderRef[] = [];
    for (const item of value) {
      if (!item || typeof item !== 'object') continue;
      const id = String((item as { id?: unknown }).id ?? '');
      if (!isDriveFolderId(id) || id === 'root') continue;
      out.push({ id, name: String((item as { name?: unknown }).name ?? '').slice(0, 200) });
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Every folder the brand uses, main folder first, each once. The whole of
 * "My Drive" already holds every other folder, so a brand on 'root' uses
 * just that.
 */
export function brandDriveFolders(brand: {
  driveFolderId: string | null;
  driveFolderName?: string | null;
  extraDriveFolders?: string | null;
}): DriveFolderRef[] {
  if (!brand.driveFolderId) return [];
  if (brand.driveFolderId === 'root') return [{ id: 'root', name: 'My Drive' }];
  const out: DriveFolderRef[] = [{ id: brand.driveFolderId, name: brand.driveFolderName ?? '' }];
  for (const folder of parseExtraDriveFolders(brand.extraDriveFolders)) {
    if (!out.some((f) => f.id === folder.id)) out.push(folder);
  }
  return out.slice(0, MAX_DRIVE_FOLDERS);
}

export function brandDriveFolderIds(brand: Parameters<typeof brandDriveFolders>[0]): string[] {
  return brandDriveFolders(brand).map((folder) => folder.id);
}

/**
 * The brand's folders after one change in the picker:
 *  - 'use'    — this folder only (the old single-folder behaviour);
 *  - 'add'    — this folder as well as the ones already in use;
 *  - 'remove' — every folder except this one;
 *  - 'clear'  — no folders (stop using Drive).
 * Returns the new list, main folder first, or an error to show the owner.
 */
export function changeDriveFolders(
  current: DriveFolderRef[],
  change: { mode: 'use' | 'add' | 'remove' | 'clear'; folder?: DriveFolderRef },
): { folders: DriveFolderRef[] } | { error: string } {
  if (change.mode === 'clear') return { folders: [] };
  const folder = change.folder;
  if (!folder || !isDriveFolderId(folder.id)) return { error: 'That is not a Drive folder.' };
  const named = { id: folder.id, name: folder.name.trim().slice(0, 200) };
  if (change.mode === 'use') return { folders: [named] };
  if (change.mode === 'remove') return { folders: current.filter((f) => f.id !== folder.id) };
  // add
  if (folder.id === 'root' || current.some((f) => f.id === 'root')) {
    return { error: '"My Drive" already holds every folder, so it can only be used on its own.' };
  }
  if (current.some((f) => f.id === folder.id)) return { folders: current };
  if (current.length >= MAX_DRIVE_FOLDERS) {
    return { error: `A brand can use at most ${MAX_DRIVE_FOLDERS} folders. Remove one first.` };
  }
  return { folders: [...current, named] };
}
