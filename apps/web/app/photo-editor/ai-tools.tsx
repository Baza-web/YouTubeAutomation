'use client';

/**
 * AI tools for the photo editor.
 *
 * Everything runs in the visitor's browser. The models and the engine that
 * runs them are files on this site (public/ai and public/ai-models), so no
 * photo — and no request about a photo — goes to anyone else.
 *
 *  - Remove background / blur background / black-and-white background:
 *                        IS-Net "general use" (Apache-2.0)
 *  - Erase objects:      MI-GAN (MIT)
 *  - Fix lighting:       Illumination-Adaptive-Transformer, IAT (Apache-2.0), two sets of weights
 *  - Colorize:           Zhang et al. "Real-Time User-Guided Image Colorization" (BSD-2-Clause)
 *  - Upscale 2x / 4x:    Real-ESRGAN realesr-general-x4v3 (BSD-3-Clause)
 *  - Auto colour:        plain maths, no model
 *
 * All models run in ONNX Runtime Web (MIT). Sources, checksums and licences:
 * public/ai-models/README.txt.
 */

import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';

/* ------------------------------------------------------------------ loading */

import { METALS, enhanceImageData, neutralGains, type Metal } from './jewellery';

type Ort = any; // onnxruntime-web, loaded as a plain script (window.ort)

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

type ModelInfo = { key: string; urls: string[]; bytes: number };

const sessions = new Map<string, Promise<any>>();
function getSession(m: ModelInfo, onProgress: (msg: string) => void): Promise<any> {
  let p = sessions.get(m.key);
  if (!p) {
    p = (async () => {
      const ort = await getOrt();
      const model = await fetchModel(m.urls, m.bytes, (d, t) =>
        onProgress(`Downloading the AI model (first time only): ${Math.max(1, Math.round(d / 1e6))} of ${Math.max(1, Math.round(t / 1e6))} MB`),
      );
      onProgress('Starting the AI model…');
      const providers = (navigator as any).gpu ? ['webgpu', 'wasm'] : ['wasm'];
      try {
        return await ort.InferenceSession.create(model, { executionProviders: providers, graphOptimizationLevel: 'all' });
      } catch {
        return await ort.InferenceSession.create(model, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
      }
    })();
    p.catch(() => sessions.delete(m.key));
    sessions.set(m.key, p);
  }
  return p;
}

const ISNET: ModelInfo = {
  key: 'isnet',
  urls: ['/ai-models/isnet/isnet-general-use-fp16w.onnx.part0', '/ai-models/isnet/isnet-general-use-fp16w.onnx.part1'],
  bytes: 90653491,
};
const MIGAN: ModelInfo = { key: 'migan', urls: ['/ai-models/migan/migan-512.onnx'], bytes: 26639447 };
const IAT_EXPOSURE: ModelInfo = { key: 'iat-exposure', urls: ['/ai-models/iat/iat-exposure.onnx'], bytes: 530010 };
const IAT_DARK: ModelInfo = { key: 'iat-lol', urls: ['/ai-models/iat/iat-lol.onnx'], bytes: 530010 };
const COLORIZE: ModelInfo = { key: 'colorize', urls: ['/ai-models/colorize/colorize-siggraph17.onnx.part0', '/ai-models/colorize/colorize-siggraph17.onnx.part1'], bytes: 68163453 };
const REALESRGAN: ModelInfo = { key: 'realesrgan', urls: ['/ai-models/realesrgan/realesr-general-x4v3.onnx'], bytes: 2451221 };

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

function resized(src: HTMLCanvasElement, w: number, h: number): HTMLCanvasElement {
  const c = makeCanvas(w, h);
  const cx = ctx2d(c);
  cx.imageSmoothingQuality = 'high';
  cx.drawImage(src, 0, 0, c.width, c.height);
  return c;
}

function hasTransparency(c: HTMLCanvasElement): boolean {
  const d = ctx2d(c).getImageData(0, 0, c.width, c.height).data;
  for (let i = 3; i < d.length; i += 16) if (d[i] < 250) return true;
  return false;
}

/** RGB pixels of a canvas as a [1,3,h,w] float tensor in 0..1. */
function toPlanes(c: HTMLCanvasElement): Float32Array {
  const d = ctx2d(c).getImageData(0, 0, c.width, c.height).data;
  const n = c.width * c.height;
  const t = new Float32Array(3 * n);
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    t[p] = d[i] / 255;
    t[n + p] = d[i + 1] / 255;
    t[2 * n + p] = d[i + 2] / 255;
  }
  return t;
}

/** Bilinear lookup tables for stretching a small map (sw×sh) over a big picture (dw×dh). */
function stretchTable(src: number, dst: number) {
  const i0 = new Int32Array(dst);
  const i1 = new Int32Array(dst);
  const f = new Float32Array(dst);
  const k = src / dst;
  for (let x = 0; x < dst; x++) {
    const s = Math.min(src - 1, Math.max(0, (x + 0.5) * k - 0.5));
    i0[x] = Math.floor(s);
    i1[x] = Math.min(src - 1, i0[x] + 1);
    f[x] = s - i0[x];
  }
  return { i0, i1, f };
}

