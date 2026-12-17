import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/**
 * Colour settings from the clip editor's Colour tool
 * (apps/web/app/clip-edit-types.ts ClipEdit). Every value 0 = untouched.
 *
 * The browser preview and this render use the same sums, so what the owner
 * sees in the editor is what gets saved:
 *   preview: CSS `brightness(1+b) contrast(1+c) saturate(1+s)` on the
 *   picture, then a `mix-blend-mode: multiply` layer of warmthMultipliers().
 *   render:  lutrgb (brightness then contrast, each clamped like the CSS
 *   steps), colorchannelmixer with the CSS saturate() matrix, then a second
 *   colorchannelmixer with the same warmth multipliers.
 * Sharpness has no CSS equivalent; it only shows in the saved video.
 */
export interface ClipColor {
  /** -0.4..0.4 */
  brightness: number;
  /** -0.5..0.5 */
  contrast: number;
  /** -1..1 (-1 = black and white) */
  saturation: number;
  /** -1..1 (negative = cooler / bluer, positive = warmer / more golden) */
  warmth: number;
  /** 0..1 */
  sharpen: number;
}

export const NO_COLOR: ClipColor = { brightness: 0, contrast: 0, saturation: 0, warmth: 0, sharpen: 0 };

const clamp = (value: number, min: number, max: number) => (Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : 0);
const r3 = (value: number) => Math.round(value * 1000) / 1000;

export function normalizeColor(color: Partial<ClipColor> | null | undefined): ClipColor {
  return {
    brightness: clamp(Number(color?.brightness ?? 0), -0.4, 0.4),
    contrast: clamp(Number(color?.contrast ?? 0), -0.5, 0.5),
    saturation: clamp(Number(color?.saturation ?? 0), -1, 1),
    warmth: clamp(Number(color?.warmth ?? 0), -1, 1),
    sharpen: clamp(Number(color?.sharpen ?? 0), 0, 1),
  };
}

export function isPlainColor(color: Partial<ClipColor> | null | undefined): boolean {
  const c = normalizeColor(color);
  return Object.values(c).every((value) => Math.abs(value) < 0.005);
}

/** Red, green, blue multipliers (each 0..1) for the warmth setting. Mirrored in clip-edit-types.ts. */
export function warmthMultipliers(warmth: number): [number, number, number] {
  const w = clamp(warmth, -1, 1);
  if (w >= 0) return [1, r3(1 - 0.06 * w), r3(1 - 0.18 * w)];
  const k = -w;
  return [r3(1 - 0.18 * k), r3(1 - 0.06 * k), 1];
}

/**
 * The ffmpeg filters for a colour setting, as a chain ending in a comma
 * (so it can sit in front of the next filter), or '' when nothing changes.
 */
export function buildColorFilter(input: Partial<ClipColor> | null | undefined): string {
  if (isPlainColor(input)) return '';
  const { brightness, contrast, saturation, warmth, sharpen } = normalizeColor(input);
  const parts: string[] = [];

  if (Math.abs(brightness) >= 0.005 || Math.abs(contrast) >= 0.005) {
    const B = r3(1 + brightness);
    const C = r3(1 + contrast);
    const expr = `clip((clip(val*${B},0,255)-127.5)*${C}+127.5,0,255)`;
    parts.push(`lutrgb=r='${expr}':g='${expr}':b='${expr}'`);
  }

  if (Math.abs(saturation) >= 0.005) {
    // CSS saturate() matrix (Filter Effects spec), so preview == render.
    const s = 1 + saturation;
    const m = [
      [0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s],
      [0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s],
      [0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s],
    ].map((row) => row.map(r3));
    parts.push(
      `colorchannelmixer=rr=${m[0][0]}:rg=${m[0][1]}:rb=${m[0][2]}:gr=${m[1][0]}:gg=${m[1][1]}:gb=${m[1][2]}:br=${m[2][0]}:bg=${m[2][1]}:bb=${m[2][2]}`,
    );
  }

  if (Math.abs(warmth) >= 0.005) {
    const [wr, wg, wb] = warmthMultipliers(warmth);
    parts.push(`colorchannelmixer=rr=${wr}:gg=${wg}:bb=${wb}`);
  }

  if (sharpen >= 0.005) {
    parts.push(`unsharp=5:5:${r3(1.2 * sharpen)}:5:5:0`);
  }

  return parts.length ? `${parts.join(',')},` : '';
}

/** What the AI touch-up decided, with a plain-language note of why. */
export interface ColorSuggestion {
  color: ClipColor;
  notes: string[];
}

/**
 * Looks at sample pixels (rgb24, 3 bytes each) from the clip and picks
 * gentle corrections: lift dull highlights, add contrast to flat footage,
 * bring back faded colour, take out a blue or orange cast, and a little
 * extra detail. Deliberately mild — it never pushes anything far, and dark
 * backgrounds (jewellery on black) are left dark: it judges brightness by
 * the brightest parts of the picture, not by the average.
 */
