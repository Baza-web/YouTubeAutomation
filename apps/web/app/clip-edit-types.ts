/**
 * Shared between the in-page clip editor (clip-editor.tsx, client) and the
 * server actions that save its result (actions.ts). Kept free of any
 * server-only import so the client bundle can use it.
 */

export type ClipTextPosition = 'top' | 'middle' | 'bottom';
export type ClipTextSize = 's' | 'm' | 'l';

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
};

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
  };
}
