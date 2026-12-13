'use client';

import dynamic from 'next/dynamic';
import { useState } from 'react';
import { PhotoEditor } from './photo-editor';
import { AiTools } from './ai-tools';

// The studio touches window/document as soon as it loads, so it only ever
// loads in the browser, and only when someone opens it.
const ShadowStudio = dynamic(() => import('./product-studio/ShadowStudio'), {
  ssr: false,
  loading: () => <p className="pe-mode-note">Loading Product studio…</p>,
});

type Mode = 'quick' | 'ai' | 'product' | 'pro';

const MODES: { id: Mode; label: string; blurb: string }[] = [
  { id: 'quick', label: 'Quick edit', blurb: 'Jewellery fix (metal colour, sparkle, white background), crop, frame, rotate, brighten and looks. Works well on a phone.' },
  {
    id: 'ai',
    label: 'AI tools',
    blurb: 'One-press jewellery shot on white with a shadow or reflection, remove backgrounds, erase dust, fix light and upscale, with AI that runs on this device.',
  },
  {
    id: 'product',
    label: 'Product studio',
    blurb: 'Product listing pictures: cut out a plain background, add text, callouts and size lines, line things up, export PNG or JPG.',
  },
  {
    id: 'pro',
    label: 'Pro editor',
    blurb: 'A full layered editor (layers, masks, brushes, curves, text, PSD files). Best on a computer.',
  },
];

const PRO_URL = '/photocraft/index.html';

export function EditorModes() {
  const [mode, setMode] = useState<Mode>('quick');
  const [proStarted, setProStarted] = useState(false);
  const current = MODES.find((m) => m.id === mode)!;

  return (
    <section className="pe-modes">
      <div className="pe-mode-tabs" role="tablist" aria-label="Photo editor mode">
        {MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            role="tab"
            aria-selected={mode === m.id}
            className={`pe-mode-tab${mode === m.id ? ' is-on' : ''}`}
            onClick={() => setMode(m.id)}
          >
            {m.label}
          </button>
        ))}
      </div>
      <p className="pe-mode-note">{current.blurb} Free, and your photos stay on this device.</p>

      {mode === 'quick' && <PhotoEditor />}

      {mode === 'ai' && <AiTools />}

      {mode === 'product' && (
        <div className="pe-wide">
          <ShadowStudio />
          <p className="pe-credit">
            Product studio is adapted from{' '}
            <a href="https://github.com/rodneyzhang4marine-oss/product-image-studio" target="_blank" rel="noreferrer">
              Product Image Studio
            </a>{' '}
            (MIT licence). Tip: on a phone the panels stack; a computer gives the side-by-side layout.
          </p>
        </div>
      )}

      {mode === 'pro' && (
        <div className="pe-wide">
          {!proStarted ? (
            <div className="pe-pro-start">
              <h2>Pro editor</h2>
              <p>
                A full layered photo editor that runs in your browser: layers, masks, adjustment layers, brushes, text,
                and real Photoshop (.psd) files. Nothing is uploaded; files open from and save to your own computer.
              </p>
              <p className="pe-mode-note">
                The first start downloads about 35 MB, then your browser keeps it. Works best on a computer with Chrome,
                Edge or Safari. On a phone it is slow and small.
              </p>
              <div className="pe-pro-actions">
                <button type="button" onClick={() => setProStarted(true)}>
                  Start Pro editor
                </button>
                <a className="pe-pro-link" href={PRO_URL} target="_blank" rel="noreferrer">
                  Open full screen in a new tab
                </a>
              </div>
            </div>
          ) : (
            <>
              <iframe className="pe-pro-frame" src={PRO_URL} title="Pro editor" allow="clipboard-read; clipboard-write; fullscreen" />
              <p className="pe-credit">
                <a className="pe-pro-link" href={PRO_URL} target="_blank" rel="noreferrer">
                  Open full screen in a new tab
                </a>{' '}
                · Pro editor is{' '}
                <a href="https://github.com/storytold/photocraft" target="_blank" rel="noreferrer">
                  PhotoCraft
                </a>{' '}
                0.24.6 (MIT / Apache-2.0), hosted on this site unchanged.
              </p>
            </>
          )}
        </div>
      )}
    </section>
  );
}
