'use client';

import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { LOOKS, applyLook } from './looks';
import { METALS, NO_JEWELLERY, applyJewellery, type JewelleryOpts } from './jewellery';

/**
 * Free photo editor — a stand-alone extra, separate from the video engine.
 * Everything happens in this browser: the photo is never uploaded, stored
 * or sent anywhere, and there is no paid service behind it. Edits are drawn
 * on a canvas and the result is downloaded (or shared to Photos on a phone).
 *
 * Colour changes are done pixel by pixel rather than with canvas `filter`,
 * because Safari on iPhone ignores that property.
 */

type FrameId = 'original' | 'square' | 'portrait' | 'story' | 'landscape';
type FitMode = 'fill' | 'fit';

const FRAMES: { id: FrameId; label: string; ratio: number | null }[] = [
  { id: 'original', label: 'Original', ratio: null },
  { id: 'square', label: 'Square 1:1', ratio: 1 },
  { id: 'portrait', label: 'Portrait 4:5', ratio: 4 / 5 },
  { id: 'story', label: 'Story 9:16', ratio: 9 / 16 },
  { id: 'landscape', label: 'Wide 16:9', ratio: 16 / 9 },
];

const BACKGROUNDS = [
  { label: 'White', value: '#ffffff' },
  { label: 'Soft grey', value: '#eeeeee' },
  { label: 'Black', value: '#000000' },
];

type Adjust = { brightness: number; contrast: number; saturation: number; warmth: number };
const NO_ADJUST: Adjust = { brightness: 0, contrast: 0, saturation: 0, warmth: 0 };

type Edit = {
  frame: FrameId;
  fit: FitMode;
  background: string;
  rotation: 0 | 90 | 180 | 270;
  flip: boolean;
  zoom: number;
  panX: number; // fraction of the output width
  panY: number; // fraction of the output height
  adjust: Adjust;
  jewellery: JewelleryOpts;
  look: string; // '' = none
  lookAmount: number; // 0..100
};

const START: Edit = { frame: 'original', fit: 'fill', background: '#ffffff', rotation: 0, flip: false, zoom: 1, panX: 0, panY: 0, adjust: NO_ADJUST, jewellery: NO_JEWELLERY, look: '', lookAmount: 100 };

const PREVIEW_MAX = 1000;
const EXPORT_MAX = 4096;

function outputSize(img: HTMLImageElement, edit: Edit): { w: number; h: number } {
  const turned = edit.rotation % 180 !== 0;
  const iw = turned ? img.naturalHeight : img.naturalWidth;
  const ih = turned ? img.naturalWidth : img.naturalHeight;
  const ratio = FRAMES.find((f) => f.id === edit.frame)?.ratio ?? null;
  if (!ratio) return { w: iw, h: ih };
  // Fill: the biggest frame that fits inside the photo. Fit: the smallest frame that holds all of it.
  if (edit.fit === 'fill') return iw / ih > ratio ? { w: ih * ratio, h: ih } : { w: iw, h: iw / ratio };
  return iw / ih > ratio ? { w: iw, h: iw / ratio } : { w: ih * ratio, h: ih };
}

/** Largest pan (as a fraction of the output) that still leaves no empty edge in fill mode. */
function panLimits(img: HTMLImageElement, edit: Edit): { x: number; y: number } {
  const { w, h } = outputSize(img, edit);
  const turned = edit.rotation % 180 !== 0;
  const iw = turned ? img.naturalHeight : img.naturalWidth;
  const ih = turned ? img.naturalWidth : img.naturalHeight;
  const base = edit.fit === 'fill' ? Math.max(w / iw, h / ih) : Math.min(w / iw, h / ih);
  const dw = iw * base * edit.zoom;
  const dh = ih * base * edit.zoom;
  if (edit.fit === 'fit') return { x: 0.5 + dw / w / 2, y: 0.5 + dh / h / 2 };
  return { x: Math.max(0, (dw - w) / 2 / w), y: Math.max(0, (dh - h) / 2 / h) };
}

function clampPan(img: HTMLImageElement, edit: Edit): Edit {
  const lim = panLimits(img, edit);
  return { ...edit, panX: Math.max(-lim.x, Math.min(lim.x, edit.panX)), panY: Math.max(-lim.y, Math.min(lim.y, edit.panY)) };
}

