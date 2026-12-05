'use client';

import { useState } from 'react';
import { upload } from '@vercel/blob/client';
import { attachEditedDriveClip } from './actions';

const FREECUT_URL = 'https://freecut-editor.vercel.app/';

/**
 * Human Studio's manual-editing escape hatch: FreeCut (tools/freecut-editor)
 * is a real, full-featured NLE, but it's local-first and browser-only — no
 * server/headless mode we can call from our own pipeline — so there's no
 * way to pass it a clip and get one back automatically. This is the
 * deliberately manual loop instead: open it in a new tab, download the
 * clip, edit by hand, export, then upload the result here to replace the
 * pending item before approving.
 */
export function EditInStudio({ contentItemId, assetPath }: { contentItemId: string; assetPath: string }) {
  const [status, setStatus] = useState<'idle' | 'uploading' | 'done' | 'error'>('idle');
  const [message, setMessage] = useState<string | null>(null);

  async function handleFile(file: File | undefined) {
    if (!file) return;
    setStatus('uploading');
    setMessage(null);
    try {
      const blob = await upload(`drive-library/manual/${contentItemId}-${Date.now()}.mp4`, file, {
        access: 'public',
        handleUploadUrl: '/api/drive-library/upload',
        clientPayload: JSON.stringify({ contentItemId }),
      });
      const result = await attachEditedDriveClip(contentItemId, blob.url);
      if (result.error) {
        setStatus('error');
        setMessage(result.error);
        return;
      }
      setStatus('done');
      setMessage('Replaced — reloading…');
      window.location.reload();
    } catch (err) {
      setStatus('error');
      setMessage(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem', marginTop: '0.6rem' }}>
      <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
        <a href={FREECUT_URL} target="_blank" rel="noreferrer">
          <button type="button">✂️ Edit in Studio ↗</button>
        </a>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', cursor: 'pointer' }}>
          <input
            type="file"
            accept="video/*"
            style={{ display: 'none' }}
            disabled={status === 'uploading'}
            onChange={(e) => handleFile(e.target.files?.[0])}
          />
          <span className="pill" style={{ cursor: 'pointer' }}>
            {status === 'uploading' ? 'Uploading…' : '⬆️ Upload edited clip'}
          </span>
        </label>
      </div>
      <div className="section-hint">
        Download this clip ({assetPath ? 'use the preview above' : 'no preview yet'}), open the editor, trim/add
        music/text your way, export, then upload the result here — it replaces this clip before you approve.
      </div>
      {message && (
        <div className="section-hint" style={{ color: status === 'error' ? 'var(--danger, #c0392b)' : undefined }}>
          {message}
        </div>
      )}
    </div>
  );
}
