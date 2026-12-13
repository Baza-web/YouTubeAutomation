'use client';

/**
 * AI tools for the photo editor: remove background, erase objects, upscale.
 *
 * Everything runs in the visitor's browser. The models and the engines that
 * run them are files on this site (public/ai and public/ai-models), so no
 * photo — and no request about a photo — goes to anyone else.
 *
 *  - Remove background: IS-Net "general use" (Apache-2.0), run by ONNX Runtime Web (MIT).
 *  - Erase objects:     MI-GAN (MIT), run by ONNX Runtime Web.
 *  - Upscale 2x / 4x:   ESRGAN "medium" models from UpscalerJS (MIT), run by TensorFlow.js (Apache-2.0).
 *
 * Sources, checksums and licences: public/ai-models/README.txt.
 */

import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';

/* ------------------------------------------------------------------ loading */

type Ort = any; // onnxruntime-web, loaded as a plain script (window.ort)
type Tf = any; // TensorFlow.js, loaded as a plain script (window.tf)

const scriptPromises = new Map<string, Promise<void>>();
function loadScript(src: string): Promise<void> {
  let p = scriptPromises.get(src);
  if (!p) {
    p = new Promise<void>((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => {
        scriptPromises.delete(src);
        reject(new Error(`Could not load ${src}`));
      };
      document.head.appendChild(s);
    });
    scriptPromises.set(src, p);
  }
  return p;
}

async function getOrt(): Promise<Ort> {
  await loadScript('/ai/ort/ort.min.js');
  const ort = (window as any).ort;
  ort.env.wasm.wasmPaths = '/ai/ort/';
  return ort;
}

async function getTf(): Promise<Tf> {
  await loadScript('/ai/tf/tf.min.js');
  const tf = (window as any).tf;
  await tf.ready();
  return tf;
}

const MODEL_CACHE = 'baza-ai-models-v1';

/** Downloads one or more files (parts of one model) with progress, keeping a copy in this browser. */
async function fetchModel(urls: string[], totalBytes: number, onProgress: (done: number, total: number) => void): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let done = 0;
  let cache: Cache | null = null;
  try {
    cache = await caches.open(MODEL_CACHE);
  } catch {
    cache = null;
  }
  for (const url of urls) {
    let res: Response | undefined;
    try {
      res = cache ? await cache.match(url) : undefined;
    } catch {
      res = undefined;
    }
    const fromCache = !!res;
    if (!res) {
      res = await fetch(url);
      if (!res.ok) throw new Error(`Download failed (${res.status})`);
    }
    let bodyForCache: Response | null = null;
    if (!fromCache && cache) bodyForCache = res.clone();
    const reader = res.body!.getReader();
    for (;;) {
      const { done: end, value } = await reader.read();
      if (end) break;
      chunks.push(value);
      done += value.length;
      onProgress(done, totalBytes);
    }
    if (bodyForCache && cache) {
      try {
        await cache.put(url, bodyForCache);
      } catch {
        /* storage full or blocked: fine, the browser just downloads it again next time */
      }
    }
  }
  const out = new Uint8Array(done);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

