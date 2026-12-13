/**
 * Jewellery photo clean-up, done pixel by pixel in the browser (our own code, no model):
 *
 * - Metal colour: neutral white balance taken from the brightest near-white pixels
 *   (usually the backdrop), then silver is cleaned of colour reflections, and
 *   gold or rose gold is made a little richer. Coloured stones are left alone.
 * - Sparkle: clarity (large-radius local contrast), fine sharpening and a lift
 *   on the brightest highlights, applied to brightness only so colours don't shift.
 * - White background: the smooth, light backdrop (grown from the picture's edge, plus
 *   enclosed patches that match it, like the hole of a ring) becomes white. Sharp
 *   edges stop it, so the piece itself is not touched.
 */

export type Metal = 'off' | 'auto' | 'silver' | 'gold' | 'rose';
export type JewelleryOpts = { metal: Metal; sparkle: number; whiteBg: number }; // sparkle, whiteBg: 0..100
export const NO_JEWELLERY: JewelleryOpts = { metal: 'off', sparkle: 0, whiteBg: 0 };

export const METALS: { id: Metal; label: string }[] = [
  { id: 'off', label: 'Off' },
  { id: 'auto', label: 'Auto' },
  { id: 'silver', label: 'Silver & platinum' },
  { id: 'gold', label: 'Gold' },
  { id: 'rose', label: 'Rose gold' },
];

type Pick = (p: number) => boolean;

const lum = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const sat = (r: number, g: number, b: number) => {
  const mx = Math.max(r, g, b);
  return mx <= 0 ? 0 : (mx - Math.min(r, g, b)) / mx;
};
function hue(r: number, g: number, b: number): number {
  const mx = Math.max(r, g, b);
  const d = mx - Math.min(r, g, b);
  if (d === 0) return 0;
  let h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h *= 60;
  return h < 0 ? h + 360 : h;
}
const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Channel gains that make the brightest near-white pixels neutral grey, or null if there are too few of them. */
export function neutralGains(px: Uint8ClampedArray, n: number, pick?: Pick): [number, number, number] | null {
  const hist = new Uint32Array(256);
  let count = 0;
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    const r = px[i], g = px[i + 1], b = px[i + 2];
    if (px[i + 3] < 200 || Math.max(r, g, b) >= 254 || sat(r, g, b) > 0.22 || (pick && !pick(p))) continue;
    hist[Math.round(lum(r, g, b))]++;
    count++;
  }
  if (count < Math.max(50, n * 0.002)) return null;
  let thr = 255;
  for (let acc = 0; thr > 0 && acc < count * 0.05; thr--) acc += hist[thr];
  if (thr < 120) return null; // nothing bright enough to call white
  let sr = 0, sg = 0, sb = 0, m = 0;
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    const r = px[i], g = px[i + 1], b = px[i + 2];
    if (px[i + 3] < 200 || Math.max(r, g, b) >= 254 || sat(r, g, b) > 0.22 || (pick && !pick(p)) || lum(r, g, b) < thr) continue;
    sr += r; sg += g; sb += b; m++;
  }
  if (!m) return null;
  sr /= m; sg /= m; sb /= m;
  const t = (sr + sg + sb) / 3;
  const c = (v: number) => Math.min(1.18, Math.max(0.85, t / Math.max(1, v)));
  return [c(sr), c(sg), c(sb)];
}

/** Guesses the metal from the coloured, not-too-bright pixels. */
export function detectMetal(px: Uint8ClampedArray, n: number, pick?: Pick): Exclude<Metal, 'off' | 'auto'> {
  let x = 0, y = 0, wsum = 0, m = 0;
  for (let p = 0, i = 0; p < n; p += 3, i += 12) {
    const r = px[i], g = px[i + 1], b = px[i + 2];
    if (px[i + 3] < 200 || (pick && !pick(p))) continue;
    const L = lum(r, g, b);
    const s = sat(r, g, b);
    if (L > 240 || L < 25 || s < 0.12) continue;
    const h = (hue(r, g, b) * Math.PI) / 180;
    x += Math.cos(h) * s;
    y += Math.sin(h) * s;
    wsum += s;
    m++;
  }
  if (m < 200 || wsum / m < 0.2) return 'silver';
  let h = (Math.atan2(y, x) * 180) / Math.PI;
  if (h < 0) h += 360;
  if (h >= 27 && h <= 65) return 'gold';
  if (h < 27 || h > 335) return 'rose';
  return 'silver';
}

