import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveFfmpegPath } from './ffmpeg-path.js';

const execFileAsync = promisify(execFile);

/**
 * Human Studio photos (owner's request, 2026-12-16): a product photo in a
 * Drive folder is offered for review next to the videos. Shorts, Reels and
 * Stories need a video, so a photo is turned into a short moving clip
 * first — the photo whole and sharp in the middle of a tall 9:16 frame, the
 * same photo blurred and darkened behind it to fill the edges, and a slow
 * push-in so it does not sit still. It gets a silent sound track, so music
 * can be laid under it in the clip editor like any other clip. From there
 * on it is treated exactly like a video from Drive (caption, hook text,
 * review, platforms). The photo in Drive is only read, never changed.
 */

/** Drive file types a photo can be (what the bundled ffmpeg can read; iPhone HEIC is not one of them). */
export const PHOTO_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
/** Drive search for those photos. */
export const PHOTO_Q = `(${PHOTO_MIME_TYPES.map((type) => `mimeType = '${type}'`).join(' or ')})`;

export const PHOTO_CLIP_SECONDS = 7;
const WIDTH = 1080;
const HEIGHT = 1920;
/** The composed still is made larger than the frame, so the push-in scales it down (sharp) rather than up (soft). */
const WORK_SCALE = 1.25;
/** How far the push-in goes over the whole clip: 6% closer at the end. */
const ZOOM = 0.06;
const FPS = 30;
const TIMEOUT_MS = 90_000;

/** True when the bytes are a JPEG, PNG or WebP picture (checked by content, not by name). */
export function looksLikePhoto(bytes: Buffer): boolean {
  if (bytes.length < 12) return false;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return true; // JPEG
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return true; // PNG
  return bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'; // WebP
}

export function isPhotoMimeType(mimeType: string | null | undefined): boolean {
  return !!mimeType && (PHOTO_MIME_TYPES as readonly string[]).includes(mimeType.toLowerCase());
}

/** The ffmpeg filter that builds the moving 9:16 clip from one picture. Exported for the test. */
export function photoClipFilter(seconds = PHOTO_CLIP_SECONDS): string {
  const w = Math.round(WIDTH * WORK_SCALE);
  const h = Math.round(HEIGHT * WORK_SCALE);
  return [
    // One still: the blurred, darkened fill behind, the whole photo on top.
    `[0:v]scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},boxblur=40:2,eq=brightness=-0.12:saturation=0.85[bg]`,
    `[0:v]scale=${w}:${h}:force_original_aspect_ratio=decrease[fg]`,
    `[bg][fg]overlay=(W-w)/2:(H-h)/2,format=yuv420p,setsar=1[still]`,
    // The slow push-in: shrink from 1.25x to just above the frame, keep the middle.
    `[still]loop=loop=-1:size=1,fps=${FPS},trim=duration=${seconds},` +
      `scale=w='trunc(${WIDTH}*(1+${ZOOM}*t/${seconds})/2)*2':h=-2:eval=frame,` +
      `crop=${WIDTH}:${HEIGHT}:(iw-${WIDTH})/2:(ih-${HEIGHT})/2,setsar=1,format=yuv420p[v]`,
  ].join(';');
}

/**
 * Turns a photo into a short silent 9:16 MP4. Returns null when ffmpeg
 * cannot read it, so the caller can pass it over like a failed download.
 */
export async function photoToClip(photo: Buffer, seconds = PHOTO_CLIP_SECONDS): Promise<Buffer | null> {
  const dir = await mkdtemp(join(tmpdir(), 'baza-photo-'));
  try {
    const inPath = join(dir, 'photo');
    const outPath = join(dir, 'clip.mp4');
    await writeFile(inPath, photo);
    const ffmpegPath = await resolveFfmpegPath();
    await execFileAsync(
      ffmpegPath,
      [
        '-hide_banner',
        '-loglevel', 'error',
        '-y',
        '-i', inPath,
        '-f', 'lavfi',
        '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100',
        '-filter_complex', photoClipFilter(seconds),
        '-map', '[v]',
        '-map', '1:a',
        '-t', String(seconds),
        '-c:v', 'libx264',
        '-preset', 'veryfast',
        '-crf', '20',
        '-pix_fmt', 'yuv420p',
        '-r', String(FPS),
        '-c:a', 'aac',
        '-b:a', '96k',
        '-shortest',
        '-movflags', '+faststart',
        outPath,
      ],
      { timeout: TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 },
    );
    const clip = await readFile(outPath);
    return clip.length > 0 ? clip : null;
  } catch (err) {
    console.error('[photo-to-clip] could not turn the photo into a clip', err instanceof Error ? err.message : err);
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
