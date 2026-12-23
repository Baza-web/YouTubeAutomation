'use client';

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { setDriveFolder } from './actions';

type FolderNode = { id: string; name: string };

/**
 * Pop-out Drive folder picker: a button that opens a window over the page
 * ("My Drive" → subfolders → subfolders) instead of a dropdown or a list
 * that unfolds inside the page. Backed by /api/drive-folders (one call per
 * level drilled into) and saves through the setDriveFolder server action,
 * which only touches the brand's folder fields — nothing in Drive is changed.
 *
 * A brand can use several folders: once one is in use, every other folder
 * offers "Add this folder", and the folders in use are listed at the top
 * with "Remove" (which only stops the app using that folder).
 *
 * The window is portalled to <body>, so its own little forms are never
 * nested inside the brand's "Edit" form when the button sits in there.
 */
/** Most folders one brand can use — the same number the server checks (drive-folders.ts). */
const MAX_GENERAL = 10;
const MAX_PRIORITY = 2;

export function DriveFolderBrowser({
  brandId,
  currentFolders,
  list = 'general',
}: {
  brandId: string;
  /** The folders the brand uses now, main folder first. */
  currentFolders: FolderNode[];
  /** Which of the brand's two lists this picker changes: the general folders, or the ones that go first. */
  list?: 'general' | 'priority';
}) {
  const priority = list === 'priority';
  const MAX_FOLDERS = priority ? MAX_PRIORITY : MAX_GENERAL;
  const titleId = `drive-picker-title-${list}-${brandId}`;
  const inUse = new Set(currentFolders.map((f) => f.id));
  const onWholeDrive = inUse.has('root');
  // With a folder already in use, picking another adds it (unless the whole of My Drive is in use, which holds everything).
  const adding = priority || (currentFolders.length > 0 && !onWholeDrive);
  const full = adding && currentFolders.length >= MAX_FOLDERS;
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [path, setPath] = useState<FolderNode[]>([{ id: 'root', name: 'My Drive' }]);
  const [folders, setFolders] = useState<FolderNode[]>([]);
  const [filter, setFilter] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);

  const current = path[path.length - 1];

  useEffect(() => setMounted(true), []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
    document.documentElement.classList.toggle('drive-picker-lock', open);
    return () => document.documentElement.classList.remove('drive-picker-lock');
  }, [open, mounted]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setFilter('');
    fetch(`/api/drive-folders?brandId=${encodeURIComponent(brandId)}&parentId=${encodeURIComponent(current.id)}`)
      .then((res) => res.json())
      .then((data) => {
        if (cancelled) return;
        if (data.error) setError(data.error);
        else setFolders(data.folders ?? []);
      })
      .catch(() => {
        if (!cancelled) setError('Could not load folders.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, brandId, current.id]);

  const shown = filter.trim()
    ? folders.filter((f) => f.name.toLowerCase().includes(filter.trim().toLowerCase()))
    : folders;

  const pickForm = (folder: FolderNode, label: string, className?: string, mode: 'use' | 'add' | 'remove' | 'clear' = 'use') => (
    <form action={setDriveFolder} onSubmit={() => setSaving(`${mode}:${folder.id}`)}>
      <input type="hidden" name="brandId" value={brandId} />
      <input type="hidden" name="driveFolderId" value={folder.id} />
      <input type="hidden" name="folderName" value={folder.name} />
      <input type="hidden" name="mode" value={mode} />
      <input type="hidden" name="list" value={list} />
      <button type="submit" className={className} disabled={saving !== null}>
        {saving === `${mode}:${folder.id}` ? 'Saving…' : label}
      </button>
    </form>
  );
  /** The button beside a folder: add it, use it, or (when already in use) remove it. */
  const rowAction = (folder: FolderNode) => {
    if (inUse.has(folder.id)) return priority || currentFolders.length > 1 ? pickForm(folder, 'Remove', 'secondary', 'remove') : null;
    if (!adding) return pickForm(folder, 'Use this folder', 'secondary', 'use');
    if (full) return null;
    return pickForm(folder, 'Add this folder', 'secondary', 'add');
  };

  const windowContent = (
    <dialog
      ref={dialogRef}
      className="drive-picker"
      aria-labelledby={titleId}
      onClose={() => setOpen(false)}
      onClick={(e) => {
        // A click on the dimmed area around the window closes it.
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div className="drive-picker-panel">
        <div className="drive-picker-head">
          <h3 id={titleId}>{priority ? 'Priority folders' : adding ? 'Drive folders' : 'Pick a Drive folder'}</h3>
          <button type="button" className="drive-picker-close" aria-label="Close" onClick={() => setOpen(false)}>
            ×
          </button>
        </div>

        {currentFolders.length > 0 && (
          <div className="drive-picker-inuse">
            <div className="drive-picker-inuse-title">
              In use{currentFolders.length > 1 ? ` (${currentFolders.length})` : ''}
            </div>
            <ul>
              {currentFolders.map((folder) => (
                <li key={folder.id}>
                  <span className="drive-picker-inuse-name">
                    <span aria-hidden="true">📁</span>{' '}
                    {folder.name || folders.find((f) => f.id === folder.id)?.name || (folder.id === 'root' ? 'My Drive' : 'Folder')}
                  </span>
                  {(priority || currentFolders.length > 1) && pickForm(folder, 'Remove', 'secondary', 'remove')}
                </li>
              ))}
            </ul>
            <div className="section-hint">
              {onWholeDrive
                ? 'The whole of My Drive is in use. Pick a folder below to use that instead.'
                : full
                  ? `That is the most a brand can use (${MAX_FOLDERS}). Remove one to add another.`
                  : 'Add more folders below if you need them. Remove only stops the app using a folder; nothing in your Drive changes.'}
            </div>
          </div>
        )}

        <nav className="drive-browser-breadcrumb" aria-label="Folder path">
          {path.map((node, i) => (
            <span key={node.id}>
              {i > 0 && <span aria-hidden="true"> / </span>}
              <button
                type="button"
                className="link-button"
                disabled={i === path.length - 1}
                onClick={() => setPath(path.slice(0, i + 1))}
              >
                {node.name}
              </button>
            </span>
          ))}
        </nav>

        {folders.length > 6 && (
          <input
            type="search"
            className="drive-picker-search"
            placeholder={`Search in "${current.name}"`}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            aria-label={`Search folders in ${current.name}`}
          />
        )}

        <div className="drive-picker-body">
          {loading && <div className="section-hint">Loading folders…</div>}
          {error && <div className="error-banner">{error}</div>}
          {!loading && !error && (
            <ul className="drive-browser-list">
              {shown.length === 0 && (
                <li className="section-hint">{filter ? 'No folder here matches that.' : 'No subfolders in here.'}</li>
              )}
              {shown.map((folder) => (
                <li key={folder.id} className={`drive-browser-row${inUse.has(folder.id) ? ' is-current' : ''}`}>
                  <button
                    type="button"
                    className="drive-picker-open"
                    onClick={() => setPath([...path, folder])}
                    title="Open this folder"
                  >
                    <span aria-hidden="true">📁</span> {folder.name}
                    {inUse.has(folder.id) && <span className="drive-picker-badge">in use</span>}
                    <span className="drive-picker-chevron" aria-hidden="true">›</span>
                  </button>
                  {rowAction(folder)}
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="drive-picker-foot">
          {current.id !== 'root' &&
            !inUse.has(current.id) &&
            !full &&
            (adding ? pickForm(current, `Add "${current.name}"`, undefined, 'add') : pickForm(current, `Use "${current.name}"`, undefined, 'use'))}
          {!priority && currentFolders.length > 0 &&
            pickForm({ id: '', name: '' }, 'Stop using Drive', 'secondary drive-picker-clear', 'clear')}
          <button type="button" className="secondary" onClick={() => setOpen(false)}>
            Cancel
          </button>
        </div>
      </div>
    </dialog>
  );

  return (
    <>
      <button type="button" className="secondary" onClick={() => setOpen(true)}>
        📂 {priority ? (currentFolders.length === 0 ? 'Pick a priority folder' : 'Change priority folders') : currentFolders.length === 0 ? 'Pick a Drive folder' : onWholeDrive ? 'Change Drive folder' : 'Change or add Drive folders'}
      </button>
      {mounted && createPortal(windowContent, document.body)}
    </>
  );
}
