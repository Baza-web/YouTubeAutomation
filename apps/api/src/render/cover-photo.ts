import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const execFileAsync = promisify(execFile);

/**
 * Cover photos for videos (the picture people see on a Reel or post before
 * they tap play). Two ways to get one, both ending as a JPEG no longer than
 * 1920px on its long side and under 2 MB — inside every platform's limit
 * (YouTube's is the tightest at 2 MB):
 *   - a moment from the finished video (so it has the same size, framing
 *     and colour as what is posted, text included), or
 *   - a picture the owner uploaded.
 */

const MAX_COVER_BYTES = 2 * 1024 * 1024;

async function toJpeg(ffmpegPath: string, inputArgs: string[], workDir: string): Promise<Buffer> {
  // Start at high quality and step down if a very detailed picture is still over 2 MB.
  for (const quality of [2, 4, 7]) {
    const outPath = join(workDir, `cover-q${quality}.jpg`);
    await execFileAsync(
      ffmpegPath,
      [
        '-y', '-v', 'error',
        ...inputArgs,
        '-frames:v', '1',
        '-vf', "scale='if(gt(iw,ih),min(1920,iw),-2)':'if(gt(iw,ih),-2,min(1920,ih))',format=yuvj420p",
        '-q:v', String(quality),
        outPath,
      ],
      { timeout: 60_000, maxBuffer: 1024 * 1024 * 8 },
    );
    const bytes = await readFile(outPath);
    if (bytes.length <= MAX_COVER_BYTES) return bytes;
  }
  throw new Error('The cover picture is too detailed to fit in 2 MB.');
}

/** One frame of a video, `seconds` in, as a cover JPEG. */
export async function coverFromVideo(ffmpegPath: string, videoBytes: Buffer, seconds: number): Promise<Buffer> {
  const workDir = await mkdtemp(join(tmpdir(), 'baza-cover-'));
  try {
    const inPath = join(workDir, 'video.mp4');
    await writeFile(inPath, videoBytes);
    const at = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
    return await toJpeg(ffmpegPath, ['-ss', at.toFixed(3), '-i', inPath], workDir);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

/** An uploaded picture (JPEG, PNG or WebP) turned into a cover JPEG. */
export async function coverFromImage(ffmpegPath: string, imageBytes: Buffer): Promise<Buffer> {
  const workDir = await mkdtemp(join(tmpdir(), 'baza-cover-'));
  try {
    const inPath = join(workDir, 'upload.img');
    await writeFile(inPath, imageBytes);
    return await toJpeg(ffmpegPath, ['-i', inPath], workDir);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

/**
 * Stores a cover JPEG next to the videos (public Blob file — the platforms
 * fetch it by address). Without Blob storage (local runs) it goes to the
 * OS temp folder, the same fallback the videos use.
 */
export async function uploadCoverPhoto(brandSlug: string, name: string, bytes: Buffer): Promise<string> {
  if (process.env.BLOB_READ_WRITE_TOKEN) {
    const { put } = await import('@vercel/blob');
    const blob = await put(`covers/${brandSlug}/${name}.jpg`, bytes, {
      access: 'public',
      contentType: 'image/jpeg',
      addRandomSuffix: false,
      allowOverwrite: true,
    });
    return blob.url;
  }
  const dir = join(tmpdir(), 'baza-output', brandSlug);
  const { mkdir } = await import('node:fs/promises');
  await mkdir(dir, { recursive: true });
  const path = join(dir, `${name}.jpg`);
  await writeFile(path, bytes);
  return path;
}