const canFilter = (() => {
  if (typeof document === 'undefined') return false;
  try {
    const c = document.createElement('canvas').getContext('2d') as any;
    return !!c && typeof c.filter === 'string';
  } catch {
    return false;
  }
})();

const MAX_SIDE = 4096;
const MAX_AREA = 16_000_000; // stays inside every browser's canvas limit (Safari: about 16.7 million pixels)

const progressDl = (onProgress: (m: string) => void) => (m: string) => onProgress(m);

/* ---------------------------------------------------------------- the tools */

/** The subject mask from IS-Net at 1024×1024 (alpha = subject), kept per picture so effects can reuse it. */
const maskCache = new WeakMap<HTMLCanvasElement, HTMLCanvasElement>();
async function subjectMask(src: HTMLCanvasElement, onProgress: (msg: string) => void): Promise<HTMLCanvasElement> {
  const cached = maskCache.get(src);
  if (cached) return cached;
  const session = await getSession(ISNET, progressDl(onProgress));
  onProgress('Finding the subject…');
  const ort = (window as any).ort;
  const S = 1024;
  const small = resized(src, S, S);
  const px = ctx2d(small).getImageData(0, 0, S, S).data;
  let max = 1;
  for (let i = 0; i < px.length; i += 4) max = Math.max(max, px[i], px[i + 1], px[i + 2]);
  const input = new Float32Array(3 * S * S);
  for (let i = 0, p = 0; p < S * S; i += 4, p++) {
    input[p] = px[i] / max - 0.5;
    input[S * S + p] = px[i + 1] / max - 0.5;
    input[2 * S * S + p] = px[i + 2] / max - 0.5;
  }
  const out = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, S, S]) });
  const pred: Float32Array = out[session.outputNames[0]].data;
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < S * S; i++) {
    if (pred[i] < lo) lo = pred[i];
    if (pred[i] > hi) hi = pred[i];
  }
  const range = hi - lo || 1;
  const mask = makeCanvas(S, S);
  const mctx = ctx2d(mask);
  const mImg = mctx.createImageData(S, S);
  for (let p = 0; p < S * S; p++) mImg.data[p * 4 + 3] = Math.round(((pred[p] - lo) / range) * 255);
  mctx.putImageData(mImg, 0, 0);
  maskCache.set(src, mask);
  return mask;
}

/** The subject alone (everything else transparent), at full size. */
function subjectOnly(src: HTMLCanvasElement, mask: HTMLCanvasElement): HTMLCanvasElement {
  const result = cloneCanvas(src);
  const rctx = ctx2d(result);
  rctx.globalCompositeOperation = 'destination-in';
  rctx.imageSmoothingQuality = 'high';
  rctx.drawImage(mask, 0, 0, result.width, result.height);
  rctx.globalCompositeOperation = 'source-over';
  return result;
}

async function removeBackground(src: HTMLCanvasElement, onProgress: (msg: string) => void): Promise<HTMLCanvasElement> {
  const mask = await subjectMask(src, onProgress);
  onProgress('Cutting out…');
  return subjectOnly(src, mask);
}

/** Blurs a canvas by `radius` px. Uses the browser's blur where it has one, otherwise a shrink-and-stretch blur. */
function blurred(src: HTMLCanvasElement, radius: number): HTMLCanvasElement {
  const out = makeCanvas(src.width, src.height);
  const octx = ctx2d(out);
  if (canFilter) {
    octx.filter = `blur(${radius}px)`;
    octx.drawImage(src, 0, 0);
    octx.filter = 'none';
    return out;
  }
  const k = Math.max(1, radius / 2);
  let cur = src;
  // Shrink in halves for a smooth result, then stretch back.
  let w = src.width;
  let h = src.height;
  while (w / 2 >= src.width / k && h / 2 >= 1) {
    w = Math.max(1, Math.round(w / 2));
    h = Math.max(1, Math.round(h / 2));
    cur = resized(cur, w, h);
  }
  octx.imageSmoothingQuality = 'high';
  octx.drawImage(cur, 0, 0, out.width, out.height);
  return out;
}

