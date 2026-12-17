/**
 * Shared between the in-page clip editor (clip-editor.tsx, client) and the
 * server actions that save its result (actions.ts). Kept free of any
 * server-only import so the client bundle can use it.
 */

export type ClipTextPosition = 'top' | 'middle' | 'bottom';
export type ClipTextSize = 's' | 'm' | 'l';
/** The shape of the finished video. 'original' keeps the clip's own shape; the others put it on a fixed canvas, like CapCut's ratio picker. */
export type ClipFrameShape = 'original' | '9:16' | '4:5' | '1:1';
/** What fills the canvas where the video doesn't reach. */
export type ClipBackground = 'blur' | 'black';
/** Where the cover photo comes from: the platform's own pick, a moment from the video, or an uploaded picture. */
export type ClipCoverMode = 'none' | 'frame' | 'upload';

export type ClipOverlayKind = 'video' | 'image';

/** A stretch of the ORIGINAL clip, in seconds. */
export interface ClipRange {
  start: number;
  end: number;
}

/** Everything the editor lets a person change — also what gets stored as ContentItem.editorState so reopening picks up where they left off. */
export interface ClipEdit {
  text: string;
  textPosition: ClipTextPosition;
  textSize: ClipTextSize;
  /** false = the opening 4 seconds only (the original "hook" behavior). */
  textWholeClip: boolean;
  /** Seconds into the ORIGINAL clip. */
  trimStart: number;
  /** Seconds into the ORIGINAL clip; null = run to the end. */
  trimEnd: number | null;
  musicTrackId: string | null;
  /** Display-only copy of the chosen track's name, so the approval card can say which song is on it without another lookup. */
  musicTrackName: string | null;
  /** 0–1. */
  musicVolume: number;
  /** Seconds into the song to start from. */
  musicStart: number;
  /** 0–1; 0 = the clip's own sound is muted. */
  originalVolume: number;
  /** Shape of the finished video. */
  frame: ClipFrameShape;
  /** 1 = the whole video just fits inside the frame; above 1 zooms in (crops), below 1 shrinks it. */
  zoom: number;
  /** Where the video's centre sits, as a fraction of the frame's width / height away from the frame's centre (0 = centred). */
  offsetX: number;
  offsetY: number;
  background: ClipBackground;
  /** Which ready-made colour look was picked last ('none', a COLOR_LOOKS id, or 'custom' after moving a slider / AI touch up). */
  look: string;
  /** -0.4..0.4 */
  brightness: number;
  /** -0.5..0.5 */
  contrast: number;
  /** -1..1 (-1 = black and white) */
  saturation: number;
  /** -1..1 (negative cooler, positive warmer) */
  warmth: number;
  /** 0..1 — only visible in the saved video (a browser can't preview it). */
  sharpen: number;
  coverMode: ClipCoverMode;
  /** Seconds into the ORIGINAL clip, for coverMode 'frame'. */
  coverTime: number;
  /** The owner's uploaded picture (their own covers/<accountId>/ folder), for coverMode 'upload'. */
  coverUploadUrl: string | null;
  /** Split points, seconds into the ORIGINAL clip (sorted). They divide the trimmed clip into parts. */
  splits: number[];
  /** Parts taken out, seconds into the ORIGINAL clip; the rest is joined up in order. */
  cuts: ClipRange[];
  /** A second video or photo shown on top (picture in picture), from the account's own overlays/<accountId>/ folder. */
  overlayUrl: string | null;
  overlayKind: ClipOverlayKind | null;
  /** Centre of the overlay as a fraction of the finished frame (0..1). */
  overlayX: number;
  overlayY: number;
  /** Overlay width as a fraction of the finished frame's width (0.15..1). */
  overlayWidth: number;
  /** When it shows, seconds into the FINISHED video; end null = until the end. */
  overlayStart: number;
  overlayEnd: number | null;
}

export interface MusicTrackView {
  id: string;
  name: string;
  url: string;
}

