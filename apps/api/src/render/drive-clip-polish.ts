import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveFfmpegPath } from './ffmpeg-path.js';
import { resolveFontsDir, STYLE_CHORDS, DEFAULT_CHORD } from './ffmpeg-video-renderer.js';

const execFileAsync = promisify(execFile);
const FONTS_DIR = resolveFontsDir();
const WRAP_COLUMNS = 26;

// Polishing is a finishing pass on footage the user already shot, not a
// re-cut — but a long source clip still needs a ceiling so one oversized
// Drive file can't blow the route's time budget (re-encode time scales
// with duration, and this runs inside the same per-tick/per-sync loop as
// the AI caption-writer call). 48s matches FfmpegVideoRenderer's own
// MAX_TOTAL_SECONDS — already proven to encode comfortably inside this
// app's serverless time budgets. Trims from the end only if hit.
const MAX_DURATION_SECONDS = 48;
const HOOK_DISPLAY_SECONDS = 4;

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

/** One-card ASS file — just the hook overlay, shown near the top for the clip's opening seconds. */
function buildHookAss(hookOverlay: string): string {
  return `[Script Info]
ScriptType: v4.00+
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Hook,DejaVu Sans,46,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,4,0,8,50,50,100,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:00.00,0:00:0${HOOK_DISPLAY_SECONDS}.00,Hook,,0,0,0,,{\\fad(300,400)}${wordWrap(escapeAss(hookOverlay), WRAP_COLUMNS)}
`;
}

/** Parses ffmpeg's own `-i <file>` stderr for duration + whether an audio stream exists — no ffprobe binary bundled, so this reuses the one binary already shipped (ffmpeg-path.ts). */
async function probeClip(ffmpegPath: string, filePath: string): Promise<{ durationSeconds: number; hasAudio: boolean }> {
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
  return { durationSeconds, hasAudio };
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
 */
export async function polishDriveClip(
  clipBytes: Buffer,
  renderStyle: string | null,
  hookOverlay: string,
  addMusic: boolean,
  trim?: { startSeconds?: number; endSeconds?: number },
): Promise<PolishResult> {
  let workDir: string | null = null;
  try {
    const ffmpegPath = await resolveFfmpegPath();
    workDir = await mkdtemp(join(tmpdir(), 'baza-polish-'));
    const inPath = join(workDir, 'in.mp4');
    const assPath = join(workDir, 'hook.ass');
    const outPath = join(workDir, 'out.mp4');
    await writeFile(inPath, clipBytes);
    await writeFile(assPath, buildHookAss(hookOverlay), 'utf8');

    const { durationSeconds, hasAudio } = await probeClip(ffmpegPath, inPath);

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
          : MAX_DURATION_SECONDS;
    const totalSeconds = Math.min(availableSeconds, MAX_DURATION_SECONDS);
    const seekArgs = trimStart > 0 ? ['-ss', String(trimStart)] : [];

    const musicInputArgs: string[] = [];
    let audioFilter: string;
    if (addMusic) {
      const musicFadeOutStart = Math.max(0, totalSeconds - 2);
      const [f1, f2, f3] = (renderStyle && STYLE_CHORDS[renderStyle]) || DEFAULT_CHORD;
      musicInputArgs.push(
        '-f', 'lavfi', '-i', `sine=frequency=${f1}:duration=${totalSeconds}`,
        '-f', 'lavfi', '-i', `sine=frequency=${f2}:duration=${totalSeconds}`,
        '-f', 'lavfi', '-i', `sine=frequency=${f3}:duration=${totalSeconds}`,
      );
      const musicMix = `[1:a][2:a][3:a]amix=inputs=3:duration=longest:dropout_transition=0,volume=0.12,afade=t=in:d=1.5,afade=t=out:st=${musicFadeOutStart}:d=2[music]`;
      audioFilter = hasAudio
        ? `${musicMix};[0:a][music]amix=inputs=2:duration=first:dropout_transition=0:weights='1 1'[aout]`
        : `${musicMix.replace('[music]', '[aout]')}`;
    } else {
      // No music requested — original audio passes straight through the
      // same filter graph (or no audio output at all if the clip had none),
      // so the hook text is the only change.
      audioFilter = hasAudio ? `[0:a]anull[aout]` : '';
    }

    const outputMaps = ['-map', '[vout]', ...(audioFilter ? ['-map', '[aout]'] : [])];

    await execFileAsync(
      ffmpegPath,
      [
        '-y',
        ...seekArgs,
        '-i', inPath,
        ...musicInputArgs,
        '-filter_complex',
        `[0:v]subtitles=${assPath}:fontsdir=${FONTS_DIR}[vout]` + (audioFilter ? `;${audioFilter}` : ''),
        ...outputMaps,
        '-t', String(totalSeconds),
        '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
        ...(audioFilter ? ['-c:a', 'aac'] : []),
        '-movflags', '+faststart',
        outPath,
      ],
      { timeout: 100_000, maxBuffer: 1024 * 1024 * 16 },
    );

    return { bytes: await readFile(outPath), musicAdded: addMusic };
  } catch (err) {
    console.error('[drive-clip-polish] polishDriveClip failed, using original clip unmodified', err);
    return { bytes: clipBytes, musicAdded: false };
  } finally {
    if (workDir) await rm(workDir, { recursive: true, force: true });
  }
}