function applyAdjust(ctx: CanvasRenderingContext2D, w: number, h: number, a: Adjust) {
  if (!a.brightness && !a.contrast && !a.saturation && !a.warmth) return;
  const data = ctx.getImageData(0, 0, w, h);
  const px = data.data;
  const c = a.contrast * 1.28;
  const cf = (259 * (c + 255)) / (255 * (259 - c));
  const bright = a.brightness * 1.5;
  const sat = 1 + a.saturation / 100;
  const warm = a.warmth * 0.6;
  for (let i = 0; i < px.length; i += 4) {
    let r = px[i] + bright;
    let g = px[i + 1] + bright;
    let b = px[i + 2] + bright;
    r = cf * (r - 128) + 128;
    g = cf * (g - 128) + 128;
    b = cf * (b - 128) + 128;
    const gray = 0.299 * r + 0.587 * g + 0.114 * b;
    r = gray + (r - gray) * sat + warm;
    g = gray + (g - gray) * sat;
    b = gray + (b - gray) * sat - warm;
    px[i] = r < 0 ? 0 : r > 255 ? 255 : r;
    px[i + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
    px[i + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
  }
  ctx.putImageData(data, 0, 0);
}

/** Draws the edited photo onto `canvas`, scaled so its longest side is at most `maxSide`. */
function render(canvas: HTMLCanvasElement, img: HTMLImageElement, edit: Edit, maxSide: number, original = false) {
  const full = outputSize(img, edit);
  const scale = Math.min(1, maxSide / Math.max(full.w, full.h));
  const w = Math.max(1, Math.round(full.w * scale));
  const h = Math.max(1, Math.round(full.h * scale));
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return;
  ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = edit.background;
  ctx.fillRect(0, 0, w, h);
  const turned = edit.rotation % 180 !== 0;
  const iw = turned ? img.naturalHeight : img.naturalWidth;
  const ih = turned ? img.naturalWidth : img.naturalHeight;
  const base = edit.fit === 'fill' ? Math.max(full.w / iw, full.h / ih) : Math.min(full.w / iw, full.h / ih);
  const s = base * edit.zoom * scale;
  ctx.save();
  ctx.translate(w / 2 + edit.panX * w, h / 2 + edit.panY * h);
  ctx.rotate((edit.rotation * Math.PI) / 180);
  if (edit.flip) ctx.scale(-1, 1);
  ctx.scale(s, s);
  ctx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2);
  ctx.restore();
  if (original) return;
  applyJewellery(ctx, w, h, edit.jewellery);
  if (edit.look) applyLook(ctx, w, h, edit.look, edit.lookAmount);
  applyAdjust(ctx, w, h, edit.adjust);
}

function Slider({ label, value, min, max, step = 1, unit, onChange }: { label: string; value: number; min: number; max: number; step?: number; unit?: string; onChange: (v: number) => void }) {
  return (
    <label className="pe-slider">
      <span className="pe-slider-head">
        <span>{label}</span>
        <span className="pe-slider-value">{unit ? `${value}${unit}` : step < 1 ? `${value.toFixed(1)}×` : value > 0 ? `+${value}` : value}</span>
      </span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );
}

export function PhotoEditor() {
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [fileName, setFileName] = useState('photo');
  const [edit, setEdit] = useState<Edit>(START);
  const [comparing, setComparing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [canShare, setCanShare] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const drag = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const urlRef = useRef<string | null>(null);

  useEffect(() => {
    try {
      const probe = new File([new Blob(['x'], { type: 'image/jpeg' })], 'x.jpg', { type: 'image/jpeg' });
      setCanShare(typeof navigator !== 'undefined' && !!navigator.canShare && navigator.canShare({ files: [probe] }));
    } catch {
      setCanShare(false);
    }
    return () => {
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    };
  }, []);

  useEffect(() => {
    if (!img || !canvasRef.current) return;
    const id = requestAnimationFrame(() => canvasRef.current && render(canvasRef.current, img, edit, PREVIEW_MAX, comparing));
    return () => cancelAnimationFrame(id);
  }, [img, edit, comparing]);

  const openFile = useCallback((file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setMessage('That file is not a photo.');
      return;
    }
    const url = URL.createObjectURL(file);
    const next = new Image();
    next.onload = () => {
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = url;
      setImg(next);
      setEdit(START);
      setMessage(null);
      setFileName(file.name.replace(/\.[^.]+$/, '') || 'photo');
    };
    next.onerror = () => {
      URL.revokeObjectURL(url);
      setMessage('This browser could not open that photo. Try a JPG or PNG.');
    };
    next.src = url;
  }, []);

  const update = (patch: Partial<Edit>) => setEdit((prev) => (img ? clampPan(img, { ...prev, ...patch }) : { ...prev, ...patch }));
  const jewel = (patch: Partial<JewelleryOpts>) => setEdit((prev) => ({ ...prev, jewellery: { ...prev.jewellery, ...patch } }));
  const adjust = (patch: Partial<Adjust>) => setEdit((prev) => ({ ...prev, adjust: { ...prev.adjust, ...patch } }));

  const onPointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!img) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, panX: edit.panX, panY: edit.panY };
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!drag.current || !img) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const start = drag.current;
    update({ panX: start.panX + (e.clientX - start.x) / rect.width, panY: start.panY + (e.clientY - start.y) / rect.height });
  };
  const onPointerUp = () => {
    drag.current = null;
  };

  const makeFile = async (type: 'image/jpeg' | 'image/png'): Promise<File | null> => {
    if (!img) return null;
    const canvas = document.createElement('canvas');
    render(canvas, img, edit, EXPORT_MAX);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.92));
    if (!blob) return null;
    return new File([blob], `${fileName}-edited.${type === 'image/png' ? 'png' : 'jpg'}`, { type });
  };

  const download = async (type: 'image/jpeg' | 'image/png') => {
    setBusy(true);
    setMessage(null);
    try {
      const file = await makeFile(type);
      if (!file) throw new Error('no file');
      const url = URL.createObjectURL(file);
      const a = document.createElement('a');
      a.href = url;
      a.download = file.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setMessage(`Saved ${file.name}.`);
    } catch {
      setMessage('Could not make the file. Try a smaller photo.');
    } finally {
      setBusy(false);
    }
  };

  const share = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const file = await makeFile('image/jpeg');
      if (!file) throw new Error('no file');
      await navigator.share({ files: [file] });
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) setMessage('Sharing did not work here — use Download instead.');
    } finally {
      setBusy(false);
    }
  };

  const size = img ? outputSize(img, edit) : null;
  const scale = size ? Math.min(1, EXPORT_MAX / Math.max(size.w, size.h)) : 1;
  const frameRatio = FRAMES.find((f) => f.id === edit.frame)?.ratio ?? null;

  if (!img) {
    return (
      <div
        className="pe-drop card"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          openFile(e.dataTransfer.files?.[0]);
        }}
      >
        <p className="pe-drop-title">Open a photo to edit</p>
        <p className="pe-drop-note">Your photo stays on this device — nothing is uploaded.</p>
        <button type="button" onClick={() => fileRef.current?.click()}>
          Choose photo
        </button>
        <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => openFile(e.target.files?.[0])} />
        {message && <p className="pe-message">{message}</p>}
      </div>
    );
  }

  return (
    <div className="pe-root">
      <div className="pe-stage card">
        <canvas
          ref={canvasRef}
          className="pe-canvas"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          aria-label="Edited photo preview. Drag to move the photo inside the frame."
        />
        <div className="pe-stage-bar">
          <span className="pe-size">{size ? `${Math.round(size.w * scale)} × ${Math.round(size.h * scale)} px` : ''}</span>
          <button
            type="button"
            className="secondary"
            onPointerDown={() => setComparing(true)}
            onPointerUp={() => setComparing(false)}
            onPointerLeave={() => setComparing(false)}
            onKeyDown={(e) => e.key === ' ' && setComparing(true)}
            onKeyUp={() => setComparing(false)}
          >
            Hold to compare
          </button>
        </div>
      </div>

      <div className="pe-panel">
        <section className="pe-group card">
          <h3>Jewellery</h3>
          <p className="pe-hint">True metal colour, extra sparkle and a clean white backdrop.</p>
          <div className="pe-chips" role="group" aria-label="Metal">
            {METALS.map((m) => (
              <button key={m.id} type="button" className={edit.jewellery.metal === m.id ? 'pe-chip is-on' : 'pe-chip secondary'} onClick={() => jewel({ metal: m.id })}>
                {m.label}
              </button>
            ))}
          </div>
          <Slider label="Sparkle" value={edit.jewellery.sparkle} min={0} max={100} unit="%" onChange={(v) => jewel({ sparkle: v })} />
          <Slider label="White background" value={edit.jewellery.whiteBg} min={0} max={100} unit="%" onChange={(v) => jewel({ whiteBg: v })} />
          <div className="pe-chips">
            <button type="button" className="pe-chip secondary" onClick={() => jewel({ metal: 'auto', sparkle: 45, whiteBg: 75 })}>
              ✨ One-tap jewellery fix
            </button>
          </div>
        </section>

        <section className="pe-group card">
          <h3>Frame</h3>
          <div className="pe-chips">
            {FRAMES.map((f) => (
              <button key={f.id} type="button" className={edit.frame === f.id ? 'pe-chip is-on' : 'pe-chip secondary'} onClick={() => update({ frame: f.id, panX: 0, panY: 0, zoom: 1 })}>
                {f.label}
              </button>
            ))}
          </div>
          {frameRatio && (
            <>
              <div className="pe-chips">
                <button type="button" className={edit.fit === 'fill' ? 'pe-chip is-on' : 'pe-chip secondary'} onClick={() => update({ fit: 'fill', panX: 0, panY: 0 })}>
                  Fill (crop)
                </button>
                <button type="button" className={edit.fit === 'fit' ? 'pe-chip is-on' : 'pe-chip secondary'} onClick={() => update({ fit: 'fit', panX: 0, panY: 0 })}>
                  Fit (add background)
                </button>
              </div>
              <p className="pe-hint">Drag the photo to move it inside the frame.</p>
            </>
          )}
          <Slider label="Zoom" value={edit.zoom} min={frameRatio && edit.fit === 'fit' ? 0.5 : 1} max={3} step={0.1} onChange={(v) => update({ zoom: v })} />
          <div className="pe-chips">
            <button type="button" className="pe-chip secondary" onClick={() => update({ rotation: (((edit.rotation + 270) % 360) as Edit['rotation']), panX: 0, panY: 0 })}>
              ⟲ Rotate left
            </button>
            <button type="button" className="pe-chip secondary" onClick={() => update({ rotation: (((edit.rotation + 90) % 360) as Edit['rotation']), panX: 0, panY: 0 })}>
              ⟳ Rotate right
            </button>
            <button type="button" className={edit.flip ? 'pe-chip is-on' : 'pe-chip secondary'} onClick={() => update({ flip: !edit.flip })}>
              ⇋ Mirror
            </button>
          </div>
        </section>

        <section className="pe-group card">
          <h3>Background</h3>
          <p className="pe-hint">Shows where the photo does not cover the frame (Fit, or zoomed out).</p>
          <div className="pe-chips">
            {BACKGROUNDS.map((b) => (
              <button key={b.value} type="button" className={edit.background === b.value ? 'pe-chip is-on' : 'pe-chip secondary'} onClick={() => update({ background: b.value })}>
                <span className="pe-swatch" style={{ background: b.value }} /> {b.label}
              </button>
            ))}
            <label className="pe-chip pe-color secondary">
              <input type="color" value={edit.background} onChange={(e) => update({ background: e.target.value })} aria-label="Pick a background colour" /> Colour
            </label>
          </div>
        </section>

        <section className="pe-group card">
          <h3>Look</h3>
          <p className="pe-hint">One-tap colour styles. Mix with the sliders below.</p>
          <div className="pe-chips">
            <button type="button" className={!edit.look ? 'pe-chip is-on' : 'pe-chip secondary'} onClick={() => setEdit((prev) => ({ ...prev, look: '' }))}>
              None
            </button>
            {LOOKS.map((l) => (
              <button key={l.id} type="button" className={edit.look === l.id ? 'pe-chip is-on' : 'pe-chip secondary'} onClick={() => setEdit((prev) => ({ ...prev, look: l.id }))}>
                {l.label}
              </button>
            ))}
          </div>
          {edit.look && <Slider label="Look strength" value={edit.lookAmount} min={0} max={100} unit="%" onChange={(v) => setEdit((prev) => ({ ...prev, lookAmount: v }))} />}
        </section>

        <section className="pe-group card">
          <h3>Light &amp; colour</h3>
          <Slider label="Brightness" value={edit.adjust.brightness} min={-100} max={100} onChange={(v) => adjust({ brightness: v })} />
          <Slider label="Contrast" value={edit.adjust.contrast} min={-100} max={100} onChange={(v) => adjust({ contrast: v })} />
          <Slider label="Saturation" value={edit.adjust.saturation} min={-100} max={100} onChange={(v) => adjust({ saturation: v })} />
          <Slider label="Warmth" value={edit.adjust.warmth} min={-100} max={100} onChange={(v) => adjust({ warmth: v })} />
        </section>

        <section className="pe-group card pe-actions">
          <div className="pe-chips">
            <button type="button" onClick={() => download('image/jpeg')} disabled={busy}>
              {busy ? 'Saving…' : 'Download JPG'}
            </button>
            <button type="button" className="secondary" onClick={() => download('image/png')} disabled={busy}>
              Download PNG
            </button>
            {canShare && (
              <button type="button" className="secondary" onClick={share} disabled={busy}>
                Save to Photos / Share
              </button>
            )}
          </div>
          <div className="pe-chips">
            <button type="button" className="secondary" onClick={() => setEdit(START)}>
              Undo all edits
            </button>
            <button type="button" className="secondary" onClick={() => fileRef.current?.click()}>
              Open another photo
            </button>
            <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => openFile(e.target.files?.[0])} />
          </div>
          {message && <p className="pe-message">{message}</p>}
        </section>
      </div>
    </div>
  );
}