const sessions = new Map<string, Promise<any>>();
function getSession(key: string, urls: string[], bytes: number, onProgress: (d: number, t: number) => void): Promise<any> {
  let p = sessions.get(key);
  if (!p) {
    p = (async () => {
      const ort = await getOrt();
      const model = await fetchModel(urls, bytes, onProgress);
      const providers = (navigator as any).gpu ? ['webgpu', 'wasm'] : ['wasm'];
      try {
        return await ort.InferenceSession.create(model, { executionProviders: providers, graphOptimizationLevel: 'all' });
      } catch {
        return await ort.InferenceSession.create(model, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
      }
    })();
    p.catch(() => sessions.delete(key));
    sessions.set(key, p);
  }
  return p;
}

const ISNET = {
  key: 'isnet',
  urls: ['/ai-models/isnet/isnet-general-use-fp16w.onnx.part0', '/ai-models/isnet/isnet-general-use-fp16w.onnx.part1'],
  bytes: 90653491,
};
const MIGAN = { key: 'migan', urls: ['/ai-models/migan/migan-512.onnx'], bytes: 26639447 };

/* ------------------------------------------------------------- canvas utils */

function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

function ctx2d(c: HTMLCanvasElement): CanvasRenderingContext2D {
  return c.getContext('2d', { willReadFrequently: true })!;
}

function cloneCanvas(src: HTMLCanvasElement): HTMLCanvasElement {
  const c = makeCanvas(src.width, src.height);
  ctx2d(c).drawImage(src, 0, 0);
  return c;
}

function hasTransparency(c: HTMLCanvasElement): boolean {
  const d = ctx2d(c).getImageData(0, 0, c.width, c.height).data;
  for (let i = 3; i < d.length; i += 16) if (d[i] < 250) return true;
  return false;
}

const MAX_SIDE = 4096;

/* ---------------------------------------------------------------- the tools */

async function removeBackground(src: HTMLCanvasElement, onProgress: (msg: string) => void): Promise<HTMLCanvasElement> {
  const session = await getSession(ISNET.key, ISNET.urls, ISNET.bytes, (d, t) =>
    onProgress(`Downloading the AI model (first time only): ${Math.round(d / 1e6)} of ${Math.round(t / 1e6)} MB`),
  );
  onProgress('Finding the subject…');
  const ort = (window as any).ort;
  const S = 1024;
  const small = makeCanvas(S, S);
  const sctx = ctx2d(small);
  sctx.imageSmoothingQuality = 'high';
  sctx.drawImage(src, 0, 0, S, S);
  const px = sctx.getImageData(0, 0, S, S).data;
  let max = 1;
  for (let i = 0; i < px.length; i += 4) max = Math.max(max, px[i], px[i + 1], px[i + 2]);
  const input = new Float32Array(3 * S * S);
  for (let i = 0, p = 0; p < S * S; i += 4, p++) {
    input[p] = px[i] / max - 0.5;
    input[S * S + p] = px[i + 1] / max - 0.5;
    input[2 * S * S + p] = px[i + 2] / max - 0.5;
  }
  const feeds: Record<string, any> = { [session.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, S, S]) };
  const out = await session.run(feeds);
  const pred: Float32Array = out[session.outputNames[0]].data;
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < S * S; i++) {
    if (pred[i] < lo) lo = pred[i];
    if (pred[i] > hi) hi = pred[i];
  }
  const range = hi - lo || 1;
  const maskSmall = makeCanvas(S, S);
  const mctx = ctx2d(maskSmall);
  const mImg = mctx.createImageData(S, S);
  for (let p = 0; p < S * S; p++) {
    const a = Math.round(((pred[p] - lo) / range) * 255);
    mImg.data[p * 4] = 0;
    mImg.data[p * 4 + 1] = 0;
    mImg.data[p * 4 + 2] = 0;
    mImg.data[p * 4 + 3] = a;
  }
  mctx.putImageData(mImg, 0, 0);
  onProgress('Cutting out…');
  const result = cloneCanvas(src);
  const rctx = ctx2d(result);
  rctx.globalCompositeOperation = 'destination-in';
  rctx.imageSmoothingQuality = 'high';
  rctx.drawImage(maskSmall, 0, 0, result.width, result.height);
  rctx.globalCompositeOperation = 'source-over';
  return result;
}