export const DEFAULT_CLIP_EDIT: ClipEdit = {
  text: '',
  textPosition: 'top',
  textSize: 'm',
  textWholeClip: false,
  trimStart: 0,
  trimEnd: null,
  musicTrackId: null,
  musicTrackName: null,
  musicVolume: 0.8,
  musicStart: 0,
  originalVolume: 1,
  frame: 'original',
  zoom: 1,
  offsetX: 0,
  offsetY: 0,
  background: 'blur',
  look: 'none',
  brightness: 0,
  contrast: 0,
  saturation: 0,
  warmth: 0,
  sharpen: 0,
  coverMode: 'none',
  coverTime: 0,
  coverUploadUrl: null,
  splits: [],
  cuts: [],
  overlayUrl: null,
  overlayKind: null,
  overlayX: 0.5,
  overlayY: 0.5,
  overlayWidth: 0.45,
  overlayStart: 0,
  overlayEnd: null,
};

export const MAX_SPLITS = 40;
export const MAX_CUTS = 20;
export const MIN_OVERLAY_WIDTH = 0.15;

/**
 * The parts of [start, end) that are kept once `cuts` are taken out, in
 * order. Mirrors keptParts() in apps/api/src/render/clip-parts.ts, which
 * the render uses — keep the two in step.
 */
export function keptParts(start: number, end: number, cuts: ClipRange[]): ClipRange[] {
  const sorted = cuts
    .map((cut) => ({ start: Math.max(start, cut.start), end: Math.min(end, cut.end) }))
    .filter((cut) => cut.end - cut.start > 0.01)
    .sort((a, b) => a.start - b.start);
  const parts: ClipRange[] = [];
  let cursor = start;
  for (const cut of sorted) {
    if (cut.start > cursor + 0.01) parts.push({ start: cursor, end: cut.start });
    cursor = Math.max(cursor, cut.end);
  }
  if (end > cursor + 0.01) parts.push({ start: cursor, end });
  return parts;
}

/** The parts the trimmed clip is split into (kept or cut), for the timeline and the Split panel. */
export function splitParts(start: number, end: number, splits: number[]): ClipRange[] {
  const inside = [...new Set(splits.filter((t) => t > start + 0.05 && t < end - 0.05).map((t) => Math.round(t * 10) / 10))].sort((a, b) => a - b);
  const edges = [start, ...inside, end];
  return edges.slice(0, -1).map((edgeStart, index) => ({ start: edgeStart, end: edges[index + 1] }));
}

/** True when the point (seconds into the ORIGINAL clip) is inside a cut part. */
export function isCut(time: number, cuts: ClipRange[]): boolean {
  return cuts.some((cut) => time >= cut.start - 0.001 && time < cut.end - 0.001);
}

/** Seconds into the FINISHED video for a point in the ORIGINAL clip (cut time before it doesn't count). */
export function finishedTime(time: number, start: number, cuts: ClipRange[]): number {
  let removed = 0;
  for (const cut of cuts) {
    const from = Math.max(cut.start, start);
    const to = Math.min(cut.end, time);
    if (to > from) removed += to - from;
  }
  return Math.max(0, time - start - removed);
}

export type ClipColorSettings = Pick<ClipEdit, 'brightness' | 'contrast' | 'saturation' | 'warmth' | 'sharpen'>;

