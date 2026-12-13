/**
 * Photo "looks" (one-tap colour styles) for the Quick edit mode.
 *
 * The recipes are taken from CSSgram by Una Kravets (MIT licence,
 * https://github.com/una/CSSgram): each one is a colour layer blended over the
 * photo, then a chain of CSS filters. Here they are worked out pixel by pixel
 * with the formulas from the W3C Filter Effects and Compositing specs, because
 * Safari on iPhone ignores canvas `filter`. The names are our own.
 *
 * CSSgram licence: The MIT License (MIT), Copyright (c) 2015 Una Kravets —
 * full text in public/ai/LICENSES.txt.
 */

type Blend = 'overlay' | 'soft-light' | 'darken' | 'lighten' | 'color-dodge' | 'screen' | 'multiply' | 'exclusion';
type Fill =
  | { kind: 'solid'; rgb: [number, number, number]; alpha: number }
  | { kind: 'linear-x'; rgb: [number, number, number]; from: number; to: number } // alpha from left to right
  | { kind: 'radial'; inner: [number, number, number]; outer: [number, number, number]; innerAlpha: number; outerAlpha: number; start: number; end: number };
type Layer = { fill: Fill; blend: Blend; opacity?: number };
type Filter =
  | ['brightness', number]
  | ['contrast', number]
  | ['saturate', number]
  | ['sepia', number]
  | ['grayscale', number]
  | ['hue', number]; // degrees

type Look = { id: string; label: string; layers: Layer[]; filters: Filter[] };

const solid = (r: number, g: number, b: number, alpha = 1): Fill => ({ kind: 'solid', rgb: [r / 255, g / 255, b / 255], alpha });

export const LOOKS: Look[] = [
  // clarendon
  { id: 'crisp', label: 'Crisp', layers: [{ fill: solid(127, 187, 227, 0.2), blend: 'overlay' }], filters: [['contrast', 1.2], ['saturate', 1.35]] },
  // gingham
  { id: 'soft', label: 'Soft', layers: [{ fill: solid(230, 230, 250), blend: 'soft-light' }], filters: [['brightness', 1.05], ['hue', -10]] },
  // lark
  {
    id: 'airy',
    label: 'Airy',
    layers: [
      { fill: solid(34, 37, 63), blend: 'color-dodge' },
      { fill: solid(242, 242, 242, 0.8), blend: 'darken' },
    ],
    filters: [['contrast', 0.9]],
  },
  // reyes
  { id: 'vintage', label: 'Vintage', layers: [{ fill: solid(239, 205, 173), blend: 'soft-light', opacity: 0.5 }], filters: [['sepia', 0.22], ['brightness', 1.1], ['contrast', 0.85], ['saturate', 0.75]] },
  // valencia
  { id: 'warm', label: 'Warm', layers: [{ fill: solid(58, 3, 57), blend: 'exclusion', opacity: 0.5 }], filters: [['contrast', 1.08], ['brightness', 1.08], ['sepia', 0.08]] },
  // nashville
  {
    id: 'retro',
    label: 'Retro',
    layers: [
      { fill: solid(247, 176, 153, 0.56), blend: 'darken' },
      { fill: solid(0, 70, 150, 0.4), blend: 'lighten' },
    ],
    filters: [['sepia', 0.2], ['contrast', 1.2], ['brightness', 1.05], ['saturate', 1.2]],
  },
  // 1977
  { id: 'pink', label: 'Pink pop', layers: [{ fill: solid(243, 106, 188, 0.3), blend: 'screen' }], filters: [['contrast', 1.1], ['brightness', 1.1], ['saturate', 1.3]] },
  // aden
  {
    id: 'faded',
    label: 'Faded',
    layers: [{ fill: { kind: 'linear-x', rgb: [66 / 255, 10 / 255, 14 / 255], from: 0.2, to: 0 }, blend: 'darken' }],
    filters: [['hue', -20], ['contrast', 0.9], ['saturate', 0.85], ['brightness', 1.2]],
  },
  // lofi
  {
    id: 'bold',
    label: 'Bold',
    layers: [{ fill: { kind: 'radial', inner: [0, 0, 0], outer: [34 / 255, 34 / 255, 34 / 255], innerAlpha: 0, outerAlpha: 1, start: 0.7, end: 1.5 }, blend: 'multiply' }],
    filters: [['saturate', 1.1], ['contrast', 1.5]],
  },
  // slumber
  {
    id: 'dreamy',
    label: 'Dreamy',
    layers: [
      { fill: solid(69, 41, 12, 0.4), blend: 'lighten' },
      { fill: solid(125, 105, 24, 0.5), blend: 'soft-light' },
    ],
    filters: [['saturate', 0.66], ['brightness', 1.05]],
  },
  // toaster
  {
    id: 'sunset',
    label: 'Sunset',
    layers: [{ fill: { kind: 'radial', inner: [128 / 255, 78 / 255, 15 / 255], outer: [59 / 255, 0, 59 / 255], innerAlpha: 1, outerAlpha: 1, start: 0, end: 1 }, blend: 'screen' }],
    filters: [['contrast', 1.5], ['brightness', 0.9]],
  },
  // moon
  {
    id: 'mono',
    label: 'Black & white',
    layers: [
      { fill: solid(160, 160, 160), blend: 'soft-light' },
      { fill: solid(56, 56, 56), blend: 'lighten' },
    ],
    filters: [['grayscale', 1], ['contrast', 1.1], ['brightness', 1.1]],
  },
];

