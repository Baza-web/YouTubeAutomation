'use client';

import { useEffect, useState } from 'react';
import { setDriveFolder } from './actions';

type FolderNode = { id: string; name: string };

/**
 * Click-in Drive folder browser: "My Drive" → subfolders → subfolders,
 * rather than one flat list of every folder in the account. Backed by
 * /api/drive-folders (one call per level drilled into) and saves through
 * the setDriveFolder server action, which only touches Brand.driveFolderId.
 */
export function DriveFolderBrowser({
  brandId,
  currentFolderId,
}: {
  brandId: string;
  currentFolderId: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [path, setPath] = useState<FolderNode[]>([{ id: 'root', name: 'My Drive' }]);
  const [folders, setFolders] = useState<FolderNode[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const current = path[path.length - 1];

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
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

  if (!open) {
    return (
      <button type="button" className="secondary" onClick={() => setOpen(true)}>
        📂 {currentFolderId ? 'Change Drive folder' : 'Browse your Drive folders'}
      </button>
    );
  }

  return (
    <div className="drive-browser">
      <div className="drive-browser-breadcrumb">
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
      </div>

      {loading && <div className="section-hint">Loading…</div>}
      {error && <div className="error-banner">{error}</div>}

      {!loading && !error && (
        <ul className="drive-browser-list">
          {folders.length === 0 && <li className="section-hint">No subfolders in here.</li>}
          {folders.map((folder) => (
            <li key={folder.id} className="drive-browser-row">
              <button type="button" className="link-button" onClick={() => setPath([...path, folder])}>
                📁 {folder.name}
              </button>
              <form action={setDriveFolder}>
                <input type="hidden" name="brandId" value={brandId} />
                <input type="hidden" name="driveFolderId" value={folder.id} />
                <input type="hidden" name="folderName" value={folder.name} />
                <button type="submit" className="secondary">
                  Use this folder
                </button>
              </form>
            </li>
          ))}
        </ul>
      )}

      <div className="drive-browser-actions">
        <form action={setDriveFolder}>
          <input type="hidden" name="brandId" value={brandId} />
          <input type="hidden" name="driveFolderId" value={current.id} />
          <input type="hidden" name="folderName" value={current.name} />
          <button type="submit">Use &quot;{current.name}&quot; itself</button>
        </form>
        <button type="button" className="secondary" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </div>
  );
}
