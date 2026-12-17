/**
 * Split / delete for the clip editor (apps/web/app/clip-edit-types.ts
 * ClipEdit.cuts). A cut is a stretch of the ORIGINAL clip the owner took out;
 * the render keeps everything else between the trim points and joins the
 * kept parts in order.
 */
export interface ClipRange {
  start: number;
  end: number;
}

/** Mirrors keptParts() in apps/web/app/clip-edit-types.ts — keep the two in step. */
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

const n = (value: number) => Number(value.toFixed(3));

/**
 * ffmpeg filter that cuts the (already seeked) input into the kept parts and
 * joins them: produces [cv] and, when withAudio, [ca]. Part times are
 * relative to the seek point.
 */
export function buildJoinFilter(parts: ClipRange[], withAudio: boolean): string {
  const steps: string[] = [];
  const inputs: string[] = [];
  parts.forEach((part, index) => {
    steps.push(`[0:v]trim=start=${n(part.start)}:end=${n(part.end)},setpts=PTS-STARTPTS[pv${index}]`);
    if (withAudio) steps.push(`[0:a]atrim=start=${n(part.start)}:end=${n(part.end)},asetpts=PTS-STARTPTS[pa${index}]`);
    inputs.push(withAudio ? `[pv${index}][pa${index}]` : `[pv${index}]`);
  });
  steps.push(`${inputs.join('')}concat=n=${parts.length}:v=1:a=${withAudio ? 1 : 0}[cv]${withAudio ? '[ca]' : ''}`);
  return steps.join(';');
}

export interface OverlayPlacement {
  kind: 'video' | 'image';
  /** Centre, as a fraction of the finished frame. */
  x: number;
  y: number;
  /** Width as a fraction of the finished frame's width. */
  width: number;
  /** Seconds into the finished video. */
  start: number;
  end: number;
}

/** Overlays input #inputIndex on [base] → [based]. Sound from an overlay video is not used. */
export function buildOverlayFilter(inputIndex: number, placement: OverlayPlacement, canvasWidth: number): string {
  const widthPx = Math.max(16, Math.round((placement.width * canvasWidth) / 2) * 2);
  const shift = placement.kind === 'video' ? `setpts=PTS-STARTPTS+${n(placement.start)}/TB,` : '';
  return (
    `[${inputIndex}:v]${shift}scale=${widthPx}:-2,format=yuva420p[ovl];` +
    `[base][ovl]overlay=x=${n(placement.x)}*W-w/2:y=${n(placement.y)}*H-h/2:` +
    `enable='between(t,${n(placement.start)},${n(placement.end)})':eof_action=pass[based]`
  );
}
