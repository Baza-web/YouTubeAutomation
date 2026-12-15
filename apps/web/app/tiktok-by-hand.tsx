'use client';

import { useEffect, useRef, useState } from 'react';
import { tiktokDownloadUrl } from './tiktok-hand-mark';

/**
 * The caption as text a person can select, with a Copy button. Copying can
 * be refused by some browsers, so on a refusal the text is selected instead.
 */
export function CopyCaption({ id, text }: { id: string; text: string }) {
  const [copied, setCopied] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  return (
    <div className="tiktok-caption">
      <textarea id={id} ref={field} readOnly rows={3} value={text} aria-label="Caption for TikTok" />
      <button
        type="button"
        className="secondary"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            setCopied(true);
            setTimeout(() => setCopied(false), 2500);
          } catch {
            field.current?.focus();
            field.current?.select();
          }
        }}
      >
        {copied ? 'Copied' : 'Copy caption'}
      </button>
    </div>
  );
}

type SendState = 'idle' | 'loading' | 'ready' | 'sent' | 'failed';

/**
 * Gets the approved video onto the phone. "Download video" works everywhere.
 * On a phone whose browser can hand a file to another app, "Send to TikTok
 * app" opens the phone's own share menu with the video in it — the person
 * picks TikTok there. This site never posts to TikTok itself.
 */
export function VideoForTikTok({ videoUrl, fileName, caption }: { videoUrl: string; fileName: string; caption: string }) {
  const [canSend, setCanSend] = useState(false);
  const [state, setState] = useState<SendState>('idle');
  const [captionCopied, setCaptionCopied] = useState(false);
  const file = useRef<File | null>(null);
  const download = tiktokDownloadUrl(videoUrl);

  useEffect(() => {
    try {
      const probe = new File([''], 'probe.mp4', { type: 'video/mp4' });
      setCanSend(
        window.matchMedia('(pointer: coarse)').matches &&
          typeof navigator.share === 'function' &&
          typeof navigator.canShare === 'function' &&
          navigator.canShare({ files: [probe] }),
      );
    } catch {
      setCanSend(false);
    }
  }, []);

  const send = async () => {
    if (state === 'loading') return;
    // Copy the caption first, while the tap still counts as the person's own action.
    navigator.clipboard?.writeText(caption).then(
      () => setCaptionCopied(true),
      () => undefined,
    );
    try {
      if (!file.current) {
        setState('loading');
        const response = await fetch(videoUrl);
        if (!response.ok) throw new Error(`The video answered ${response.status}`);
        file.current = new File([await response.blob()], fileName, { type: 'video/mp4' });
      }
      if (!navigator.canShare({ files: [file.current] })) throw new Error('This browser cannot hand over the video');
      await navigator.share({ files: [file.current] });
      setState('sent');
    } catch (err) {
      const name = err instanceof DOMException ? err.name : '';
      // The phone wants a fresh tap once the file has loaded, or the person closed the share menu: keep the file ready.
      if (file.current && (name === 'NotAllowedError' || name === 'AbortError')) setState('ready');
      else setState('failed');
    }
  };

  return (
    <div className="tiktok-video">
      <div className="tiktok-video-buttons">
        {canSend && (
          <button type="button" onClick={send} disabled={state === 'loading'} aria-busy={state === 'loading' || undefined}>
            {state === 'loading' && <span className="btn-spinner" aria-hidden="true" />}
            {state === 'loading'
              ? 'Getting the video…'
              : state === 'ready'
                ? 'Video ready — tap to send'
                : state === 'sent'
                  ? 'Send again'
                  : 'Send to TikTok app'}
          </button>
        )}
        <a
          className={`button${canSend ? ' secondary' : ''}`}
          href={download.url}
          {...(download.forced ? {} : { download: fileName, target: '_blank', rel: 'noreferrer' })}
        >
          Download video
        </a>
      </div>
      <p className="section-hint" role="status">
        {state === 'sent'
          ? `Handed to your phone's share menu.${captionCopied ? ' The caption is copied — paste it in TikTok.' : ''}`
          : state === 'failed'
            ? 'The video could not be handed over from here. Use "Download video" instead.'
            : state === 'ready'
              ? `The video is loaded.${captionCopied ? ' The caption is copied.' : ''} Tap the button once more and pick TikTok.`
              : canSend
                ? '"Send to TikTok app" copies the caption and opens your phone\'s share menu — pick TikTok there. Or download the video and pick it from your gallery inside TikTok.'
                : 'Saves the approved video file. On a phone it lands in your downloads or gallery, ready to pick inside TikTok.'}
      </p>
    </div>
  );
}
