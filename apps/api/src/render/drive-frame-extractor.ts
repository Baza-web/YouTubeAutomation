import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveFfmpegPath } from './ffmpeg-path.js';

const execFileAsync = promisify(execFile);

/**
 * Parses ffmpeg's own `-i <file>` stderr for duration — see
 * drive-clip-polish.ts's probeClip for the fuller version (also checks for
 * audio). Timeout bumped from 15s to 20s: seen in production on a real
 * Drive clip whose probe came back empty here (silently falling back to
 * filename-only captioning) even though polishDriveClip — running later in
 * the same ingest, same file, same ffmpeg binary, container already warm —
 * read/re-encoded it fine. Most likely a cold container's very first ffmpeg
 * exec being slow enough to miss the old 15s window. No retry: this ingest
 * loop already runs up to MAX_DRIVE_LIBRARY_INGEST_PER_SYNC times per
 * request (actions.ts) inside a bounded route time budget, so doubling
 * attempts here risked trading one rare miss for a worse one (timing out
 * the whole sync) — a single, somewhat longer timeout plus real logging
 * (so a genuine next failure is visible in Vercel logs instead of silent)
 * is the safer fix.
 */
async function probeDurationSeconds(ffmpegPath: string, filePath: string): Promise<number> {
  let stderr = '';
  try {
    await execFileAsync(ffmpegPath, ['-i', filePath], { timeout: 20_000 });
  } catch (err) {
    stderr = (err as { stderr?: string }).stderr ?? '';
  }
  const match = stderr.match(/Duration:\s*(\d+):(\d{2}):(\d{2})\.(\d{2})/);
  if (match) {
    return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) + Number(match[4]) / 100;
  }
  console.error(
    '[drive-frame-extractor] probe found no Duration in ffmpeg stderr',
    stderr.slice(0, 500) || '(empty stderr — likely a timeout or crashed exec)',
  );
  return 0;
}

/**
 * Pulls a handful of evenly-spaced JPEG stills from a Drive clip so the AI
 * caption writer can actually look at the footage instead of guessing from
 * the filename alone (ai-drive-caption-writer.ts sends these as image
 * content blocks). Best-effort: returns an empty array on any failure, and
 * the caption writer falls back to filename-only captioning in that case —
 * same "never fail ingestion over this" convention as every other render
 * step here.
 */
export async function extractPreviewFrames(clipBytes: Buffer, count = 3, opts: { width?: number; atSeconds?: number[] } = {}): Promise<Buffer[]> {
  let workDir: string | null = null;
  try {
    const ffmpegPath = await resolveFfmpegPath();
    workDir = await mkdtemp(join(tmpdir(), 'baza-frames-'));
    const inPath = join(workDir, 'in.mp4');
    await writeFile(inPath, clipBytes);

    const durationSeconds = await probeDurationSeconds(ffmpegPath, inPath);
    if (durationSeconds <= 0) return [];

    // Spread frames across the middle 80% of the clip (skip the very first/
    // last instants, which are sometimes a black flash or a hard cut) —
    // e.g. count=3 on a 10s clip grabs ~1.5s, 5s, 8.5s.
    // `atSeconds` asks for exact moments instead (the reach agent looks at the opening second).
    const moments = opts.atSeconds?.length
      ? opts.atSeconds.filter((at) => at >= 0)
      : Array.from({ length: count }, (_, i) => durationSeconds * (count === 1 ? 0.5 : 0.1 + (0.8 * i) / (count - 1)));
    const frames: Buffer[] = [];
    for (let i = 0; i < moments.length; i++) {
      const timestamp = Math.min(moments[i]!, Math.max(0, durationSeconds - 0.1));
      const framePath = join(workDir, `frame-${i}.jpg`);
      try {
        await execFileAsync(
          ffmpegPath,
          [
            '-y', '-ss', timestamp.toFixed(2), '-i', inPath, '-frames:v', '1',
            // A smaller still is plenty to tell what a clip is about, and costs a fraction to look at.
            ...(opts.width ? ['-vf', `scale=${opts.width}:-2`] : []),
            '-q:v', opts.width ? '5' : '3', framePath,
          ],
          { timeout: 15_000 },
        );
        frames.push(await readFile(framePath));
      } catch (err) {
        console.error('[drive-frame-extractor] failed to grab frame', i, err);
      }
    }
    return frames;
  } catch (err) {
    console.error('[drive-frame-extractor] extractPreviewFrames failed', err);
    return [];
  } finally {
    if (workDir) await rm(workDir, { recursive: true, force: true });
  }
}

let videoToolCheck: Promise<boolean> | null = null;

/**
 * Whether this machine can open video at all (the ffmpeg binary is present
 * and runs). Checked once per process. Lets a caller tell "this one clip
 * could not be opened" apart from "nothing can be opened here" — the niche
 * agent must never read the second as a verdict on a clip.
 */
export function canReadVideo(): Promise<boolean> {
  videoToolCheck ??= (async () => {
    try {
      const ffmpegPath = await resolveFfmpegPath();
      await execFileAsync(ffmpegPath, ['-version'], { timeout: 15_000 });
      return true;
    } catch (err) {
      console.error('[drive-frame-extractor] the video tool is not available here', err);
      return false;
    }
  })();
  return videoToolCheck;
}
