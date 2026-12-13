'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Icon } from './icons';

type Theme = 'bold' | 'elegant';

/**
 * "Motion version" on an AI Studio video waiting for review: posts to
 * /api/motion-video (its own function, see that route for why) and shows
 * the new video in place. The video stays in the review queue either way.
 */
export function MotionVideoButton({
  contentItemId,
  defaultTheme,
  isMotion,
}: {
  contentItemId: string;
  defaultTheme: Theme;
  isMotion: boolean;
}) {
  const router = useRouter();
  const [theme, setTheme] = useState<Theme>(defaultTheme);
  const [busy, setBusy] = useState<'make' | 'standard' | null>(null);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);

  async function send(action: 'make' | 'standard') {
    setBusy(action);
    setMessage(null);
    try {
      const res = await fetch('/api/motion-video', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(action === 'make' ? { id: contentItemId, theme } : { id: contentItemId, action: 'standard' }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setMessage({
          text: data.error ?? (res.status === 504 ? 'That took too long — try again.' : `Something went wrong (${res.status}).`),
          error: true,
        });
        return;
      }
      setMessage({
        text: action === 'make' ? 'Done — watch the new version before you approve it.' : 'Back to the standard version.',
        error: false,
      });
      router.refresh();
    } catch (err) {
      setMessage({ text: err instanceof Error ? err.message : String(err), error: true });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="motion-video">
      <div className="motion-video-text">
        <strong>
          <Icon name="sparkles" size={15} /> {isMotion ? 'This is the motion version' : 'Try a motion version'}
        </strong>
        <span className="section-hint">
          Same script, voice and music, with animated captions in your brand&apos;s colours. Free — takes up to two
          minutes.
        </span>
      </div>
      <div className="motion-video-controls">
        <label className="sr-only" htmlFor={`motion-theme-${contentItemId}`}>
          Look
        </label>
        <select
          id={`motion-theme-${contentItemId}`}
          value={theme}
          onChange={(e) => setTheme(e.target.value as Theme)}
          disabled={busy !== null}
        >
          <option value="bold">Bold colour</option>
          <option value="elegant">Cream &amp; gold</option>
        </select>
        <button type="button" className="secondary" onClick={() => send('make')} disabled={busy !== null}>
          <Icon name="film" size={16} />{' '}
          {busy === 'make' ? 'Making it… up to 2 minutes' : isMotion ? 'Make it again' : 'Make motion version'}
        </button>
        {isMotion && (
          <button type="button" className="ghost" onClick={() => send('standard')} disabled={busy !== null}>
            {busy === 'standard' ? 'Switching…' : 'Use the standard version'}
          </button>
        )}
      </div>
      {message && (
        <div className="section-hint motion-video-message" role="status" style={message.error ? { color: "var(--crit)" } : undefined}>
          {message.text}
        </div>
      )}
    </div>
  );
}
