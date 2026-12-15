'use client';

import { useState, useTransition } from 'react';
import { createCreativeAction, suggestAdWordsAction } from './actions';
import { SubmitButton } from '../ui';

export const CTA_LABEL: Record<string, string> = {
  LEARN_MORE: 'Learn more',
  SHOP_NOW: 'Shop now',
  CONTACT_US: 'Contact us',
  SEND_MESSAGE: 'Send message',
  WHATSAPP_MESSAGE: 'WhatsApp us',
  SIGN_UP: 'Sign up',
  GET_QUOTE: 'Get quote',
  BOOK_NOW: 'Book now',
};

type Preview = { kind: 'image' | 'video' | 'none'; src: string | null };
type Words = { primaryText: string; headline: string; description: string };

const PLACEMENTS = [
  { key: 'feed', label: 'Feed' },
  { key: 'story', label: 'Story' },
  { key: 'reel', label: 'Reel' },
] as const;

function Media({ preview, tall }: { preview: Preview; tall: boolean }) {
  if (preview.kind === 'video' && preview.src) {
    return <video className="adpv-media" src={preview.src} muted playsInline loop autoPlay preload="metadata" />;
  }
  if (preview.kind === 'image' && preview.src) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img className="adpv-media" src={preview.src} alt="" referrerPolicy="no-referrer" />;
  }
  return <div className={`adpv-media adpv-blank${tall ? ' is-tall' : ''}`}>No preview</div>;
}

/**
 * Step 4 of the Ad Studio: the words, with three AI suggestions on request
 * and a live preview of how the ad looks in the Feed, a Story and a Reel.
 * Saving makes the ad (a creative) and moves on to budget and dates.
 */
export function StudioWords({
  brandId,
  brandName,
  asset,
  preview,
  back,
  callToActions,
  canSuggest,
}: {
  brandId: string;
  brandName: string;
  asset: { id: string; name: string; mediaType: string };
  preview: Preview;
  back: string;
  callToActions: readonly string[];
  canSuggest: boolean;
}) {
  const [words, setWords] = useState<Words>({ primaryText: '', headline: '', description: '' });
  const [cta, setCta] = useState('SHOP_NOW');
  const [placement, setPlacement] = useState<(typeof PLACEMENTS)[number]['key']>('feed');
  const [note, setNote] = useState('');
  const [options, setOptions] = useState<Words[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const ask = () => {
    setError(null);
    start(async () => {
      const result = await suggestAdWordsAction(brandId, asset.id, note);
      if (result.error) setError(result.error);
      setOptions(result.options ?? []);
    });
  };

  const set = (key: keyof Words) => (e: { target: { value: string } }) => setWords((w) => ({ ...w, [key]: e.target.value }));
  const tall = placement !== 'feed';

  return (
    <div className="adst-words">
      <form action={createCreativeAction} className="adst-words-form">
        <input type="hidden" name="back" value={back} />
        <input type="hidden" name="brandId" value={brandId} />
        <input type="hidden" name="platform" value="META" />
        <input type="hidden" name="source" value={`asset:${asset.id}`} />
        <input type="hidden" name="then" value="budget" />
        <input type="hidden" name="utm_source" value="meta" />
        <input type="hidden" name="utm_medium" value="paid_social" />

        {canSuggest && (
          <div className="adst-suggest">
            <label>
              Anything the ad should say? (optional)
              <input type="text" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. new blue sapphire rings, made to order" maxLength={400} />
            </label>
            <button type="button" className="secondary" onClick={ask} disabled={pending}>
              {pending ? 'Writing… about 20 seconds' : options.length ? 'Suggest different words' : 'Suggest words with AI'}
            </button>
            {error && <p className="ads-muted">{error}</p>}
            {options.length > 0 && (
              <div className="adst-options">
                {options.map((o, i) => (
                  <button key={i} type="button" className="adst-option" onClick={() => setWords(o)}>
                    <strong>{o.headline}</strong>
                    <span>{o.primaryText}</span>
                    <em>Use this</em>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        <label>
          Main text
          <textarea name="primaryText" rows={4} required value={words.primaryText} onChange={set('primaryText')} maxLength={2200} placeholder="What people read above the photo or video" />
        </label>
        <label>
          Headline
          <input type="text" name="headline" required value={words.headline} onChange={set('headline')} maxLength={255} placeholder="Short, under 40 characters" />
        </label>
        <label>
          Line under the headline (optional)
          <input type="text" name="description" value={words.description} onChange={set('description')} maxLength={255} />
        </label>
        <div className="adst-two">
          <label>
            Button
            <select name="callToAction" value={cta} onChange={(e) => setCta(e.target.value)}>
              {callToActions.map((c) => (
                <option key={c} value={c}>
                  {CTA_LABEL[c] ?? c.replace(/_/g, ' ').toLowerCase()}
                </option>
              ))}
            </select>
          </label>
          <label>
            Website link (where the button takes people)
            <input type="url" name="destinationUrl" placeholder="https://…" pattern="https://.*" required />
          </label>
        </div>
        <label>
          Name for this ad (only you see it)
          <input type="text" name="name" required defaultValue={asset.name.slice(0, 60)} maxLength={120} />
        </label>
        <SubmitButton pendingLabel="Saving…">Save the ad and set the budget</SubmitButton>
      </form>

      <div className="adst-preview" aria-label="Preview">
        <div className="adst-preview-tabs" role="tablist">
          {PLACEMENTS.map((p) => (
            <button key={p.key} type="button" role="tab" aria-selected={placement === p.key} className={placement === p.key ? 'is-current' : undefined} onClick={() => setPlacement(p.key)}>
              {p.label}
            </button>
          ))}
        </div>
        <div className={`adpv adpv-${placement}`}>
          <div className="adpv-head">
            <span className="adpv-avatar" aria-hidden="true">
              {brandName.slice(0, 1).toUpperCase()}
            </span>
            <span>
              <strong>{brandName}</strong>
              <small>Sponsored</small>
            </span>
          </div>
          {!tall && <p className="adpv-text">{words.primaryText || 'Your main text shows here.'}</p>}
          <div className="adpv-frame">
            <Media preview={preview} tall={tall} />
            {tall && <p className="adpv-overlay">{words.primaryText || 'Your main text shows here.'}</p>}
          </div>
          <div className="adpv-foot">
            <span className="adpv-headline">
              <strong>{words.headline || 'Your headline'}</strong>
              {words.description && <small>{words.description}</small>}
            </span>
            <span className="adpv-cta">{CTA_LABEL[cta] ?? cta}</span>
          </div>
        </div>
        <p className="ads-muted">A preview only. Meta may crop or arrange it a little differently.</p>
      </div>
    </div>
  );
}
