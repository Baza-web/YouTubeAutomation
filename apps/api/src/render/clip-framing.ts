/**
 * Zoom, move and reshape for the clip editor's Frame tool (CapCut-style):
 * the clip is placed on a canvas — its own shape, or a fixed 9:16 / 4:5 /
 * 1:1 — at a chosen zoom and position, with a blurred copy of itself or
 * plain black wherever it doesn't reach.
 *
 * The sum here must match videoBoxInFrame in apps/web/app/clip-edit-types.ts
 * (what the editor's live preview draws). If one changes, change both.
 */

export type FrameShape = 'original' | '9:16' | '4:5' | '1:1';
export type FrameBackground = 'blur' | 'black';

export interface ClipFraming {
  frame: FrameShape;
  /** 1 = the whole clip just fits inside the canvas. */
  zoom: number;
  /** Clip centre's distance from the canvas centre, as a fraction of the canvas width / height. */
  offsetX: number;
  offsetY: number;
  background: FrameBackground;
}

/** Finished size of each fixed shape: 1080 wide, like Shorts, Reels and TikTok. */
export const FRAME_SIZES: Record<Exclude<FrameShape, 'original'>, { width: number; height: number }> = {
  '9:16': { width: 1080, height: 1920 },
  '4:5': { width: 1080, height: 1350 },
  '1:1': { width: 1080, height: 1080 },
};

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 5;

function finite(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

/** True when nothing about the picture changes — the caller keeps its plain, faster filter. */
export function isPlainFraming(framing: ClipFraming | undefined): boolean {
  return (
    !framing ||
    (framing.frame === 'original' &&
      Math.abs(finite(framing.zoom, 1) - 1) < 0.001 &&
      Math.abs(finite(framing.offsetX, 0)) < 0.0005 &&
      Math.abs(finite(framing.offsetY, 0)) < 0.0005)
  );
}

/** Where the clip lands on the canvas (pixels; may run past the canvas edges when zoomed in). */
export function layoutClipInFrame(
  source: { width: number; height: number },
  canvas: { width: number; height: number },
  framing: Pick<ClipFraming, 'zoom' | 'offsetX' | 'offsetY'>,
): { left: number; top: number; width: number; height: number } {
  const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, finite(framing.zoom, 1)));
  const offsetX = Math.min(1, Math.max(-1, finite(framing.offsetX, 0)));
  const offsetY = Math.min(1, Math.max(-1, finite(framing.offsetY, 0)));
  const fit = Math.min(canvas.width / source.width, canvas.height / source.height);
  const width = source.width * fit * zoom;
  const height = source.height * fit * zoom;
  return {
    width,
    height,
    left: canvas.width / 2 + offsetX * canvas.width - width / 2,
    top: canvas.height / 2 + offsetY * canvas.height - height / 2,
  };
}

function even(value: number): number {
  return Math.max(2, Math.round(value / 2) * 2);
}

/**
 * The ffmpeg video filter chain (input [0:v], output [framed]) that places
 * the clip on the canvas. Only the part of the clip that is actually seen is
 * cropped out and scaled — zooming in on a 4K clip never builds a giant
 * frame. The background is a small, blurred, darkened copy of the clip
 * stretched to cover the canvas, or black; it is left out entirely when the
 * clip covers the whole canvas.
 */
export function buildFramingFilter(
  source: { width: number; height: number },
  canvas: { width: number; height: number },
  framing: ClipFraming,
): string {
  const box = layoutClipInFrame(source, canvas, framing);
  const scale = box.width / source.width;

  // The part of the canvas the clip covers, clamped to the canvas; at least
  // a sliver so the filter graph stays valid even if it's pushed to an edge.
  const visLeft = Math.min(canvas.width - 2, Math.max(0, box.left));
  const visTop = Math.min(canvas.height - 2, Math.max(0, box.top));
  const visRight = Math.max(visLeft + 2, Math.min(canvas.width, box.left + box.width));
  const visBottom = Math.max(visTop + 2, Math.min(canvas.height, box.top + box.height));

  // The matching rectangle of the source clip.
  const cropX = Math.max(0, Math.floor((visLeft - box.left) / scale));
  const cropY = Math.max(0, Math.floor((visTop - box.top) / scale));
  const cropW = Math.max(2, Math.min(source.width - cropX, Math.round((visRight - visLeft) / scale)));
  const cropH = Math.max(2, Math.min(source.height - cropY, Math.round((visBottom - visTop) / scale)));

  const pieceW = Math.min(even(visRight - visLeft), even(canvas.width));
  const pieceH = Math.min(even(visBottom - visTop), even(canvas.height));
  const x = Math.round(visLeft);
  const y = Math.round(visTop);
  const piece = `crop=${cropW}:${cropH}:${cropX}:${cropY},scale=${pieceW}:${pieceH},setsar=1`;

  const covers = box.left <= 0.5 && box.top <= 0.5 && box.left + box.width >= canvas.width - 0.5 && box.top + box.height >= canvas.height - 0.5;
  if (covers) {
    return `[0:v]crop=${cropW}:${cropH}:${cropX}:${cropY},scale=${canvas.width}:${canvas.height},setsar=1[framed]`;
  }

  // Background worked out at a quarter size (cheap), then stretched up.
  const smallW = even(canvas.width / 4);
  const smallH = even(canvas.height / 4);
  const background =
    framing.background === 'black'
      ? `scale=${smallW}:${smallH},setsar=1,drawbox=x=0:y=0:w=iw:h=ih:color=black:t=fill,scale=${canvas.width}:${canvas.height}`
      : `scale=${smallW}:${smallH}:force_original_aspect_ratio=increase,crop=${smallW}:${smallH},boxblur=12:2,eq=brightness=-0.08,scale=${canvas.width}:${canvas.height}`;

  return `[0:v]split=2[fbg][ffg];[fbg]${background},setsar=1[fbgout];[ffg]${piece}[ffgout];[fbgout][ffgout]overlay=${x}:${y}[framed]`;
}