/** Separable box blur (repeated passes come close to a Gaussian). */
function boxBlur(src: Float32Array, w: number, h: number, r: number, passes: number): Float32Array {
  let a = Float32Array.from(src);
  let b = new Float32Array(src.length);
  const inv = 1 / (2 * r + 1);
  for (let k = 0; k < passes; k++) {
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let acc = 0;
      for (let x = -r; x <= r; x++) acc += a[row + Math.min(w - 1, Math.max(0, x))];
      for (let x = 0; x < w; x++) {
        b[row + x] = acc * inv;
        acc += a[row + Math.min(w - 1, x + r + 1)] - a[row + Math.max(0, x - r)];
      }
    }
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let y = -r; y <= r; y++) acc += b[Math.min(h - 1, Math.max(0, y)) * w + x];
      for (let y = 0; y < h; y++) {
        a[y * w + x] = acc * inv;
        acc += b[Math.min(h - 1, y + r + 1) * w + x] - b[Math.max(0, y - r) * w + x];
      }
    }
  }
  return a;
}

/**
 * Applies the jewellery clean-up to `img` in place. `gains` overrides the automatic white balance
 * (for example taken from the backdrop only); `subject` marks the piece for metal detection.
 */
export function enhanceImageData(img: ImageData, o: JewelleryOpts, gains?: [number, number, number] | null, subject?: Pick) {
  const { width: w, height: h, data: px } = img;
  const n = w * h;

  // 1. Metal colour.
  if (o.metal !== 'off') {
    const g = gains ?? neutralGains(px, n);
    const metal = o.metal === 'auto' ? detectMetal(px, n, subject) : o.metal;
    for (let i = 0; i < px.length; i += 4) {
      let r = px[i], gg = px[i + 1], b = px[i + 2];
      if (g) {
        r *= g[0];
        gg *= g[1];
        b *= g[2];
      }
      const Y = lum(r, gg, b);
      const s = sat(r, gg, b);
      let k = 1;
      if (metal === 'silver') {
        // Take colour reflections off grey metal; strong colours (stones) keep theirs.
        k = 0.45 + 0.55 * smooth(0.18, 0.4, s);
      } else {
        const hh = hue(r, gg, b);
        const centre = metal === 'gold' ? 45 : 18;
        const width = metal === 'gold' ? 22 : 18;
        let d = Math.abs(hh - centre);
        if (d > 180) d = 360 - d;
        const win = Math.max(0, 1 - d / width) * smooth(0.06, 0.2, s) * (1 - smooth(200, 250, Y));
        k = 1 + (metal === 'gold' ? 0.28 : 0.22) * win;
      }
      r = Y + (r - Y) * k;
      gg = Y + (gg - Y) * k;
      b = Y + (b - Y) * k;
      px[i] = r;
      px[i + 1] = gg;
      px[i + 2] = b;
    }
  }

  // 2. Sparkle.
  if (o.sparkle > 0) {
    const s = o.sparkle / 100;
    const L = new Float32Array(n);
    for (let p = 0, i = 0; p < n; p++, i += 4) L[p] = lum(px[i], px[i + 1], px[i + 2]) / 255;
    const side = Math.max(w, h);
    const big = boxBlur(L, w, h, Math.max(2, Math.round(side / 50)), 2);
    const fine = boxBlur(L, w, h, Math.max(1, Math.round(side / 700)), 1);
    for (let p = 0, i = 0; p < n; p++, i += 4) {
      const l = L[p];
      const mid = Math.min(1, 4 * l * (1 - l) * 1.3);
      let d = (l - big[p]) * 0.55 * s * mid + (l - fine[p]) * 1.1 * s;
      if (l > 0.68) {
        const t = (l - 0.68) / 0.32;
        d += t * t * 0.12 * s;
      }
      const v = d * 255;
      px[i] += v;
      px[i + 1] += v;
      px[i + 2] += v;
    }
  }

  // 3. Clean white background: grow the backdrop across smooth areas from the picture's edge
  //    (so a darker corner or a soft gradient still counts), add enclosed patches that look
  //    the same (the hole of a ring), then turn it white.
  if (o.whiteBg > 0) whitenBackdrop(px, w, h, o.whiteBg / 100);
}