/** Ready-made colour looks for the Colour tool. Values are the same sliders the owner can move. */
export const COLOR_LOOKS: Array<{ id: string; name: string; color: ClipColorSettings }> = [
  { id: 'none', name: 'Original', color: { brightness: 0, contrast: 0, saturation: 0, warmth: 0, sharpen: 0 } },
  { id: 'sparkle', name: 'Sparkle', color: { brightness: 0.05, contrast: 0.18, saturation: 0.15, warmth: 0, sharpen: 0.6 } },
  { id: 'bright', name: 'Bright', color: { brightness: 0.12, contrast: 0.05, saturation: 0.1, warmth: 0, sharpen: 0.2 } },
  { id: 'gold', name: 'Golden', color: { brightness: 0.04, contrast: 0.08, saturation: 0.12, warmth: 0.6, sharpen: 0.2 } },
  { id: 'cool', name: 'Cool', color: { brightness: 0.02, contrast: 0.08, saturation: 0, warmth: -0.5, sharpen: 0.2 } },
  { id: 'vivid', name: 'Vivid', color: { brightness: 0, contrast: 0.15, saturation: 0.35, warmth: 0, sharpen: 0.2 } },
  { id: 'soft', name: 'Soft', color: { brightness: 0.06, contrast: -0.12, saturation: -0.1, warmth: 0.15, sharpen: 0 } },
  { id: 'vintage', name: 'Vintage', color: { brightness: 0.03, contrast: -0.08, saturation: -0.3, warmth: 0.5, sharpen: 0 } },
  { id: 'mono', name: 'B&W', color: { brightness: 0, contrast: 0.12, saturation: -1, warmth: 0, sharpen: 0.2 } },
];

/** Red, green, blue multipliers for warmth — mirrors warmthMultipliers in apps/api/src/render/color-grade.ts. */
export function warmthMultipliers(warmth: number): [number, number, number] {
  const w = Math.min(1, Math.max(-1, warmth));
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  if (w >= 0) return [1, r3(1 - 0.06 * w), r3(1 - 0.18 * w)];
  const k = -w;
  return [r3(1 - 0.18 * k), r3(1 - 0.06 * k), 1];
}

/** CSS filter for the live preview — the same order and sums as buildColorFilter in color-grade.ts (warmth is a separate multiply layer). */
export function colorCssFilter(color: ClipColorSettings): string {
  const parts: string[] = [];
  if (Math.abs(color.brightness) >= 0.005) parts.push(`brightness(${1 + color.brightness})`);
  if (Math.abs(color.contrast) >= 0.005) parts.push(`contrast(${1 + color.contrast})`);
  if (Math.abs(color.saturation) >= 0.005) parts.push(`saturate(${1 + color.saturation})`);
  return parts.join(' ');
}

export function isPlainColor(color: ClipColorSettings): boolean {
  return [color.brightness, color.contrast, color.saturation, color.warmth, color.sharpen].every((v) => Math.abs(v) < 0.005);
}

export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 5;
/** Offsets are kept inside this, so the video can't be pushed entirely out of the frame. */
export const MAX_OFFSET = 1;

/**
 * Width / height of each fixed frame shape. Mirrors FRAME_SIZES in
 * apps/api/src/render/clip-framing.ts (the finished video is 1080 wide).
 */
export const FRAME_ASPECT: Record<Exclude<ClipFrameShape, 'original'>, number> = {
  '9:16': 9 / 16,
  '4:5': 4 / 5,
  '1:1': 1,
};