/** Bounding box of painted pixels in a mask canvas, or null if nothing is painted. */
function maskBounds(mask: HTMLCanvasElement): { x0: number; y0: number; x1: number; y1: number } | null {
  const d = ctx2d(mask).getImageData(0, 0, mask.width, mask.height).data;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < mask.height; y++) {
    for (let x = 0; x < mask.width; x++) {
      if (d[(y * mask.width + x) * 4 + 3] > 20) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  return x1 < 0 ? null : { x0, y0, x1: x1 + 1, y1: y1 + 1 };
}

async function eraseObjects(src: HTMLCanvasElement, mask: HTMLCanvasElement, onProgress: (msg: string) => void): Promise<HTMLCanvasElement> {
  const b = maskBounds(mask);
  if (!b) throw new Error('Paint over what you want to erase first.');
  const session = await getSession(MIGAN.key, MIGAN.urls, MIGAN.bytes, (d, t) =>
    onProgress(`Downloading the AI model (first time only): ${Math.round(d / 1e6)} of ${Math.round(t / 1e6)} MB`),
  );
  onProgress('Filling in…');
  const ort = (window as any).ort;
  // Work on a square around the painted area with room for context (as IOPaint does).
  const bw = b.x1 - b.x0;
  const bh = b.y1 - b.y0;
  let side = Math.max(bw, bh) + 2 * Math.max(64, Math.round(Math.max(bw, bh) * 0.35));
  side = Math.min(side, Math.max(src.width, src.height));
  const cw = Math.min(side, src.width);
  const ch = Math.min(side, src.height);
  const cx = (b.x0 + b.x1) / 2;
  const cy = (b.y0 + b.y1) / 2;
  const x = Math.round(Math.min(Math.max(cx - cw / 2, 0), src.width - cw));
  const y = Math.round(Math.min(Math.max(cy - ch / 2, 0), src.height - ch));

  const S = 512;
  const img = makeCanvas(S, S);
  const ictx = ctx2d(img);
  ictx.imageSmoothingQuality = 'high';
  ictx.fillStyle = '#ffffff';
  ictx.fillRect(0, 0, S, S);
  ictx.drawImage(src, x, y, cw, ch, 0, 0, S, S);
  // Grow the painted area a little so soft object edges are filled too.
  const m = makeCanvas(S, S);
  const mctx2 = ctx2d(m);
  mctx2.filter = 'blur(4px)';
  mctx2.drawImage(mask, x, y, cw, ch, 0, 0, S, S);
  mctx2.filter = 'none';
  const ip = ictx.getImageData(0, 0, S, S).data;
  const mp = ctx2d(m).getImageData(0, 0, S, S).data;
  const N = S * S;
  const input = new Float32Array(4 * N);
  for (let p = 0, i = 0; p < N; p++, i += 4) {
    const k = mp[i + 3] > 8 ? 1 : 0;
    input[p] = 0.5 - k;
    input[N + p] = (ip[i] / 127.5 - 1) * (1 - k);
    input[2 * N + p] = (ip[i + 1] / 127.5 - 1) * (1 - k);
    input[3 * N + p] = (ip[i + 2] / 127.5 - 1) * (1 - k);
  }
  const out = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', input, [1, 4, S, S]) });
  const o: Float32Array = out[session.outputNames[0]].data;
  const filled = makeCanvas(S, S);
  const fctx = ctx2d(filled);
  const fImg = fctx.createImageData(S, S);
  for (let p = 0; p < N; p++) {
    fImg.data[p * 4] = Math.max(0, Math.min(255, Math.round(o[p] * 127.5 + 127.5)));
    fImg.data[p * 4 + 1] = Math.max(0, Math.min(255, Math.round(o[N + p] * 127.5 + 127.5)));
    fImg.data[p * 4 + 2] = Math.max(0, Math.min(255, Math.round(o[2 * N + p] * 127.5 + 127.5)));
    fImg.data[p * 4 + 3] = 255;
  }
  fctx.putImageData(fImg, 0, 0);
  // Scale the filled square back up and keep only the painted pixels.
  const patch = makeCanvas(cw, ch);
  const pctx = ctx2d(patch);
  pctx.imageSmoothingQuality = 'high';
  pctx.drawImage(filled, 0, 0, cw, ch);
  // Keep the (slightly grown) painted area with a soft edge, so no seam shows.
  const feather = Math.max(2, Math.round(Math.min(cw, ch) / 120));
  const soft = makeCanvas(cw, ch);
  const sctx = ctx2d(soft);
  sctx.filter = `blur(${feather}px)`;
  sctx.drawImage(mask, x, y, cw, ch, 0, 0, cw, ch);
  sctx.drawImage(mask, x, y, cw, ch, 0, 0, cw, ch);
  sctx.filter = 'none';
  sctx.drawImage(mask, x, y, cw, ch, 0, 0, cw, ch);
  pctx.globalCompositeOperation = 'destination-in';
  pctx.drawImage(soft, 0, 0);
  const result = cloneCanvas(src);
  ctx2d(result).drawImage(patch, x, y);
  return result;
}

async function upscale(src: HTMLCanvasElement, scale: 2 | 4, onProgress: (msg: string) => void): Promise<HTMLCanvasElement> {
  if (src.width * scale > MAX_SIDE || src.height * scale > MAX_SIDE) {
    throw new Error(`This photo is ${src.width} × ${src.height}. ${scale}x would be over ${MAX_SIDE} px; try ${scale === 4 ? '2x, or ' : ''}a smaller photo.`);
  }
  onProgress('Loading the upscaler…');
  const tf = await getTf();
  const model = await (upscalerModels[scale] ??= tf.loadLayersModel(`/ai-models/esrgan-medium/x${scale}/model.json`));
  const out = makeCanvas(src.width * scale, src.height * scale);
  const octx = ctx2d(out);
  const TILE = 96;
  const PAD = 8;
  const cols = Math.ceil(src.width / TILE);
  const rows = Math.ceil(src.height / TILE);
  const tileCanvas = makeCanvas(TILE + 2 * PAD, TILE + 2 * PAD);
  const tctx = ctx2d(tileCanvas);
  const outTile = makeCanvas((TILE + 2 * PAD) * scale, (TILE + 2 * PAD) * scale);
  let n = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x0 = c * TILE;
      const y0 = r * TILE;
      const w = Math.min(TILE, src.width - x0);
      const h = Math.min(TILE, src.height - y0);
      const px0 = Math.max(0, x0 - PAD);
      const py0 = Math.max(0, y0 - PAD);
      const px1 = Math.min(src.width, x0 + w + PAD);
      const py1 = Math.min(src.height, y0 + h + PAD);
      const pw = px1 - px0;
      const ph = py1 - py0;
      tileCanvas.width = pw;
      tileCanvas.height = ph;
      tctx.clearRect(0, 0, pw, ph);
      tctx.drawImage(src, px0, py0, pw, ph, 0, 0, pw, ph);
      const pixels = tf.tidy(() => {
        const t = tf.browser.fromPixels(tileCanvas).toFloat().expandDims(0);
        return model.predict(t).squeeze().clipByValue(0, 255).div(255);
      });
      outTile.width = pw * scale;
      outTile.height = ph * scale;
      await tf.browser.toPixels(pixels, outTile);
      pixels.dispose();
      octx.drawImage(outTile, (x0 - px0) * scale, (y0 - py0) * scale, w * scale, h * scale, x0 * scale, y0 * scale, w * scale, h * scale);
      n++;
      onProgress(`Upscaling… ${Math.round((n / (rows * cols)) * 100)}%`);
      await tf.nextFrame();
    }
  }
  if (hasTransparency(src)) {
    // The model only sees colour; keep the cut-out edges by scaling the original's transparency.
    octx.globalCompositeOperation = 'destination-in';
    octx.imageSmoothingQuality = 'high';
    octx.drawImage(src, 0, 0, out.width, out.height);
    octx.globalCompositeOperation = 'source-over';
  }
  return out;
}
const upscalerModels: Partial<Record<2 | 4, Promise<any>>> = {};