function whitenBackdrop(px: Uint8ClampedArray, w: number, h: number, t: number) {
  const n = w * h;
  // Lightly smoothed channels so photo grain doesn't stop the growing.
  const R = new Float32Array(n), G = new Float32Array(n), B = new Float32Array(n);
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    R[p] = px[i];
    G[p] = px[i + 1];
    B[p] = px[i + 2];
  }
  const rr = Math.max(1, Math.round(Math.max(w, h) / 900));
  const r = boxBlur(R, w, h, rr, 1), g = boxBlur(G, w, h, rr, 1), b = boxBlur(B, w, h, rr, 1);
  const tol = 2.5 + 4 * t; // largest step between neighbours, in colour levels
  const L = (p: number) => lum(r[p], g[p], b[p]);
  const near = (p: number, q: number) => Math.abs(r[p] - r[q]) < tol && Math.abs(g[p] - g[q]) < tol && Math.abs(b[p] - b[q]) < tol;

  const state = new Uint8Array(n); // 0 unseen, 1 backdrop, 2 looked at and not backdrop
  const queue = new Int32Array(n);
  const grow = (seeds: number[], ok: (p: number) => boolean): number => {
    let head = 0, tail = 0;
    for (const p of seeds) {
      if (state[p] === 0 && ok(p)) {
        state[p] = 3;
        queue[tail++] = p;
      }
    }
    while (head < tail) {
      const p = queue[head++];
      const x = p % w;
      const visit = (q: number) => {
        if (state[q] === 0 && ok(q) && near(p, q)) {
          state[q] = 3;
          queue[tail++] = q;
        }
      };
      if (x > 0) visit(p - 1);
      if (x < w - 1) visit(p + 1);
      if (p >= w) visit(p - w);
      if (p < n - w) visit(p + w);
    }
    return tail; // the grown pixels are queue[0..tail), marked 3
  };
  const settle = (count: number, keep: boolean) => {
    for (let k = 0; k < count; k++) state[queue[k]] = keep ? 1 : 2;
  };

  // From the edge: only light, fairly colourless starting points.
  const bright = (p: number) => L(p) > 100 && sat(r[p], g[p], b[p]) < 0.3;
  const seeds: number[] = [];
  for (let x = 0; x < w; x++) seeds.push(x, (h - 1) * w + x);
  for (let y = 0; y < h; y++) seeds.push(y * w, y * w + w - 1);
  const main = grow(seeds, bright);
  if (main < n * 0.03) {
    settle(main, false);
    return; // no clear backdrop (the piece fills the picture, or a busy scene)
  }
  let sl = 0, sl2 = 0, ss = 0;
  for (let k = 0; k < main; k++) {
    const p = queue[k];
    const l = L(p);
    sl += l;
    sl2 += l * l;
    ss += sat(r[p], g[p], b[p]);
  }
  settle(main, true);
  const mean = sl / main;
  const sd = Math.sqrt(Math.max(0, sl2 / main - mean * mean));
  const meanSat = ss / main;
  if (mean < 120) return; // a dark backdrop is a deliberate choice; leave it

  // Enclosed patches that match the backdrop.
  const like = (p: number) => Math.abs(L(p) - mean) < Math.max(14, 2.5 * sd) && sat(r[p], g[p], b[p]) < meanSat + 0.06;
  for (let p = 0; p < n; p++) {
    if (state[p] !== 0 || !like(p)) continue;
    const c = grow([p], like);
    settle(c, c >= n * 0.002);
  }

  // Let the backdrop creep into slightly darker but still smooth, colourless pixels next to it
  // (the grey rim where the backdrop meets the piece); sharp edges still stop it.
  {
    const tol2 = tol * 1.7;
    const floor = mean - Math.max(45, 4 * sd);
    let head = 0, tail = 0;
    for (let p = 0; p < n; p++) if (state[p] === 1) queue[tail++] = p;
    while (head < tail) {
      const p = queue[head++];
      const x = p % w;
      const visit = (q: number) => {
        if (state[q] === 1) return;
        if (L(q) < floor || sat(r[q], g[q], b[q]) > meanSat + 0.08) return;
        if (Math.abs(r[p] - r[q]) < tol2 && Math.abs(g[p] - g[q]) < tol2 && Math.abs(b[p] - b[q]) < tol2) {
          state[q] = 1;
          queue[tail++] = q;
        }
      };
      if (x > 0) visit(p - 1);
      if (x < w - 1) visit(p + 1);
      if (p >= w) visit(p - w);
      if (p < n - w) visit(p + w);
    }
  }

  // Soft edge, then whiten (full white from 70%).
  const m = new Float32Array(n);
  for (let p = 0; p < n; p++) m[p] = state[p] === 1 ? 1 : 0;
  const soft = boxBlur(m, w, h, Math.max(1, Math.round(Math.max(w, h) / 700)), 2);
  const k = Math.min(1, t / 0.7);
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    const a = (state[p] === 1 ? 1 : soft[p] * 0.85) * k;
    if (a <= 0) continue;
    px[i] += (255 - px[i]) * a;
    px[i + 1] += (255 - px[i + 1]) * a;
    px[i + 2] += (255 - px[i + 2]) * a;
  }
}

/** Applies the clean-up to what is drawn on `ctx`. */
export function applyJewellery(ctx: CanvasRenderingContext2D, w: number, h: number, o: JewelleryOpts) {
  if (o.metal === 'off' && !o.sparkle && !o.whiteBg) return;
  const img = ctx.getImageData(0, 0, w, h);
  enhanceImageData(img, o);
  ctx.putImageData(img, 0, 0);
}