/** Keeps the subject sharp and changes only the background: blur it, or turn it black and white. */
async function backgroundEffect(
  src: HTMLCanvasElement,
  effect: 'blur' | 'mono',
  strength: number,
  onProgress: (msg: string) => void,
): Promise<HTMLCanvasElement> {
  const mask = await subjectMask(src, onProgress);
  onProgress(effect === 'blur' ? 'Blurring the background…' : 'Taking the colour out of the background…');
  const subject = subjectOnly(src, mask);
  const out = makeCanvas(src.width, src.height);
  const octx = ctx2d(out);
  if (effect === 'blur') {
    // Blur only the background, so the subject's colours do not smear into it (a halo).
    const bgOnly = cloneCanvas(src);
    const bctx = ctx2d(bgOnly);
    bctx.globalCompositeOperation = 'destination-out';
    bctx.imageSmoothingQuality = 'high';
    bctx.drawImage(mask, 0, 0, bgOnly.width, bgOnly.height);
    bctx.globalCompositeOperation = 'source-over';
    const radius = Math.max(2, Math.round((Math.max(src.width, src.height) * strength) / 3000));
    const b = blurred(bgOnly, radius);
    const bd = ctx2d(b).getImageData(0, 0, b.width, b.height);
    // Read-back colours are already averaged over the background only; make them solid.
    const sd = ctx2d(src).getImageData(0, 0, src.width, src.height).data;
    for (let i = 0; i < bd.data.length; i += 4) {
      if (bd.data[i + 3] === 0) {
        bd.data[i] = sd[i];
        bd.data[i + 1] = sd[i + 1];
        bd.data[i + 2] = sd[i + 2];
      }
      bd.data[i + 3] = sd[i + 3];
    }
    octx.putImageData(bd, 0, 0);
  } else {
    const d = ctx2d(src).getImageData(0, 0, src.width, src.height);
    const keep = 1 - strength / 100;
    for (let i = 0; i < d.data.length; i += 4) {
      const y = 0.2126 * d.data[i] + 0.7152 * d.data[i + 1] + 0.0722 * d.data[i + 2];
      d.data[i] = y + (d.data[i] - y) * keep;
      d.data[i + 1] = y + (d.data[i + 1] - y) * keep;
      d.data[i + 2] = y + (d.data[i + 2] - y) * keep;
    }
    octx.putImageData(d, 0, 0);
  }
  octx.drawImage(subject, 0, 0);
  return out;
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
  const session = await getSession(MIGAN, progressDl(onProgress));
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

/**
 * Fix lighting with IAT. The model runs on a copy about 768 px wide (close to
 * the size it learned on); the change in brightness it makes is then carried
 * over to the full-size photo as a per-pixel gain, so no detail is lost and the
 * photo keeps its own colours.
 */
async function fixLighting(
  src: HTMLCanvasElement,
  kind: 'exposure' | 'dark',
  strength: number,
  onProgress: (msg: string) => void,
): Promise<HTMLCanvasElement> {
  const session = await getSession(kind === 'dark' ? IAT_DARK : IAT_EXPOSURE, progressDl(onProgress));
  onProgress('Fixing the light…');
  const ort = (window as any).ort;
  const WORK = 768;
  const k = Math.min(1, WORK / Math.max(src.width, src.height));
  const lw = Math.max(16, Math.round(src.width * k));
  const lh = Math.max(16, Math.round(src.height * k));
  const small = resized(src, lw, lh);
  const x = toPlanes(small);
  const out = await session.run({ img: new ort.Tensor('float32', x, [1, 3, lh, lw]) });
  const mul: Float32Array = out.mul.data;
  const add: Float32Array = out.add.data;
  const gamma: number = out.gamma.data[0];
  const ccm: Float32Array = out.color.data; // row-major 3×3; out_c = Σ_k in_k · ccm[c][k]
  const n = lw * lh;
  // Only the change in brightness is kept: the model's own colour shift tends to look garish,
  // so the photo keeps its colours (Auto colour is there for colour casts).
  const EPS = 0.02;
  const gain = new Float32Array(n);
  for (let p = 0; p < n; p++) {
    const r = x[p] * mul[p] + add[p];
    const g = x[n + p] * mul[n + p] + add[n + p];
    const b = x[2 * n + p] * mul[2 * n + p] + add[2 * n + p];
    const fixed = (v: number) => Math.pow(Math.min(1, Math.max(1e-8, v)), gamma);
    const ro = fixed(ccm[0] * r + ccm[1] * g + ccm[2] * b);
    const go = fixed(ccm[3] * r + ccm[4] * g + ccm[5] * b);
    const bo = fixed(ccm[6] * r + ccm[7] * g + ccm[8] * b);
    const yIn = 0.2126 * x[p] + 0.7152 * x[n + p] + 0.0722 * x[2 * n + p];
    const yOut = 0.2126 * ro + 0.7152 * go + 0.0722 * bo;
    gain[p] = (yOut + EPS) / (yIn + EPS);
  }
  onProgress('Applying to the full photo…');
  const W = src.width;
  const H = src.height;
  const id = ctx2d(src).getImageData(0, 0, W, H);
  const d = id.data;
  const tx = stretchTable(lw, W);
  const ty = stretchTable(lh, H);
  const s = strength / 100;
  for (let yy = 0; yy < H; yy++) {
    const y0 = ty.i0[yy] * lw;
    const y1 = ty.i1[yy] * lw;
    const fy = ty.f[yy];
    for (let xx = 0; xx < W; xx++) {
      const x0 = tx.i0[xx];
      const x1 = tx.i1[xx];
      const fx = tx.f[xx];
      const a = gain[y0 + x0] + (gain[y0 + x1] - gain[y0 + x0]) * fx;
      const bb = gain[y1 + x0] + (gain[y1 + x1] - gain[y1 + x0]) * fx;
      const gv = 1 + (a + (bb - a) * fy - 1) * s;
      const i = (yy * W + xx) * 4;
      for (let c = 0; c < 3; c++) {
        const v0 = d[i + c] / 255;
        d[i + c] = Math.max(0, Math.min(255, Math.round(((v0 + EPS) * gv - EPS) * 255)));
      }
    }
  }
  const result = makeCanvas(W, H);
  ctx2d(result).putImageData(id, 0, 0);
  return result;
}

/** Auto colour: stretches each colour channel to its full range, which removes colour casts and grey haze. */
function autoColour(src: HTMLCanvasElement, strength: number): HTMLCanvasElement {
  const id = ctx2d(src).getImageData(0, 0, src.width, src.height);
  const d = id.data;
  const hist = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
  let count = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 128) continue;
    hist[0][d[i]]++;
    hist[1][d[i + 1]]++;
    hist[2][d[i + 2]]++;
    count++;
  }
  if (!count) return cloneCanvas(src);
  const clip = count * 0.005;
  const lut = [0, 1, 2].map((c) => {
    let lo = 0;
    let acc = 0;
    while (lo < 255 && acc + hist[c][lo] <= clip) acc += hist[c][lo++];
    let hi = 255;
    acc = 0;
    while (hi > 0 && acc + hist[c][hi] <= clip) acc += hist[c][hi--];
    if (hi - lo < 24) return null; // nearly flat: leave this channel alone
    const t = new Uint8ClampedArray(256);
    for (let v = 0; v < 256; v++) t[v] = ((v - lo) / (hi - lo)) * 255;
    return t;
  });
  const s = strength / 100;
  for (let i = 0; i < d.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      const t = lut[c];
      if (t) d[i + c] = d[i + c] + (t[d[i + c]] - d[i + c]) * s;
    }
  }
  const out = makeCanvas(src.width, src.height);
  ctx2d(out).putImageData(id, 0, 0);
  return out;
}

