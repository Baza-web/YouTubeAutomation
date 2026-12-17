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
};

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
export const MAX_CLIP_SECONDS = 48;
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
  };
}
