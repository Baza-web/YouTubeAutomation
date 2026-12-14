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
 * which only touches Brand.driveFolderId — nothing in Drive is changed.
 *
 * The window is portalled to <body>, so its own little forms are never
 * nested inside the brand's "Edit" form when the button sits in there.
 */
export function DriveFolderBrowser({
  brandId,
  currentFolderId,
  currentFolderName,
}: {
  brandId: string;
  currentFolderId: string | null;
  currentFolderName?: string | null;
}) {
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

  const pickForm = (folder: FolderNode, label: string, className?: string) => (
    <form action={setDriveFolder} onSubmit={() => setSaving(folder.id)}>
      <input type="hidden" name="brandId" value={brandId} />
      <input type="hidden" name="driveFolderId" value={folder.id} />
      <input type="hidden" name="folderName" value={folder.name} />
      <button type="submit" className={className} disabled={saving !== null}>
        {saving === folder.id ? 'Saving…' : label}
      </button>
    </form>
  );

  const windowContent = (
    <dialog
      ref={dialogRef}
      className="drive-picker"
      aria-labelledby={`drive-picker-title-${brandId}`}
      onClose={() => setOpen(false)}
      onClick={(e) => {
        // A click on the dimmed area around the window closes it.
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div className="drive-picker-panel">
        <div className="drive-picker-head">
          <h3 id={`drive-picker-title-${brandId}`}>Pick a Drive folder</h3>
          <button type="button" className="drive-picker-close" aria-label="Close" onClick={() => setOpen(false)}>
            ×
          </button>
        </div>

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
                <li key={folder.id} className={`drive-browser-row${folder.id === currentFolderId ? ' is-current' : ''}`}>
                  <button
                    type="button"
                    className="drive-picker-open"
                    onClick={() => setPath([...path, folder])}
                    title="Open this folder"
                  >
                    <span aria-hidden="true">📁</span> {folder.name}
                    {folder.id === currentFolderId && <span className="drive-picker-badge">in use</span>}
                    <span className="drive-picker-chevron" aria-hidden="true">›</span>
                  </button>
                  {pickForm(folder, 'Use this folder', 'secondary')}
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="drive-picker-foot">
          {current.id !== 'root' && pickForm(current, `Use "${current.name}"`)}
          {currentFolderId &&
            pickForm({ id: '', name: '' }, 'Stop using Drive', 'secondary drive-picker-clear')}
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
        📂 {currentFolderId ? 'Change Drive folder' : 'Pick a Drive folder'}
      </button>
      {currentFolderId && currentFolderName && (
        <span className="section-hint drive-picker-current">
          Using <strong>{currentFolderName}</strong>
        </span>
      )}
      {mounted && createPortal(windowContent, document.body)}
    </>
  );
}