/* ---------------------------------------------------------------------- UI */

type Tool = 'cutout' | 'erase' | 'upscale';
const BACKGROUNDS = [
  { id: 'transparent', label: 'Transparent', color: null as string | null },
  { id: 'white', label: 'White', color: '#ffffff' },
  { id: 'grey', label: 'Soft grey', color: '#eef0f3' },
  { id: 'black', label: 'Black', color: '#000000' },
];

export function AiTools() {
  const [work, setWork] = useState<HTMLCanvasElement | null>(null);
  const [history, setHistory] = useState<HTMLCanvasElement[]>([]);
  const [fileName, setFileName] = useState('photo');
  const [tool, setTool] = useState<Tool>('cutout');
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [bg, setBg] = useState<string | null>(null);
  const [customBg, setCustomBg] = useState('#f4e7d3');
  const [brush, setBrush] = useState(40);
  const [scale, setScale] = useState<2 | 4>(2);
  const [painted, setPainted] = useState(false);
  const viewRef = useRef<HTMLCanvasElement>(null);
  const maskRef = useRef<HTMLCanvasElement | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const drawing = useRef<{ x: number; y: number } | null>(null);

  const open = useCallback(async (file: File) => {
    setMessage(null);
    try {
      const bmp = await createImageBitmap(file);
      let w = bmp.width;
      let h = bmp.height;
      const k = Math.min(1, MAX_SIDE / Math.max(w, h));
      w = Math.round(w * k);
      h = Math.round(h * k);
      const c = makeCanvas(w, h);
      const cctx = ctx2d(c);
      cctx.imageSmoothingQuality = 'high';
      cctx.drawImage(bmp, 0, 0, w, h);
      bmp.close?.();
      setWork(c);
      setHistory([]);
      setBg(null);
      setFileName(file.name.replace(/\.[^.]+$/, '') || 'photo');
    } catch {
      setMessage('That file could not be opened as a picture. Try a JPG or PNG.');
    }
  }, []);

  // Draw the working image, plus the red brush mask while erasing.
  const redraw = useCallback(() => {
    const v = viewRef.current;
    if (!v || !work) return;
    v.width = work.width;
    v.height = work.height;
    const vctx = ctx2d(v);
    vctx.clearRect(0, 0, v.width, v.height);
    const color = bg === 'custom' ? customBg : BACKGROUNDS.find((b) => b.id === bg)?.color ?? null;
    if (color) {
      vctx.fillStyle = color;
      vctx.fillRect(0, 0, v.width, v.height);
    }
    vctx.drawImage(work, 0, 0);
    if (tool === 'erase' && maskRef.current) {
      vctx.globalAlpha = 0.45;
      vctx.drawImage(maskRef.current, 0, 0);
      vctx.globalAlpha = 1;
    }
  }, [work, bg, customBg, tool]);

  useEffect(() => {
    if (work && (!maskRef.current || maskRef.current.width !== work.width || maskRef.current.height !== work.height)) {
      maskRef.current = makeCanvas(work.width, work.height);
      setPainted(false);
    }
    redraw();
  }, [work, redraw]);

  const clearMask = () => {
    if (maskRef.current) ctx2d(maskRef.current).clearRect(0, 0, maskRef.current.width, maskRef.current.height);
    setPainted(false);
    redraw();
  };

  const toImage = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const v = viewRef.current!;
    const r = v.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * v.width, y: ((e.clientY - r.top) / r.height) * v.height, k: v.width / r.width };
  };
  const paint = (from: { x: number; y: number }, to: { x: number; y: number }, k: number) => {
    const m = maskRef.current;
    if (!m) return;
    const mctx = ctx2d(m);
    mctx.strokeStyle = 'rgba(255,40,80,1)';
    mctx.fillStyle = 'rgba(255,40,80,1)';
    mctx.lineCap = 'round';
    mctx.lineJoin = 'round';
    mctx.lineWidth = brush * k;
    mctx.beginPath();
    mctx.moveTo(from.x, from.y);
    mctx.lineTo(to.x, to.y);
    mctx.stroke();
    setPainted(true);
    redraw();
  };
  const onDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (tool !== 'erase' || busy) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = toImage(e);
    drawing.current = p;
    paint(p, p, p.k);
  };
  const onMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current) return;
    const p = toImage(e);
    paint(drawing.current, p, p.k);
    drawing.current = p;
  };
  const onUp = () => {
    drawing.current = null;
  };

  const run = async (job: (src: HTMLCanvasElement, progress: (m: string) => void) => Promise<HTMLCanvasElement>, after?: () => void) => {
    if (!work || busy) return;
    setMessage(null);
    setBusy('Starting…');
    const t0 = performance.now();
    try {
      const next = await job(work, (m) => setBusy(m));
      setHistory((h) => [...h.slice(-5), work]);
      setWork(next);
      after?.();
      setMessage(`Done in ${((performance.now() - t0) / 1000).toFixed(1)} s.`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Something went wrong. Try again, or try a smaller photo.');
    } finally {
      setBusy(null);
    }
  };

  const undo = () => {
    if (!history.length) return;
    setWork(history[history.length - 1]);
    setHistory(history.slice(0, -1));
    setMessage(null);
  };

  const download = (type: 'png' | 'jpg') => {
    if (!work) return;
    const color = bg === 'custom' ? customBg : BACKGROUNDS.find((b) => b.id === bg)?.color ?? null;
    const c = makeCanvas(work.width, work.height);
    const cctx = ctx2d(c);
    if (type === 'jpg' || color) {
      cctx.fillStyle = color ?? '#ffffff';
      cctx.fillRect(0, 0, c.width, c.height);
    }
    cctx.drawImage(work, 0, 0);
    c.toBlob(
      (blob) => {
        if (!blob) return;
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `${fileName}-ai.${type}`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      },
      type === 'png' ? 'image/png' : 'image/jpeg',
      0.93,
    );
  };

  if (!work) {
    return (
      <div
        className="pe-drop ai-drop"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          const f = e.dataTransfer.files?.[0];
          if (f) void open(f);
        }}
      >
        <p className="ai-drop-title">AI tools</p>
        <p>Remove a background, erase something from a photo, or make a small photo bigger and sharper.</p>
        <button type="button" onClick={() => fileRef.current?.click()}>
          Choose photo
        </button>
        <p className="pe-mode-note">Runs on this device. The first use of each tool downloads its AI model once (3 to 91 MB).</p>
        {message && <p className="pe-message">{message}</p>}
        <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => e.target.files?.[0] && open(e.target.files[0])} />
      </div>
    );
  }

  return (
    <div className="pe-root ai-root">
      <div className="pe-stage">
        <canvas
          ref={viewRef}
          className={`pe-canvas ai-canvas${tool === 'erase' ? ' is-brush' : ''}`}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
        />
        <div className="pe-size">
          {work.width} × {work.height} px
        </div>
      </div>

      <div className="ai-panel">
        <div className="pe-chips ai-tools" role="tablist" aria-label="AI tool">
          {(
            [
              ['cutout', 'Remove background'],
              ['erase', 'Erase objects'],
              ['upscale', 'Upscale'],
            ] as [Tool, string][]
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tool === id}
              className={`pe-chip${tool === id ? ' is-on' : ' secondary'}`}
              onClick={() => setTool(id)}
              disabled={!!busy}
            >
              {label}
            </button>
          ))}
        </div>

        {tool === 'cutout' && (
          <section className="ai-card">
            <p>Finds the main subject and removes everything behind it. Works best when the subject is clear.</p>
            <button type="button" onClick={() => run(removeBackground, () => setBg((b) => b ?? 'transparent'))} disabled={!!busy}>
              Remove background
            </button>
            <p className="pe-mode-note">First use downloads the model (91 MB) once. Then it takes a few seconds on a computer; phones can take up to a minute.</p>
            <h3>Background</h3>
            <div className="pe-chips">
              {BACKGROUNDS.map((b) => (
                <button key={b.id} type="button" className={`pe-chip${(bg ?? 'transparent') === b.id ? ' is-on' : ' secondary'}`} onClick={() => setBg(b.id)}>
                  {b.label}
                </button>
              ))}
              <label className={`pe-chip pe-color${bg === 'custom' ? ' is-on' : ' secondary'}`}>
                <input
                  type="color"
                  value={customBg}
                  onChange={(e) => {
                    setCustomBg(e.target.value);
                    setBg('custom');
                  }}
                />
                Colour
              </label>
            </div>
          </section>
        )}

        {tool === 'erase' && (
          <section className="ai-card">
            <p>Paint over the thing you want gone (dust, a tag, a stray object), then press Erase. One thing at a time gives the best detail.</p>
            <label className="pe-slider">
              <span>Brush size</span>
              <input type="range" min={8} max={160} value={brush} onChange={(e) => setBrush(Number(e.target.value))} />
              <span>{brush}</span>
            </label>
            <div className="pe-chips">
              <button type="button" onClick={() => run((src, p) => eraseObjects(src, maskRef.current!, p), clearMask)} disabled={!!busy || !painted}>
                Erase
              </button>
              <button type="button" className="secondary" onClick={clearMask} disabled={!!busy || !painted}>
                Clear painting
              </button>
            </div>
            <p className="pe-mode-note">First use downloads the model (27 MB) once.</p>
          </section>
        )}

        {tool === 'upscale' && (
          <section className="ai-card">
            <p>Makes the photo bigger and sharper: good for small product photos or old pictures.</p>
            <div className="pe-chips">
              {([2, 4] as const).map((s) => (
                <button key={s} type="button" className={`pe-chip${scale === s ? ' is-on' : ' secondary'}`} onClick={() => setScale(s)}>
                  {s}x → {work.width * s} × {work.height * s}
                </button>
              ))}
            </div>
            <button type="button" onClick={() => run((src, p) => upscale(src, scale, p))} disabled={!!busy}>
              Upscale {scale}x
            </button>
            <p className="pe-mode-note">The biggest result is {MAX_SIDE} px on the long side. First use downloads the model (3 MB) once.</p>
          </section>
        )}

        {busy && (
          <p className="ai-busy" role="status">
            <span className="ai-spinner" aria-hidden="true" /> {busy}
          </p>
        )}
        {message && !busy && <p className="pe-message">{message}</p>}

        <section className="ai-card">
          <div className="pe-chips">
            <button type="button" onClick={() => download('png')} disabled={!!busy}>
              Download PNG
            </button>
            <button type="button" className="secondary" onClick={() => download('jpg')} disabled={!!busy}>
              Download JPG
            </button>
          </div>
          <div className="pe-chips">
            <button type="button" className="secondary" onClick={undo} disabled={!!busy || !history.length}>
              Undo
            </button>
            <button type="button" className="secondary" onClick={() => fileRef.current?.click()} disabled={!!busy}>
              Open another photo
            </button>
          </div>
          <p className="pe-mode-note">PNG keeps a transparent background. JPG uses the background you picked, or white.</p>
        </section>
        <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => e.target.files?.[0] && open(e.target.files[0])} />
      </div>
    </div>
  );
}
