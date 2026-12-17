import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveFfmpegPath } from './ffmpeg-path.js';
import { resolveFontsDir, STYLE_CHORDS, DEFAULT_CHORD } from './ffmpeg-video-renderer.js';
import { buildFramingFilter, FRAME_SIZES, isPlainFraming, type ClipFraming } from './clip-framing.js';
import { buildJoinFilter, buildOverlayFilter, keptParts, type ClipRange } from './clip-parts.js';
import { buildColorFilter, type ClipColor } from './color-grade.js';

const execFileAsync = promisify(execFile);
const FONTS_DIR = resolveFontsDir();

// Polishing is a finishing pass on footage the user already shot, not a
// re-cut — but a long source clip still needs a ceiling so one oversized
// Drive file can't blow the route's time budget (re-encode time scales
// with duration, and this runs inside the same per-tick/per-sync loop as
// the AI caption-writer call). 48s matches FfmpegVideoRenderer's own
// MAX_TOTAL_SECONDS — already proven to encode comfortably inside this
// app's serverless time budgets. Trims from the end only if hit.
const MAX_DURATION_SECONDS = 180;
/**
 * Automatic videos (Drive ingest, regenerate) stay at the old 48 s cap — they
 * run inside 180 s cron requests. Only the clip editor passes
 * options.maxSeconds up to MAX_DURATION_SECONDS.
 */
const AUTO_MAX_SECONDS = 48;

/**
 * Longer clips (up to 3 minutes since 2026-12-17) use a faster x264 preset so
 * the save fits in one server request. Measured on one CPU with a 64 s
 * 1080p iPhone clip: veryfast 121 s, superfast 93 s, ultrafast 68 s (colour
 * adds about 60 s on top). Exported for tests.
 */
export function encodePreset(seconds: number): 'veryfast' | 'superfast' | 'ultrafast' {
  if (seconds <= 50) return 'veryfast';
  if (seconds <= 110) return 'superfast';
  return 'ultrafast';
}

/** How long ffmpeg may run: about 4 s per second of video, never under 160 s, and inside the 800 s request limit. */
export function renderTimeoutMs(seconds: number): number {
  return Math.min(720_000, Math.max(160_000, Math.round(seconds * 4000)));
}
const HOOK_DISPLAY_SECONDS = 4;
// Output is capped at 1080 on the shorter side. Shorts, Reels and TikTok
// all deliver at 1080 anyway, and encode time scales with pixel count: a
// 2160x2160 source took ~100s to save from the editor in production —
// right at this file's own ffmpeg timeout — where the same clip at 1080
// is roughly a quarter of the work. Smaller sources are never upscaled.
const MAX_SHORT_SIDE = 1080;

function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 1;
}

function escapeAss(text: string): string {
  return text.replace(/\\/g, '/').replace(/[{}]/g, '');
}

function wordWrap(text: string, columns: number): string {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (next.length > columns && current) {
      lines.push(current);
      current = word;
    } else {
      current = next;
    }
  }
  if (current) lines.push(current);
  return lines.join('\\N');
}

export type TextPosition = 'top' | 'middle' | 'bottom';
export type TextSize = 's' | 'm' | 'l';

export interface OverlayPlacementInput {
  bytes: Buffer;
  extension: string;
  kind: 'video' | 'image';
  x: number;
  y: number;
  width: number;
  /** Seconds into the finished video. */
  start: number;
  /** null = until the end. */
  end: number | null;
}

export interface PolishOptions {
  /**
   * A real audio file (or a video — only its audio stream is used) to lay
   * under the clip instead of the procedural chord pad. Loops if it's
   * shorter than the clip; startSeconds skips into the song first.
   */
  music?: { bytes: Buffer; extension: string; volume?: number; startSeconds?: number };
  /** Longest video to make, seconds (default 48; the clip editor allows up to 180). */
  maxSeconds?: number;
  /** Parts taken out (split / delete), seconds into the ORIGINAL clip. */
  cuts?: ClipRange[];
  /** A second video or photo on top (picture in picture). */
  overlay?: OverlayPlacementInput;
  /** 0 mutes the clip's own sound, 1 leaves it unchanged. Default 1. */
  originalVolume?: number;
  /** Where/how the on-screen text sits. Defaults match the original hook card: top, medium, first 4 seconds. */
  text?: { position?: TextPosition; size?: TextSize; wholeClip?: boolean };
  /**
   * Zoom / move / reshape from the editor's Frame tool (clip-framing.ts).
   * Left out, or left at "original shape, whole clip, centred", the picture
   * is only scaled down as before.
   */
  framing?: ClipFraming;
  /** Colour tool settings (color-grade.ts). Applied to the finished frame, before any text, so text stays pure white. */
  color?: Partial<ClipColor>;
  /**
   * Throw on failure instead of quietly returning the unpolished original —
   * for the manual editor, where "saved, but your music isn't on it" would
   * be worse than an error the person can see and retry.
   */
  strict?: boolean;
}