export interface FrameBox {
  /** Where the video's top-left corner lands, and its drawn size — in the same units as the frame given. */
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Where the video sits inside a frame of the given size. The same sum as
 * layoutClipInFrame in apps/api/src/render/clip-framing.ts, so the
 * preview and the saved video match. If one changes, change both.
 */
export function videoBoxInFrame(
  video: { width: number; height: number },
  frameSize: { width: number; height: number },
  edit: Pick<ClipEdit, 'zoom' | 'offsetX' | 'offsetY'>,
): FrameBox {
  const fit = Math.min(frameSize.width / video.width, frameSize.height / video.height);
  const scale = fit * edit.zoom;
  const width = video.width * scale;
  const height = video.height * scale;
  return {
    width,
    height,
    left: frameSize.width / 2 + edit.offsetX * frameSize.width - width / 2,
    top: frameSize.height / 2 + edit.offsetY * frameSize.height - height / 2,
  };
}

/** The zoom at which the video just covers the whole frame, with nothing showing behind it. */
export function fillZoom(video: { width: number; height: number }, frameSize: { width: number; height: number }): number {
  const fit = Math.min(frameSize.width / video.width, frameSize.height / video.height);
  const cover = Math.max(frameSize.width / video.width, frameSize.height / video.height);
  return cover / fit;
}

/** True when the video leaves nothing showing behind it (so the background choice doesn't matter). */
export function videoCoversFrame(box: FrameBox, frameSize: { width: number; height: number }): boolean {
  const slack = 0.5;
  return box.left <= slack && box.top <= slack && box.left + box.width >= frameSize.width - slack && box.top + box.height >= frameSize.height - slack;
}

/** True when the edit changes nothing about the picture's framing — the render keeps its plain, faster path. */
export function isPlainFraming(edit: Pick<ClipEdit, 'frame' | 'zoom' | 'offsetX' | 'offsetY'>): boolean {
  return edit.frame === 'original' && Math.abs(edit.zoom - 1) < 0.001 && Math.abs(edit.offsetX) < 0.0005 && Math.abs(edit.offsetY) < 0.0005;
}

/** Longest clip the render step will produce — mirrors MAX_DURATION_SECONDS in apps/api/src/render/drive-clip-polish.ts. */
export const MAX_CLIP_SECONDS = 180;
/** How long the text stays up when it isn't set to the whole clip — mirrors HOOK_DISPLAY_SECONDS in drive-clip-polish.ts. */
export const TEXT_INTRO_SECONDS = 4;
export const MAX_TEXT_LENGTH = 80;

/**
 * Mirrors TEXT_SIZING / MARGIN_V_FRACTION in drive-clip-polish.ts so the
 * editor's live text overlay lands where the burned-in text will: size as a
 * fraction of the frame's shorter side, and the column each size wraps at.
 * If those change there, change them here.
 */
export const TEXT_SIZING: Record<ClipTextSize, { fraction: number; wrapColumns: number }> = {
  s: { fraction: 0.042, wrapColumns: 30 },
  m: { fraction: 0.055, wrapColumns: 24 },
  l: { fraction: 0.07, wrapColumns: 18 },
};
export const TEXT_MARGIN_V: Record<ClipTextPosition, number> = { top: 0.08, middle: 0, bottom: 0.2 };

/** Same greedy word wrap the render step uses, so preview line breaks match the final video. */
export function wrapTextLines(text: string, columns: number): string[] {
  const lines: string[] = [];
  let current = '';
  for (const word of text.trim().split(/\s+/)) {
    const next = current ? `${current} ${word}` : word;
    if (next.length > columns && current) {
      lines.push(current);
      current = word;
    } else {
      current = next;
    }
  }
  if (current) lines.push(current);
  return lines;
}

/** Parses a stored ContentItem.editorState, tolerating null/old/garbled values by falling back to defaults field by field. */
export function parseClipEdit(raw: string | null | undefined, fallbackText: string): ClipEdit {
  const base: ClipEdit = { ...DEFAULT_CLIP_EDIT, text: fallbackText };
  if (!raw) return base;
  try {
    return sanitizeClipEdit({ ...base, ...(JSON.parse(raw) as Partial<ClipEdit>) });
  } catch {
    return base;
  }
}

/** Forces every field into its valid range/enum — run on the server against whatever the browser sent, and on stored state before the editor uses it. */
export function sanitizeClipEdit(input: Partial<ClipEdit>): ClipEdit {
  const num = (value: unknown, fallback: number) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);
  const clamp01 = (value: unknown, fallback: number) => Math.min(1, Math.max(0, num(value, fallback)));
  const range = (value: unknown, min: number, max: number) => Math.round(Math.min(max, Math.max(min, num(value, 0))) * 100) / 100;
  const trimStart = Math.max(0, num(input.trimStart, 0));
  const rawEnd = input.trimEnd == null ? null : num(input.trimEnd, NaN);
  return {
    text: String(input.text ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT_LENGTH),
    textPosition: input.textPosition === 'middle' || input.textPosition === 'bottom' ? input.textPosition : 'top',
    textSize: input.textSize === 's' || input.textSize === 'l' ? input.textSize : 'm',
    textWholeClip: input.textWholeClip === true,
    trimStart,
    trimEnd: rawEnd != null && Number.isFinite(rawEnd) && rawEnd > trimStart ? rawEnd : null,
    musicTrackId: typeof input.musicTrackId === 'string' && input.musicTrackId ? input.musicTrackId : null,
    musicTrackName: typeof input.musicTrackName === 'string' && input.musicTrackName ? input.musicTrackName.slice(0, 120) : null,
    musicVolume: clamp01(input.musicVolume, DEFAULT_CLIP_EDIT.musicVolume),
    musicStart: Math.max(0, num(input.musicStart, 0)),
    originalVolume: clamp01(input.originalVolume, 1),
    frame: input.frame === '9:16' || input.frame === '4:5' || input.frame === '1:1' ? input.frame : 'original',
    zoom: Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, num(input.zoom, 1))),
    offsetX: Math.min(MAX_OFFSET, Math.max(-MAX_OFFSET, num(input.offsetX, 0))),
    offsetY: Math.min(MAX_OFFSET, Math.max(-MAX_OFFSET, num(input.offsetY, 0))),
    background: input.background === 'black' ? 'black' : 'blur',
    look: typeof input.look === 'string' && /^[a-z]{1,20}$/.test(input.look) ? input.look : 'none',
    brightness: range(input.brightness, -0.4, 0.4),
    contrast: range(input.contrast, -0.5, 0.5),
    saturation: range(input.saturation, -1, 1),
    warmth: range(input.warmth, -1, 1),
    sharpen: range(input.sharpen, 0, 1),
    coverMode: input.coverMode === 'frame' || input.coverMode === 'upload' ? input.coverMode : 'none',
    coverTime: Math.max(0, num(input.coverTime, 0)),
    coverUploadUrl: typeof input.coverUploadUrl === 'string' && /^https?:\/\//.test(input.coverUploadUrl) ? input.coverUploadUrl.slice(0, 600) : null,
    splits: (Array.isArray(input.splits) ? input.splits : [])
      .map((t) => num(t, NaN))
      .filter((t) => Number.isFinite(t) && t > 0)
      .map((t) => Math.round(t * 10) / 10)
      .sort((a, b) => a - b)
      .slice(0, MAX_SPLITS),
    cuts: (Array.isArray(input.cuts) ? input.cuts : [])
      .map((cut) => ({ start: Math.max(0, num(cut?.start, NaN)), end: num(cut?.end, NaN) }))
      .filter((cut) => Number.isFinite(cut.start) && Number.isFinite(cut.end) && cut.end - cut.start > 0.05)
      .map((cut) => ({ start: Math.round(cut.start * 10) / 10, end: Math.round(cut.end * 10) / 10 }))
      .sort((x, y) => x.start - y.start)
      .reduce<ClipRange[]>((merged, cut) => {
        const last = merged[merged.length - 1];
        if (last && cut.start <= last.end) last.end = Math.max(last.end, cut.end);
        else merged.push({ ...cut });
        return merged;
      }, [])
      .slice(0, MAX_CUTS),
    overlayUrl: typeof input.overlayUrl === 'string' && /^https?:\/\//.test(input.overlayUrl) ? input.overlayUrl.slice(0, 600) : null,
    overlayKind: input.overlayKind === 'video' || input.overlayKind === 'image' ? input.overlayKind : null,
    overlayX: clamp01(input.overlayX, 0.5),
    overlayY: clamp01(input.overlayY, 0.5),
    overlayWidth: Math.min(1, Math.max(MIN_OVERLAY_WIDTH, num(input.overlayWidth, 0.45))),
    overlayStart: Math.max(0, num(input.overlayStart, 0)),
    overlayEnd: input.overlayEnd == null ? null : Math.max(0, num(input.overlayEnd, 0)) || null,
  };
}