function blendChannel(mode: Blend, b: number, s: number): number {
  switch (mode) {
    case 'multiply':
      return b * s;
    case 'screen':
      return b + s - b * s;
    case 'overlay':
      return b <= 0.5 ? 2 * s * b : 1 - 2 * (1 - s) * (1 - b);
    case 'darken':
      return Math.min(b, s);
    case 'lighten':
      return Math.max(b, s);
    case 'color-dodge':
      return b === 0 ? 0 : s >= 1 ? 1 : Math.min(1, b / (1 - s));
    case 'exclusion':
      return b + s - 2 * b * s;
    case 'soft-light': {
      if (s <= 0.5) return b - (1 - 2 * s) * b * (1 - b);
      const d = b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b);
      return b + (2 * s - 1) * (d - b);
    }
  }
}

type M3 = number[]; // row-major 3×3

function filterMatrix(f: Filter): M3 | null {
  const [name, v] = f;
  if (name === 'saturate') {
    const s = v;
    return [0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s, 0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s, 0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s];
  }
  if (name === 'grayscale') {
    const a = 1 - Math.min(1, v);
    return [
      0.2126 + 0.7874 * a, 0.7152 - 0.7152 * a, 0.0722 - 0.0722 * a,
      0.2126 - 0.2126 * a, 0.7152 + 0.2848 * a, 0.0722 - 0.0722 * a,
      0.2126 - 0.2126 * a, 0.7152 - 0.7152 * a, 0.0722 + 0.9278 * a,
    ];
  }
  if (name === 'sepia') {
    const a = 1 - Math.min(1, v);
    return [
      0.393 + 0.607 * a, 0.769 - 0.769 * a, 0.189 - 0.189 * a,
      0.349 - 0.349 * a, 0.686 + 0.314 * a, 0.168 - 0.168 * a,
      0.272 - 0.272 * a, 0.534 - 0.534 * a, 0.131 + 0.869 * a,
    ];
  }
  if (name === 'hue') {
    const r = (v * Math.PI) / 180;
    const c = Math.cos(r);
    const s = Math.sin(r);
    return [
      0.213 + c * 0.787 - s * 0.213, 0.715 - c * 0.715 - s * 0.715, 0.072 - c * 0.072 + s * 0.928,
      0.213 - c * 0.213 + s * 0.143, 0.715 + c * 0.285 + s * 0.14, 0.072 - c * 0.072 - s * 0.283,
      0.213 - c * 0.213 - s * 0.787, 0.715 - c * 0.715 + s * 0.715, 0.072 + c * 0.928 + s * 0.072,
    ];
  }
  return null;
}

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);

/** Applies a look to the pixels already drawn on `ctx`. `amount` 0..100 mixes it with the photo. */
export function applyLook(ctx: CanvasRenderingContext2D, w: number, h: number, lookId: string, amount: number) {
  const look = LOOKS.find((l) => l.id === lookId);
  if (!look || amount <= 0) return;
  const mats = look.filters.map(filterMatrix);
  const data = ctx.getImageData(0, 0, w, h);
  const px = data.data;
  const mix = Math.min(1, amount / 100);
  const cx = w / 2;
  const cy = h / 2;
  const farthest = Math.hypot(cx, cy) || 1; // CSS radial-gradient(circle): farthest corner
  const col = [0, 0, 0];
  const fillAt = (f: Fill, x: number, y: number, out: number[]): number => {
    if (f.kind === 'solid') {
      out[0] = f.rgb[0];
      out[1] = f.rgb[1];
      out[2] = f.rgb[2];
      return f.alpha;
    }
    if (f.kind === 'linear-x') {
      out[0] = f.rgb[0];
      out[1] = f.rgb[1];
      out[2] = f.rgb[2];
      return f.from + (f.to - f.from) * (w > 1 ? x / (w - 1) : 0);
    }
    const t = clamp01((Math.hypot(x - cx, y - cy) / farthest - f.start) / (f.end - f.start));
    out[0] = f.inner[0] + (f.outer[0] - f.inner[0]) * t;
    out[1] = f.inner[1] + (f.outer[1] - f.inner[1]) * t;
    out[2] = f.inner[2] + (f.outer[2] - f.inner[2]) * t;
    return f.innerAlpha + (f.outerAlpha - f.innerAlpha) * t;
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const r0 = px[i] / 255;
      const g0 = px[i + 1] / 255;
      const b0 = px[i + 2] / 255;
      let r = r0;
      let g = g0;
      let b = b0;
      for (const layer of look.layers) {
        const a = fillAt(layer.fill, x, y, col) * (layer.opacity ?? 1);
        if (a <= 0) continue;
        r = r + (blendChannel(layer.blend, r, col[0]) - r) * a;
        g = g + (blendChannel(layer.blend, g, col[1]) - g) * a;
        b = b + (blendChannel(layer.blend, b, col[2]) - b) * a;
      }
      for (let k = 0; k < look.filters.length; k++) {
        const [name, v] = look.filters[k];
        const m = mats[k];
        if (m) {
          const nr = m[0] * r + m[1] * g + m[2] * b;
          const ng = m[3] * r + m[4] * g + m[5] * b;
          const nb = m[6] * r + m[7] * g + m[8] * b;
          r = nr;
          g = ng;
          b = nb;
        } else if (name === 'brightness') {
          r *= v;
          g *= v;
          b *= v;
        } else if (name === 'contrast') {
          r = (r - 0.5) * v + 0.5;
          g = (g - 0.5) * v + 0.5;
          b = (b - 0.5) * v + 0.5;
        }
        r = clamp01(r);
        g = clamp01(g);
        b = clamp01(b);
      }
      px[i] = Math.round((r0 + (r - r0) * mix) * 255);
      px[i + 1] = Math.round((g0 + (g - g0) * mix) * 255);
      px[i + 2] = Math.round((b0 + (b - b0) * mix) * 255);
    }
  }
  ctx.putImageData(data, 0, 0);
}