const ASS_ALIGNMENT: Record<TextPosition, number> = { top: 8, middle: 5, bottom: 2 };
// Text is sized against the clip's own frame, not a fixed number: the ASS
// file declares PlayResX/Y as the real frame size, so one unit is one
// pixel. Font size is a fraction of the frame WIDTH and each size wraps at
// the column count that keeps a full line inside ~85% of that width
// (DejaVu Sans Bold averages ~0.65em per character). Without PlayRes,
// libass assumes a 384x288 canvas and scales by height — on a 1080x1920
// phone clip that made the old fixed "46" render ~300px tall and run off
// both edges of the frame.
const TEXT_SIZING: Record<TextSize, { widthFraction: number; wrapColumns: number }> = {
  s: { widthFraction: 0.042, wrapColumns: 30 },
  m: { widthFraction: 0.055, wrapColumns: 24 },
  l: { widthFraction: 0.07, wrapColumns: 18 },
};
// Vertical margin as a fraction of frame height. Bottom sits higher than
// top does low, to stay clear of the caption/buttons strip Reels, Shorts
// and TikTok all draw over the bottom of the video.
const MARGIN_V_FRACTION: Record<TextPosition, number> = { top: 0.08, middle: 0, bottom: 0.2 };

function assTime(seconds: number): string {
  const total = Math.max(0, seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  return `${h}:${String(m).padStart(2, '0')}:${sec.toFixed(2).padStart(5, '0')}`;
}

/** One-card ASS file — just the on-screen text, shown for the clip's opening seconds (or the whole clip). */
function buildHookAss(
  hookOverlay: string,
  text: PolishOptions['text'],
  totalSeconds: number,
  frame: { width: number; height: number },
): string {
  const position = text?.position ?? 'top';
  const alignment = ASS_ALIGNMENT[position];
  const sizing = TEXT_SIZING[text?.size ?? 'm'];
  // Shorter side, so a landscape clip gets the same text scale as a portrait one rather than one sized for its extra width.
  const fontSize = Math.round(Math.min(frame.width, frame.height) * sizing.widthFraction);
  const outline = Math.max(2, Math.round(fontSize * 0.09));
  const marginH = Math.round(frame.width * 0.05);
  const marginV = Math.round(frame.height * MARGIN_V_FRACTION[position]);
  const endSeconds = text?.wholeClip ? totalSeconds : Math.min(HOOK_DISPLAY_SECONDS, totalSeconds);
  return `[Script Info]
ScriptType: v4.00+
PlayResX: ${frame.width}
PlayResY: ${frame.height}
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Hook,DejaVu Sans,${fontSize},&H00FFFFFF,&H000000FF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,${outline},0,${alignment},${marginH},${marginH},${marginV},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:00.00,${assTime(endSeconds)},Hook,,0,0,0,,{\\fad(300,400)}${wordWrap(escapeAss(hookOverlay), sizing.wrapColumns)}
`;
}

interface ClipProbe {
  durationSeconds: number;
  hasAudio: boolean;
  /** Frame size as it will be DISPLAYED (after phone-rotation metadata), which is what the filter graph sees. */
  width: number;
  height: number;
}

/** Parses ffmpeg's own `-i <file>` stderr for duration, frame size + whether an audio stream exists — no ffprobe binary bundled, so this reuses the one binary already shipped (ffmpeg-path.ts). */
async function probeClip(ffmpegPath: string, filePath: string): Promise<ClipProbe> {
  let stderr = '';
  try {
    await execFileAsync(ffmpegPath, ['-i', filePath], { timeout: 15_000 });
  } catch (err) {
    stderr = (err as { stderr?: string }).stderr ?? '';
  }
  const match = stderr.match(/Duration:\s*(\d+):(\d{2}):(\d{2})\.(\d{2})/);
  const durationSeconds = match
    ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) + Number(match[4]) / 100
    : 0;
  const hasAudio = /Stream #\d+:\d+.*Audio:/.test(stderr);

  // Phone footage is very often stored sideways (e.g. 1920x1080) with a
  // rotation flag; ffmpeg auto-rotates it before any filter runs, so the
  // size the text is laid out against has to be swapped the same way.
  // Falls back to a 1080x1920 portrait frame if the line can't be read.
  const size = stderr.match(/Stream #\d+:\d+.*Video:.*?,\s*(\d{2,5})x(\d{2,5})[\s,\[]/);
  let width = size ? Number(size[1]) : 1080;
  let height = size ? Number(size[2]) : 1920;
  const rotation = stderr.match(/rotation of (-?\d+(?:\.\d+)?) degrees/) ?? stderr.match(/rotate\s*:\s*(-?\d+)/);
  if (rotation && Math.abs(Math.round(Number(rotation[1]))) % 180 === 90) [width, height] = [height, width];

  return { durationSeconds, hasAudio, width, height };
}

export interface PolishResult {
  bytes: Buffer;
  /** True only when the music bed was actually requested AND the ffmpeg pass succeeded — never inferred from output size. */
  musicAdded: boolean;
}

/**
 * Finishing pass for a brand's own real Drive footage (DriveLibraryIngestService
 * and the "Regenerate" action, actions.ts): burns in the AI caption writer's
 * short "POV: ..." hook line (libass `subtitles` filter, same as
 * FfmpegVideoRenderer's captions — no `drawtext`, which the bundled static
 * ffmpeg binary doesn't support), and — when addMusic is true — mixes in the
 * same procedural, royalty-free chord-pad music bed the AUTOMATED pipeline
 * already uses, under the clip's own original audio (not replacing it).
 * addMusic is a per-call choice (not auto-detected) because there's no
 * reliable way to tell "this clip already has its own produced soundtrack"
 * from the audio alone — the operator flags that themselves (brand-engine.tsx).
 *
 * Best-effort like every other render step here: any failure returns the
 * original, unmodified bytes rather than failing the whole ingestion — a
 * clip with no polish is still fine to approve/post, just plainer.
 *
 * trim (optional) cuts the clip to [startSeconds, endSeconds) of the
 * ORIGINAL file before anything else runs — hook timing, music fade and
 * MAX_DURATION_SECONDS all apply to the trimmed length, not the original.
 *
 * options (optional) is what the in-page clip editor (clip-editor.tsx)
 * drives: a real music file instead of the chord pad, separate volumes for
 * the music and the clip's own sound, and where the text sits. An empty
 * hookOverlay means no on-screen text at all. Automatic ingestion passes
 * none of this and behaves exactly as before.
 */
export async function polishDriveClip(
  clipBytes: Buffer,
  renderStyle: string | null,
  hookOverlay: string,
  addMusic: boolean,
  trim?: { startSeconds?: number; endSeconds?: number },
  options: PolishOptions = {},
): Promise<PolishResult> {
  let workDir: string | null = null;
  try {
    const ffmpegPath = await resolveFfmpegPath();
    workDir = await mkdtemp(join(tmpdir(), 'baza-polish-'));
    const inPath = join(workDir, 'in.mp4');
    const assPath = join(workDir, 'hook.ass');
    const outPath = join(workDir, 'out.mp4');
    await writeFile(inPath, clipBytes);

    const { durationSeconds, hasAudio, width, height } = await probeClip(ffmpegPath, inPath);

    // Trim is always relative to the pristine original clip (same "always
    // start fresh from rawAssetPath" rule Regenerate already follows) —
    // never to an already-trimmed/polished output, so re-trimming never
    // compounds. Invalid ranges (start past the clip's own length) are
    // ignored rather than rejected — best-effort, same as everything else
    // in this file.
    const rawStart = Math.max(0, trim?.startSeconds ?? 0);
    const trimStart = durationSeconds > 0 && rawStart >= durationSeconds ? 0 : rawStart;
    const trimEnd = trim?.endSeconds && trim.endSeconds > trimStart ? trim.endSeconds : null;
    const availableSeconds =
      trimEnd != null
        ? trimEnd - trimStart
        : durationSeconds > 0
          ? durationSeconds - trimStart
          : AUTO_MAX_SECONDS;
    const maxSeconds = Math.min(MAX_DURATION_SECONDS, Math.max(1, options.maxSeconds ?? AUTO_MAX_SECONDS));
    // Split / delete: keep only the parts not taken out, relative to the seek point.
    const parts = options.cuts?.length
      ? keptParts(trimStart, trimStart + availableSeconds, options.cuts).map((part) => ({
          start: part.start - trimStart,
          end: part.end - trimStart,
        }))
      : null;
    const joined = parts != null && !(parts.length === 1 && parts[0].start < 0.01 && parts[0].end > availableSeconds - 0.01);
    if (parts != null && parts.length === 0) throw new Error('Every part of the clip was deleted — nothing is left to save.');
    const keptSeconds = joined ? parts!.reduce((sum, part) => sum + (part.end - part.start), 0) : availableSeconds;
    const totalSeconds = Math.min(keptSeconds, maxSeconds);
    const seekArgs = trimStart > 0 ? ['-ss', String(trimStart)] : [];

    const shortSide = Math.min(width, height);
    const scale = shortSide > MAX_SHORT_SIDE ? MAX_SHORT_SIDE / shortSide : 1;
    // Even dimensions — libx264 with yuv420p rejects odd ones.
    const outWidth = Math.round((width * scale) / 2) * 2;
    const outHeight = Math.round((height * scale) / 2) * 2;
    const scaleFilter = scale < 1 ? `scale=${outWidth}:${outHeight},` : '';

    // The finished frame: the clip's own (scaled) shape, or a fixed canvas
    // when the Frame tool picked one.
    const framed = !isPlainFraming(options.framing);
    const canvas =
      framed && options.framing && options.framing.frame !== 'original'
        ? FRAME_SIZES[options.framing.frame]
        : { width: outWidth, height: outHeight };

    const hasText = hookOverlay.trim().length > 0;
    // Text is laid out against the frame it's drawn on — the finished one.
    if (hasText) {
      await writeFile(assPath, buildHookAss(hookOverlay, options.text, totalSeconds, canvas), 'utf8');
    }

    const originalVolume = clamp01(options.originalVolume ?? 1);
    const keepOriginal = hasAudio && originalVolume > 0;
    const musicFadeOutStart = Math.max(0, totalSeconds - 2);

    const musicInputArgs: string[] = [];
    let audioFilter: string;
    if (options.music) {
      // A real track from the account's music library. Decoded by ffmpeg
      // itself, so mp3/m4a/wav/ogg — or a video whose sound you want — all
      // work the same way. -stream_loop keeps a short track going for the
      // whole clip; atrim + -t on the output are what end it.
      const musicPath = join(workDir, `music.${options.music.extension.replace(/[^a-z0-9]/gi, '') || 'mp3'}`);
      await writeFile(musicPath, options.music.bytes);
      const musicStart = Math.max(0, options.music.startSeconds ?? 0);
      musicInputArgs.push(
        ...(musicStart > 0 ? ['-ss', String(musicStart)] : []),
        '-stream_loop', '-1',
        '-i', musicPath,
      );
      const musicVolume = clamp01(options.music.volume ?? 1);
      const musicChain = `[1:a]aresample=44100,aformat=channel_layouts=stereo,atrim=0:${totalSeconds},volume=${musicVolume},afade=t=in:d=0.3,afade=t=out:st=${musicFadeOutStart}:d=2`;
      // normalize=0 so each side plays at exactly the level the sliders
      // asked for (amix otherwise halves both); the limiter catches the
      // rare peak where the two add up past full scale.
      audioFilter = keepOriginal
        ? `${musicChain}[music];[0:a]aresample=44100,aformat=channel_layouts=stereo,volume=${originalVolume}[orig];[orig][music]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0,alimiter=limit=0.95[aout]`
        : `${musicChain}[aout]`;
    } else if (addMusic) {
      const [f1, f2, f3] = (renderStyle && STYLE_CHORDS[renderStyle]) || DEFAULT_CHORD;
      musicInputArgs.push(
        '-f', 'lavfi', '-i', `sine=frequency=${f1}:duration=${totalSeconds}`,
        '-f', 'lavfi', '-i', `sine=frequency=${f2}:duration=${totalSeconds}`,
        '-f', 'lavfi', '-i', `sine=frequency=${f3}:duration=${totalSeconds}`,
      );
      const musicMix = `[1:a][2:a][3:a]amix=inputs=3:duration=longest:dropout_transition=0,volume=0.12,afade=t=in:d=1.5,afade=t=out:st=${musicFadeOutStart}:d=2[music]`;
      audioFilter = keepOriginal
        ? `${musicMix};[0:a]volume=${originalVolume}[orig];[orig][music]amix=inputs=2:duration=first:dropout_transition=0:weights='1 1'[aout]`
        : `${musicMix.replace('[music]', '[aout]')}`;
    } else {
      // No music requested — original audio passes straight through the
      // same filter graph (or no audio output at all if the clip had none),
      // so the on-screen text is the only change. Muted keeps a silent
      // track rather than dropping audio entirely — some platforms treat a
      // file with no audio stream differently from a quiet one.
      audioFilter = hasAudio ? `[0:a]volume=${originalVolume}[aout]` : '';
    }

    const grade = buildColorFilter(options.color);
    // The colour work runs in RGB; this brings it back to what libx264 expects
    // before the text goes on (or straight to the encoder).
    const graded = grade ? `${grade}format=yuv420p,` : '';
    const textStep = hasText ? `subtitles=${assPath}:fontsdir=${FONTS_DIR}` : 'null';
    const baseChain = framed
      ? `${buildFramingFilter({ width, height }, canvas, options.framing!)};[framed]${graded}null[base]`
      : `[0:v]${scaleFilter}${graded}null[base]`;

    // Overlay (picture in picture): a second input after the music inputs,
    // placed on the finished frame under any text.
    const overlayInputArgs: string[] = [];
    let overlayChain = '';
    if (options.overlay) {
      const overlayPath = join(workDir, `overlay.${options.overlay.extension.replace(/[^a-z0-9]/gi, '') || 'bin'}`);
      await writeFile(overlayPath, options.overlay.bytes);
      const inputIndex = 1 + musicInputArgs.filter((arg) => arg === '-i').length;
      if (options.overlay.kind === 'image') overlayInputArgs.push('-loop', '1', '-t', String(totalSeconds));
      overlayInputArgs.push('-i', overlayPath);
      const start = Math.min(Math.max(0, options.overlay.start), Math.max(0, totalSeconds - 0.1));
      const end = options.overlay.end != null && options.overlay.end > start ? Math.min(options.overlay.end, totalSeconds) : totalSeconds;
      overlayChain = `;${buildOverlayFilter(inputIndex, { ...options.overlay, start, end }, canvas.width)}`;
    }
    let videoFilter = `${baseChain}${overlayChain};[${options.overlay ? 'based' : 'base'}]${textStep}[vout]`;

    if (joined) {
      const withAudio = hasAudio && audioFilter.includes('[0:a]');
      const join = buildJoinFilter(parts!, withAudio);
      videoFilter = `${join};${videoFilter.replace(/\[0:v\]/g, '[cv]')}`;
      if (withAudio) audioFilter = audioFilter.replace(/\[0:a\]/g, '[ca]');
    }
    const outputMaps = ['-map', '[vout]', ...(audioFilter ? ['-map', '[aout]'] : [])];

    await execFileAsync(
      ffmpegPath,
      [
        '-y',
        ...seekArgs,
        '-i', inPath,
        ...musicInputArgs,
        ...overlayInputArgs,
        '-filter_complex',
        videoFilter + (audioFilter ? `;${audioFilter}` : ''),
        ...outputMaps,
        '-t', String(totalSeconds),
        '-c:v', 'libx264', '-preset', encodePreset(totalSeconds), '-pix_fmt', 'yuv420p',
        ...(audioFilter ? ['-c:a', 'aac'] : []),
        '-movflags', '+faststart',
        outPath,
      ],
      { timeout: renderTimeoutMs(totalSeconds), maxBuffer: 1024 * 1024 * 16 },
    );

    return { bytes: await readFile(outPath), musicAdded: addMusic || !!options.music };
  } catch (err) {
    if (options.strict) throw err;
    console.error('[drive-clip-polish] polishDriveClip failed, using original clip unmodified', err);
    return { bytes: clipBytes, musicAdded: false };
  } finally {
    if (workDir) await rm(workDir, { recursive: true, force: true });
  }
}