/* Colour space helpers for colorize (sRGB, D65 white). */
const SRGB_TO_LINEAR = (() => {
  const t = new Float32Array(256);
  for (let v = 0; v < 256; v++) {
    const c = v / 255;
    t[v] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }
  return t;
})();
const labF = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
const labFInv = (t: number) => (t * t * t > 0.008856 ? t * t * t : (t - 16 / 116) / 7.787);
const linToSrgb = (c: number) => {
  const v = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(Math.max(0, c), 1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(v * 255)));
};
/** Lightness L* (0..100) of every pixel. */
function lightness(d: Uint8ClampedArray, n: number): Float32Array {
  const L = new Float32Array(n);
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    const Y = 0.2126729 * SRGB_TO_LINEAR[d[i]] + 0.7151522 * SRGB_TO_LINEAR[d[i + 1]] + 0.072175 * SRGB_TO_LINEAR[d[i + 2]];
    L[p] = 116 * labF(Y) - 16;
  }
  return L;
}

/** Colorize: the model guesses colour (a*, b*) from lightness at 256×256; the photo keeps its own full-size lightness. */
async function colorize(src: HTMLCanvasElement, strength: number, onProgress: (msg: string) => void): Promise<HTMLCanvasElement> {
  const session = await getSession(COLORIZE, progressDl(onProgress));
  onProgress('Adding colour…');
  const ort = (window as any).ort;
  const S = 256;
  const small = resized(src, S, S);
  const Ls = lightness(ctx2d(small).getImageData(0, 0, S, S).data, S * S);
  const out = await session.run({ L: new ort.Tensor('float32', Ls, [1, 1, S, S]) });
  const ab: Float32Array = out.ab.data;
  onProgress('Applying to the full photo…');
  const W = src.width;
  const H = src.height;
  const id = ctx2d(src).getImageData(0, 0, W, H);
  const d = id.data;
  const L = lightness(d, W * H);
  const tx = stretchTable(S, W);
  const ty = stretchTable(S, H);
  const n = S * S;
  const sat = strength / 100;
  for (let yy = 0; yy < H; yy++) {
    const y0 = ty.i0[yy] * S;
    const y1 = ty.i1[yy] * S;
    const fy = ty.f[yy];
    for (let xx = 0; xx < W; xx++) {
      const x0 = tx.i0[xx];
      const x1 = tx.i1[xx];
      const fx = tx.f[xx];
      const lerp = (base: number) => {
        const a = ab[base + y0 + x0] + (ab[base + y0 + x1] - ab[base + y0 + x0]) * fx;
        const b = ab[base + y1 + x0] + (ab[base + y1 + x1] - ab[base + y1 + x0]) * fx;
        return a + (b - a) * fy;
      };
      const a = lerp(0) * sat;
      const b = lerp(n) * sat;
      const p = yy * W + xx;
      const fyv = (L[p] + 16) / 116;
      const X = 0.95047 * labFInv(fyv + a / 500);
      const Y = labFInv(fyv);
      const Z = 1.08883 * labFInv(fyv - b / 200);
      const i = p * 4;
      d[i] = linToSrgb(3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z);
      d[i + 1] = linToSrgb(-0.969266 * X + 1.8760108 * Y + 0.041556 * Z);
      d[i + 2] = linToSrgb(0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z);
    }
  }
  const result = makeCanvas(W, H);
  ctx2d(result).putImageData(id, 0, 0);
  return result;
}

