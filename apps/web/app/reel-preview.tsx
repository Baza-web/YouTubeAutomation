'use client';

import { useEffect, useRef, useState } from 'react';

/**
 * The in-page player for a finished video.
 *
 * Rows on the Schedule and Review lists are <details> boxes, and every box
 * used to hold a live <video>. A page of ten or twenty players all fetching
 * at once is too much for an iPhone on mobile data: Safari gives up and
 * shows a black box with a crossed-out play button, even though the file is
 * fine. So the player only exists while its row is open (it is removed
 * again when the row closes), and it asks for the first frame
 * (#t=0.001) so iPhones show a picture instead of black.
 * If loading still fails, it says so and offers to try again.
 */
export function ReelPreview({ src, preload }: { src: string; preload: 'metadata' | 'none' }) {
  const holderRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const row = holderRef.current?.closest('details');
    if (!row) {
      setOpen(true);
      return;
    }
    const sync = () => setOpen(row.open);
    sync();
    row.addEventListener('toggle', sync);
    return () => row.removeEventListener('toggle', sync);
  }, []);

  const withFirstFrame = src.includes('#') ? src : `${src}#t=0.001`;

  return (
    <div ref={holderRef} className="reel-preview-holder">
      {open && !failed && (
        // eslint-disable-next-line jsx-a11y/media-has-caption
        <video
          key={attempt}
          className="reel-preview"
          src={withFirstFrame}
          controls
          preload={preload}
          playsInline
          onError={() => setFailed(true)}
        />
      )}
      {open && failed && (
        <div className="reel-preview reel-preview-failed">
          <p>The preview didn&apos;t load on this connection. The video file itself is safe.</p>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setFailed(false);
              setAttempt((n) => n + 1);
            }}
          >
            Load the preview again
          </button>
          <a href={src} target="_blank" rel="noreferrer">
            Open the video on its own
          </a>
        </div>
      )}
    </div>
  );
}