export function suggestColorFromPixels(rgb: Buffer): ColorSuggestion {
  const count = Math.floor(rgb.length / 3);
  const notes: string[] = [];
  if (count < 16) return { color: { ...NO_COLOR }, notes: ['Could not read the picture — nothing changed.'] };

  const lums = new Float64Array(count);
  let satSum = 0;
  let satCount = 0;
  let castSum = 0;
  let castCount = 0;
  for (let i = 0; i < count; i++) {
    const r = rgb[i * 3] / 255;
    const g = rgb[i * 3 + 1] / 255;
    const b = rgb[i * 3 + 2] / 255;
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    lums[i] = lum;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    if (lum > 0.12 && lum < 0.95 && max > 0) {
      satSum += (max - min) / max;
      satCount++;
    }
    if (lum > 0.2 && lum < 0.85) {
      castSum += r - b;
      castCount++;
    }
  }
  const sorted = Array.from(lums).sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  const p2 = at(0.02);
  const p98 = at(0.98);
  // The very brightest specks (a stone's sparkle) — so a mostly dark
  // product shot isn't judged as underexposed.
  const top = at(0.995);
  const mean = sorted.reduce((sum, v) => sum + v, 0) / sorted.length;

  const color: ClipColor = { ...NO_COLOR };

  if (top < 0.9) {
    color.brightness = Math.min(0.25, 0.95 / Math.max(top, 0.2) - 1);
    notes.push('Brightened — the brightest parts looked dull.');
  } else if (p98 > 0.99 && mean > 0.65) {
    color.brightness = -0.05;
    notes.push('Toned the light down a little — it looked washed out.');
  }

  const spread = top - p2;
  if (spread < 0.7) {
    color.contrast = Math.min(0.3, (0.8 / Math.max(spread, 0.2) - 1) * 0.4);
    notes.push('Added contrast — the picture looked flat.');
  } else if (p2 > 0.08) {
    color.contrast = 0.08;
    notes.push('Deepened the darks a little.');
  } else {
    color.contrast = 0.05;
  }

  const sat = satCount ? satSum / satCount : 0;
  if (satCount && sat >= 0.04) {
    color.saturation = clamp(0.35 - sat, -0.15, 0.35);
    if (color.saturation > 0.08) notes.push('Brought back some colour.');
    else if (color.saturation < -0.05) notes.push('Calmed colours that were too strong.');
  }

  const cast = castCount ? castSum / castCount : 0;
  if (castCount && cast < -0.02) {
    color.warmth = Math.min(0.6, -cast * 8);
    notes.push('Warmed it up — it had a blue tint.');
  } else if (castCount && cast > 0.12) {
    color.warmth = -Math.min(0.5, (cast - 0.12) * 5);
    notes.push('Cooled it down — it looked too orange.');
  }

  color.sharpen = 0.35;
  notes.push('A little extra detail, so stones and edges look crisp.');

  const rounded = normalizeColor(
    Object.fromEntries(Object.entries(color).map(([k, v]) => [k, Math.round(v * 100) / 100])) as unknown as ClipColor,
  );
  return { color: rounded, notes };
}

/**
 * Samples up to 8 small frames (one a second) from the start of the clip —
 * a file path or an address ffmpeg can read directly, so a large clip
 * isn't downloaded in full — and suggests a colour touch-up.
 */
export async function analyzeClipColor(ffmpegPath: string, input: string, startSeconds = 0): Promise<ColorSuggestion> {
  // The static ffmpeg build crashes when it has to look up a host name itself
  // (seen 2026-12-17: exit 139 on http://localhost, fine on a file), so a web
  // address is downloaded first and ffmpeg reads the local copy.
  let workDir: string | null = null;
  let source = input;
  if (/^https?:\/\//i.test(input)) {
    const response = await fetch(input);
    if (!response.ok) throw new Error(`Could not download the clip (HTTP ${response.status})`);
    workDir = await mkdtemp(join(tmpdir(), 'touch-up-'));
    source = join(workDir, 'clip');
    await writeFile(source, Buffer.from(await response.arrayBuffer()));
  }
  try {
    const { stdout } = await execFileAsync(
      ffmpegPath,
      [
        '-v', 'error',
        ...(startSeconds > 0 ? ['-ss', String(startSeconds)] : []),
        '-t', '16',
        '-i', source,
        '-vf', 'fps=0.5,scale=64:64,format=rgb24',
        '-frames:v', '8',
        '-f', 'rawvideo',
        'pipe:1',
      ],
      { encoding: 'buffer', timeout: 45_000, maxBuffer: 1024 * 1024 * 4 },
    );
    return suggestColorFromPixels(stdout as Buffer);
  } finally {
    if (workDir) await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