/**
 * Upscale with Real-ESRGAN (general x4 v3). It works in tiles so big photos fit
 * in memory. 2x is made by running 4x and shrinking each tile with smoothing.
 */
async function upscale(src: HTMLCanvasElement, scale: 2 | 4, onProgress: (msg: string) => void): Promise<HTMLCanvasElement> {
  const ow = src.width * scale;
  const oh = src.height * scale;
  if (ow > MAX_SIDE || oh > MAX_SIDE || ow * oh > MAX_AREA) {
    throw new Error(`This photo is ${src.width} × ${src.height}. ${scale}x would be too big for the browser (over ${MAX_SIDE} px); try ${scale === 4 ? '2x, or ' : ''}a smaller photo.`);
  }
  const session = await getSession(REALESRGAN, progressDl(onProgress));
  const ort = (window as any).ort;
  const out = makeCanvas(ow, oh);
  const octx = ctx2d(out);
  octx.imageSmoothingQuality = 'high';
  const PAD = 12;
  const TILE = 200; // input pixels per tile, padding included
  const tw = Math.min(TILE, src.width);
  const th = Math.min(TILE, src.height);
  const coreW = tw === src.width ? src.width : tw - 2 * PAD;
  const coreH = th === src.height ? src.height : th - 2 * PAD;
  const cols = Math.ceil(src.width / coreW);
  const rows = Math.ceil(src.height / coreH);
  const sctx = ctx2d(src);
  const tileOut = makeCanvas(tw * 4, th * 4);
  const toctx = ctx2d(tileOut);
  const tileScaled = makeCanvas(tw * scale, th * scale);
  const tsctx = ctx2d(tileScaled);
  tsctx.imageSmoothingQuality = 'high';
  const tileImg = toctx.createImageData(tw * 4, th * 4);
  const n = tw * th;
  const N = n * 16;
  let done = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const cx = c * coreW;
      const cy = r * coreH;
      const cw = Math.min(coreW, src.width - cx);
      const chh = Math.min(coreH, src.height - cy);
      // Fixed-size tile around the core, kept inside the photo.
      const tx = Math.max(0, Math.min(src.width - tw, cx - PAD));
      const ty = Math.max(0, Math.min(src.height - th, cy - PAD));
      const d = sctx.getImageData(tx, ty, tw, th).data;
      const input = new Float32Array(3 * n);
      for (let p = 0, i = 0; p < n; p++, i += 4) {
        input[p] = d[i] / 255;
        input[n + p] = d[i + 1] / 255;
        input[2 * n + p] = d[i + 2] / 255;
      }
      const res = await session.run({ input: new ort.Tensor('float32', input, [1, 3, th, tw]) });
      const o: Float32Array = res.output.data;
      for (let p = 0; p < N; p++) {
        tileImg.data[p * 4] = o[p] * 255;
        tileImg.data[p * 4 + 1] = o[N + p] * 255;
        tileImg.data[p * 4 + 2] = o[2 * N + p] * 255;
        tileImg.data[p * 4 + 3] = 255;
      }
      toctx.putImageData(tileImg, 0, 0);
      let tileCanvas = tileOut;
      if (scale !== 4) {
        tsctx.clearRect(0, 0, tileScaled.width, tileScaled.height);
        tsctx.drawImage(tileOut, 0, 0, tileScaled.width, tileScaled.height);
        tileCanvas = tileScaled;
      }
      octx.drawImage(tileCanvas, (cx - tx) * scale, (cy - ty) * scale, cw * scale, chh * scale, cx * scale, cy * scale, cw * scale, chh * scale);
      done++;
      onProgress(`Upscaling… ${Math.round((done / (rows * cols)) * 100)}%`);
      await new Promise((rs) => setTimeout(rs, 0));
    }
  }
  if (hasTransparency(src)) {
    // The model only sees colour; keep the cut-out edges by scaling the original's transparency.
    octx.globalCompositeOperation = 'destination-in';
    octx.drawImage(src, 0, 0, out.width, out.height);
    octx.globalCompositeOperation = 'source-over';
  }
  return out;
}


/* ------------------------------------------------------------ jewellery shot */

type ShotOpts = { metal: Metal; sparkle: number; bg: string; shadow: 'none' | 'soft' | 'reflection'; frame: 'square' | 'portrait'; fill: number };

/**
 * One press for a shop-ready jewellery picture: finds the piece, corrects the metal colour and adds sparkle
 * (white balance taken from the backdrop only), then centres it on a plain colour with a soft shadow or a reflection.
 */
async function jewelleryShot(src: HTMLCanvasElement, o: ShotOpts, onProgress: (msg: string) => void): Promise<HTMLCanvasElement> {
  const mask = await subjectMask(src, onProgress);
  onProgress('Polishing the piece…');
  await new Promise((rs) => setTimeout(rs, 20));
  const W0 = src.width;
  const H0 = src.height;
  const mFull = makeCanvas(W0, H0);
  const mctx = ctx2d(mFull);
  mctx.imageSmoothingQuality = 'high';
  mctx.drawImage(mask, 0, 0, W0, H0);
  const alpha = mctx.getImageData(0, 0, W0, H0).data;
  const n = W0 * H0;
  const isSubject = (p: number) => alpha[p * 4 + 3] >= 128;

  // Where the piece is.
  let x0 = W0, y0 = H0, x1 = -1, y1 = -1;
  for (let y = 0; y < H0; y++) {
    for (let x = 0; x < W0; x++) {
      if (alpha[(y * W0 + x) * 4 + 3] >= 40) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) throw new Error('Could not find the jewellery in this photo. Try a photo with the piece on a plain background.');

  // Metal colour and sparkle on the whole photo, then cut out.
  const polished = cloneCanvas(src);
  const pctx = ctx2d(polished);
  const img = pctx.getImageData(0, 0, W0, H0);
  const gains = neutralGains(img.data, n, (p) => alpha[p * 4 + 3] < 40) ?? neutralGains(img.data, n);
  enhanceImageData(img, { metal: o.metal, sparkle: o.sparkle, whiteBg: 0 }, gains, isSubject);
  pctx.putImageData(img, 0, 0);
  const cut = subjectOnly(polished, mask);

  // Frame: the piece fills `fill` of the frame, centred.
  const bw = x1 - x0 + 1;
  const bh = y1 - y0 + 1;
  const ratio = o.frame === 'square' ? 1 : 4 / 5;
  const room = o.shadow === 'reflection' ? 1.3 : 1.08; // space under the piece for a reflection or shadow
  let H = Math.max(bh * room, bw / ratio) / o.fill;
  let W = H * ratio;
  const k = Math.min(1, MAX_SIDE / Math.max(W, H), Math.sqrt(MAX_AREA / (W * H)));
  W = Math.round(W * k);
  H = Math.round(H * k);
  const dw = bw * k;
  const dh = bh * k;
  const dx = (W - dw) / 2;
  const dy = (H - dh * room) / 2;
  const bottom = dy + dh;

  const out = makeCanvas(W, H);
  const octx = ctx2d(out);
  octx.imageSmoothingQuality = 'high';
  octx.fillStyle = o.bg;
  octx.fillRect(0, 0, W, H);
  const dark = (() => {
    const v = parseInt(o.bg.slice(1), 16);
    return lumOfHex(v) < 90;
  })();

  if (o.shadow === 'soft') {
    // A blurred copy of the outline, a little lower, plus a soft contact shadow under the piece.
    const sil = makeCanvas(W, H);
    const sctx = ctx2d(sil);
    sctx.drawImage(cut, x0, y0, bw, bh, dx, dy + dh * 0.025, dw, dh);
    sctx.globalCompositeOperation = 'source-in';
    sctx.fillStyle = dark ? '#000' : '#3a3026';
    sctx.fillRect(0, 0, W, H);
    octx.globalAlpha = dark ? 0.5 : 0.22;
    octx.drawImage(blurred(sil, Math.max(3, Math.max(dw, dh) / 45)), 0, 0);
    const g = octx.createRadialGradient(W / 2, bottom, 0, W / 2, bottom, dw * 0.45);
    g.addColorStop(0, 'rgba(0,0,0,0.28)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    octx.globalAlpha = 1;
    octx.save();
    octx.translate(W / 2, bottom);
    octx.scale(1, Math.max(0.04, Math.min(0.12, (dh * 0.06) / Math.max(1, dw * 0.45))));
    octx.translate(-W / 2, -bottom);
    octx.fillStyle = g;
    octx.fillRect(0, bottom - dw * 0.45, W, dw * 0.9);
    octx.restore();
  } else if (o.shadow === 'reflection') {
    const rh = Math.round(dh * 0.4);
    const refl = makeCanvas(W, rh);
    const rctx = ctx2d(refl);
    rctx.imageSmoothingQuality = 'high';
    rctx.save();
    rctx.translate(0, dh);
    rctx.scale(1, -1);
    rctx.drawImage(cut, x0, y0, bw, bh, dx, 0, dw, dh);
    rctx.restore();
    rctx.globalCompositeOperation = 'destination-in';
    const g = rctx.createLinearGradient(0, 0, 0, rh);
    g.addColorStop(0, 'rgba(0,0,0,0.32)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    rctx.fillStyle = g;
    rctx.fillRect(0, 0, W, rh);
    octx.drawImage(refl, 0, bottom + Math.max(1, dh * 0.01));
  }
  octx.drawImage(cut, x0, y0, bw, bh, dx, dy, dw, dh);
  return out;
}

function lumOfHex(v: number): number {
  return 0.2126 * ((v >> 16) & 255) + 0.7152 * ((v >> 8) & 255) + 0.0722 * (v & 255);
}

/* ---------------------------------------------------------------------- UI */

type Tool = 'jewel' | 'cutout' | 'bgfx' | 'erase' | 'light' | 'colorize' | 'upscale';
const TOOLS: [Tool, string][] = [
  ['jewel', 'Jewellery shot'],
  ['cutout', 'Remove background'],
  ['erase', 'Erase dust & marks'],
  ['light', 'Fix lighting'],
  ['upscale', 'Upscale'],
  ['bgfx', 'Blur background'],
  ['colorize', 'Colorize'],
];
const SHOT_BACKGROUNDS = [
  { label: 'White', color: '#ffffff' },
  { label: 'Soft grey', color: '#f1f1f2' },
  { label: 'Cream', color: '#f6efe4' },
  { label: 'Blush', color: '#f7e8e6' },
  { label: 'Black', color: '#0c0c0e' },
];
const BACKGROUNDS = [
  { id: 'transparent', label: 'Transparent', color: null as string | null },
  { id: 'white', label: 'White', color: '#ffffff' },
  { id: 'grey', label: 'Soft grey', color: '#eef0f3' },
  { id: 'black', label: 'Black', color: '#000000' },
];

function Strength({ label, value, min = 0, max = 100, onChange }: { label: string; value: number; min?: number; max?: number; onChange: (v: number) => void }) {
  return (
    <label className="pe-slider">
      <span>{label}</span>
      <input type="range" min={min} max={max} value={value} onChange={(e) => onChange(Number(e.target.value))} />
      <span>{value}%</span>
    </label>
  );
}

export function AiTools() {
  const [work, setWork] = useState<HTMLCanvasElement | null>(null);
  const [history, setHistory] = useState<HTMLCanvasElement[]>([]);
  const [fileName, setFileName] = useState('photo');
  const [tool, setTool] = useState<Tool>('jewel');
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [bg, setBg] = useState<string | null>(null);
  const [customBg, setCustomBg] = useState('#f4e7d3');
  const [brush, setBrush] = useState(40);
  const [scale, setScale] = useState<2 | 4>(2);
  const [painted, setPainted] = useState(false);
  const [fxKind, setFxKind] = useState<'blur' | 'mono'>('blur');
  const [blurStrength, setBlurStrength] = useState(50);
  const [monoStrength, setMonoStrength] = useState(100);
  const [lightKind, setLightKind] = useState<'exposure' | 'dark'>('exposure');
  const [lightStrength, setLightStrength] = useState(80);
  const [colourStrength, setColourStrength] = useState(100);
  const [shotMetal, setShotMetal] = useState<Metal>('auto');
  const [shotSparkle, setShotSparkle] = useState(45);
  const [shotBg, setShotBg] = useState('#ffffff');
  const [shotShadow, setShotShadow] = useState<ShotOpts['shadow']>('soft');
  const [shotFrame, setShotFrame] = useState<ShotOpts['frame']>('square');
  const [shotFill, setShotFill] = useState(78);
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
      // Let the busy message paint before heavy work starts.
      await new Promise((rs) => setTimeout(rs, 30));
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
        <p>Made for jewellery: a one-press shop-ready shot on white, background removal, dust erasing, light fixing and sharper upscaling. Also blur backgrounds and colour old black-and-white photos.</p>
        <button type="button" onClick={() => fileRef.current?.click()}>
          Choose photo
        </button>
        <p className="pe-mode-note">Runs on this device. The first use of each tool downloads its AI model once (under 1 MB to 91 MB).</p>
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
          {TOOLS.map(([id, label]) => (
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

        {tool === 'jewel' && (
          <section className="ai-card">
            <p>One press for a shop-ready picture: finds the piece, gives the metal its true colour, adds sparkle, and centres it on a clean background with a soft shadow or a reflection.</p>
            <h3>Metal</h3>
            <div className="pe-chips">
              {METALS.map((m) => (
                <button key={m.id} type="button" className={`pe-chip${shotMetal === m.id ? ' is-on' : ' secondary'}`} onClick={() => setShotMetal(m.id)}>
                  {m.label}
                </button>
              ))}
            </div>
            <Strength label="Sparkle" value={shotSparkle} onChange={setShotSparkle} />
            <h3>Background</h3>
            <div className="pe-chips">
              {SHOT_BACKGROUNDS.map((b) => (
                <button key={b.color} type="button" className={`pe-chip${shotBg === b.color ? ' is-on' : ' secondary'}`} onClick={() => setShotBg(b.color)}>
                  <span className="pe-swatch" style={{ background: b.color }} /> {b.label}
                </button>
              ))}
              <label className={`pe-chip pe-color${SHOT_BACKGROUNDS.some((b) => b.color === shotBg) ? ' secondary' : ' is-on'}`}>
                <input type="color" value={shotBg} onChange={(e) => setShotBg(e.target.value)} />
                Colour
              </label>
            </div>
            <h3>Under the piece</h3>
            <div className="pe-chips">
              {(
                [
                  ['soft', 'Soft shadow'],
                  ['reflection', 'Reflection'],
                  ['none', 'Nothing'],
                ] as const
              ).map(([id, label]) => (
                <button key={id} type="button" className={`pe-chip${shotShadow === id ? ' is-on' : ' secondary'}`} onClick={() => setShotShadow(id)}>
                  {label}
                </button>
              ))}
            </div>
            <h3>Frame</h3>
            <div className="pe-chips">
              <button type="button" className={`pe-chip${shotFrame === 'square' ? ' is-on' : ' secondary'}`} onClick={() => setShotFrame('square')}>
                Square 1:1 (shops)
              </button>
              <button type="button" className={`pe-chip${shotFrame === 'portrait' ? ' is-on' : ' secondary'}`} onClick={() => setShotFrame('portrait')}>
                Portrait 4:5 (Instagram)
              </button>
            </div>
            <Strength label="Piece size in frame" value={shotFill} min={50} max={92} onChange={setShotFill} />
            <button
              type="button"
              onClick={() =>
                run(
                  (src, p) => jewelleryShot(src, { metal: shotMetal, sparkle: shotSparkle, bg: shotBg, shadow: shotShadow, frame: shotFrame, fill: shotFill / 100 }, p),
                  () => setBg(null),
                )
              }
              disabled={!!busy}
            >
              Make jewellery shot
            </button>
            <p className="pe-mode-note">Best with the piece on a plain backdrop. Very thin chains may need a closer photo. For a small photo, use Upscale first. First use downloads the cut-out model (91 MB) once.</p>
          </section>
        )}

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

        {tool === 'bgfx' && (
          <section className="ai-card">
            <p>Keeps the subject sharp and changes only what is behind it: a soft portrait blur, or a black-and-white background so the subject stands out in colour.</p>
            <div className="pe-chips">
              <button type="button" className={`pe-chip${fxKind === 'blur' ? ' is-on' : ' secondary'}`} onClick={() => setFxKind('blur')}>
                Blur
              </button>
              <button type="button" className={`pe-chip${fxKind === 'mono' ? ' is-on' : ' secondary'}`} onClick={() => setFxKind('mono')}>
                Black &amp; white
              </button>
            </div>
            {fxKind === 'blur' ? (
              <Strength label="Blur amount" value={blurStrength} min={10} onChange={setBlurStrength} />
            ) : (
              <Strength label="Colour removed" value={monoStrength} min={10} onChange={setMonoStrength} />
            )}
            <button type="button" onClick={() => run((src, p) => backgroundEffect(src, fxKind, fxKind === 'blur' ? blurStrength : monoStrength, p))} disabled={!!busy}>
              {fxKind === 'blur' ? 'Blur background' : 'Make background black & white'}
            </button>
            <p className="pe-mode-note">Uses the same model as Remove background (91 MB, downloaded once).</p>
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

        {tool === 'light' && (
          <section className="ai-card">
            <p>Fixes photos that came out too dark or too bright. Use “Very dark photo” for night and indoor shots where you can hardly see anything.</p>
            <div className="pe-chips">
              <button type="button" className={`pe-chip${lightKind === 'exposure' ? ' is-on' : ' secondary'}`} onClick={() => setLightKind('exposure')}>
                Too dark or too bright
              </button>
              <button type="button" className={`pe-chip${lightKind === 'dark' ? ' is-on' : ' secondary'}`} onClick={() => setLightKind('dark')}>
                Very dark photo
              </button>
            </div>
            <Strength label="Strength" value={lightStrength} min={10} onChange={setLightStrength} />
            <div className="pe-chips">
              <button type="button" onClick={() => run((src, p) => fixLighting(src, lightKind, lightStrength, p))} disabled={!!busy}>
                Fix lighting
              </button>
              <button type="button" className="secondary" onClick={() => run(async (src) => autoColour(src, lightStrength))} disabled={!!busy}>
                Auto colour
              </button>
            </div>
            <p className="pe-mode-note">Fix lighting uses a small AI model (under 1 MB). Auto colour needs no download: it removes colour casts and grey haze.</p>
          </section>
        )}

        {tool === 'colorize' && (
          <section className="ai-card">
            <p>Turns a black-and-white photo into colour. The AI guesses natural colours for skies, plants, skin and clothes; the detail of your photo stays as it is.</p>
            <Strength label="Colour strength" value={colourStrength} min={50} max={150} onChange={setColourStrength} />
            <button type="button" onClick={() => run((src, p) => colorize(src, colourStrength, p))} disabled={!!busy}>
              Colorize
            </button>
            <p className="pe-mode-note">First use downloads the model (68 MB) once.</p>
          </section>
        )}

        {tool === 'upscale' && (
          <section className="ai-card">
            <p>Makes the photo bigger and sharper, and cleans up blur and blocky JPEG marks: good for small product photos or old pictures.</p>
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
            <p className="pe-mode-note">The biggest result is {MAX_SIDE} px on the long side. First use downloads the model (2.5 MB) once.</p>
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
