import { execFile } from 'node:child_process';
import { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { resolveFfmpegPath } from './ffmpeg-path.js';
import {
  DEFAULT_CHORD,
  OUTRO_PAD_SECONDS,
  STYLE_CHORDS,
  STYLE_COLORS,
  brandColor,
  darken,
  parseBeats,
  synthesizeWithinBudget,
} from './ffmpeg-video-renderer.js';
import { buildMotionComposition, type MotionCard, type MotionTheme, type MotionTiming } from './motion-composition.js';

/**
 * Free "motion" version of an AI Studio video, rendered with HyperFrames
 * (heygen-com/hyperframes, Apache-2.0): the same script, voice-over and
 * music bed as the normal render, but the picture is an animated HTML page
 * (motion-composition.ts) captured frame by frame in headless Chrome.
 *
 * No paid service is involved. Chrome comes from @sparticuz/chromium-min,
 * which downloads a serverless Chromium build (~66 MB, MIT) into /tmp on a
 * cold start instead of shipping it inside the function; set
 * HYPERFRAMES_BROWSER_PATH to use a local Chrome instead (local runs).
 *
 * The page is rendered with HyperFrames' page-network block on, so the
 * composition can only load its own files.
 */

const execFileAsync = promisify(execFile);
const MODULE_DIR = dirname(fileURLToPath(import.meta.url));

const DEFAULT_CHROMIUM_PACK_URL =
  'https://github.com/Sparticuz/chromium/releases/download/v158.0.1/chromium-v158.0.1-pack.x64.tar';

/** Leave room inside a 300 s function for voice, download, mux and upload. */
const RENDER_TIMEOUT_MS = 220_000;

export function resolveMotionFontsDir(): string {
  const candidates = [
    join(process.cwd(), '..', 'api', 'assets', 'motion-fonts'),
    join(MODULE_DIR, '..', '..', 'assets', 'motion-fonts'),
    join(process.cwd(), 'apps', 'api', 'assets', 'motion-fonts'),
  ];
  return candidates.find((dir) => existsSync(dir)) ?? candidates[0];
}

/**
 * HyperFrames checks every finished file with ffprobe, which Vercel's
 * machines do not have and ffmpeg-static does not include, so a static
 * ffprobe build ships with this route (@ffprobe-installer/linux-x64, run
 * as its own program like ffmpeg-static). Elsewhere a system ffprobe on
 * PATH is used.
 */
export async function resolveFfprobePath(): Promise<string | null> {
  const candidates: string[] = [];
  for (const base of [join(process.cwd(), 'noop.js'), join(MODULE_DIR, 'noop.js')]) {
    try {
      candidates.push(join(dirname(createRequire(base).resolve('@ffprobe-installer/linux-x64/package.json')), 'ffprobe'));
    } catch {
      // not installed for this platform
    }
  }
  candidates.push(join(process.cwd(), '..', '..', 'node_modules', '@ffprobe-installer', 'linux-x64', 'ffprobe'));
  const found = candidates.find((path) => existsSync(path));
  if (!found) return null;
  try {
    // Serverless packaging can drop the executable bit (see ffmpeg-path.ts).
    await chmod(found, 0o755);
  } catch {
    // read-only mount: the spawn reports the real problem
  }
  return found;
}

export async function resolveMotionChromePath(): Promise<string> {
  const local = process.env.HYPERFRAMES_BROWSER_PATH?.trim();
  if (local) return local;
  const mod = (await import('@sparticuz/chromium-min')) as unknown as {
    default: { executablePath(input?: string): Promise<string> };
  };
  return mod.default.executablePath(process.env.MOTION_CHROMIUM_PACK_URL?.trim() || DEFAULT_CHROMIUM_PACK_URL);
}

/** Which look a brand gets by default: the jewellery skill pack gets cream and gold. */
export function defaultMotionTheme(renderStyle: string | null | undefined): MotionTheme {
  return renderStyle === 'elegant-jewel' ? 'elegant' : 'bold';
}

function toCssHex(color: string): string {
  return `#${color.replace(/^0x/i, '')}`;
}

export interface MotionAudio {
  voiceWav: Buffer;
  chords: [number, number, number];
}

/**
 * Renders one composition page to an mp4 (silent, or with the voice and
 * music bed mixed in when `audio` is given). Returns the file's bytes.
 */
export async function renderMotionComposition(
  html: string,
  totalSeconds: number,
  audio?: MotionAudio,
): Promise<{ bytes: Buffer; renderMs: number }> {
  const workDir = await mkdtemp(join(tmpdir(), 'baza-motion-'));
  try {
    const projectDir = join(workDir, 'project');
    const assetsDir = join(projectDir, 'assets');
    await mkdir(assetsDir, { recursive: true });
    await writeFile(join(projectDir, 'index.html'), html, 'utf8');
    const fontsDir = resolveMotionFontsDir();
    for (const name of await readdir(fontsDir)) {
      if (name.endsWith('.woff2')) await copyFile(join(fontsDir, name), join(assetsDir, name));
    }

    const ffmpegPath = await resolveFfmpegPath();
    process.env.HYPERFRAMES_FFMPEG_PATH = ffmpegPath;
    const ffprobePath = await resolveFfprobePath();
    if (ffprobePath) process.env.HYPERFRAMES_FFPROBE_PATH = ffprobePath;
    process.env.PRODUCER_RESTRICT_PAGE_NETWORK = 'true';
    process.env.HYPERFRAMES_TELEMETRY_DISABLED = '1';
    process.env.DO_NOT_TRACK = '1';

    const chromePath = await resolveMotionChromePath();
    // HyperFrames' browser launcher reads the Chrome to use from this
    // variable (as its own AWS Lambda handler sets it); a chromePath in the
    // render job's config does not reach the launcher.
    process.env.PRODUCER_HEADLESS_SHELL_PATH = chromePath;
    const { createRenderJob, executeRenderJob } = await import('@hyperframes/producer');
    const silentPath = join(workDir, 'silent.mp4');
    const started = Date.now();
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), RENDER_TIMEOUT_MS);
    try {
      // "draft" picks a faster x264 preset; for flat motion graphics the
      // file is the same size and looks the same, and it renders about a
      // quarter faster on a single CPU.
      const job = createRenderJob({ fps: 30, quality: 'draft', format: 'mp4', chromePath } as Parameters<
        typeof createRenderJob
      >[0]);
      await executeRenderJob(job, projectDir, silentPath, undefined, abort.signal);
    } finally {
      clearTimeout(timer);
    }
    const renderMs = Date.now() - started;

    if (!audio) return { bytes: await readFile(silentPath), renderMs };

    const voicePath = join(workDir, 'voice.wav');
    const outPath = join(workDir, 'out.mp4');
    await writeFile(voicePath, audio.voiceWav);
    const [f1, f2, f3] = audio.chords;
    const fadeOut = Math.max(0, totalSeconds - 2);
    await execFileAsync(
      ffmpegPath,
      [
        '-y',
        '-i', silentPath,
        '-i', voicePath,
        '-f', 'lavfi', '-i', `sine=frequency=${f1}:duration=${totalSeconds}`,
        '-f', 'lavfi', '-i', `sine=frequency=${f2}:duration=${totalSeconds}`,
        '-f', 'lavfi', '-i', `sine=frequency=${f3}:duration=${totalSeconds}`,
        '-filter_complex',
        `[2:a][3:a][4:a]amix=inputs=3:duration=longest:dropout_transition=0,volume=0.12,afade=t=in:d=1.5,afade=t=out:st=${fadeOut}:d=2[music];` +
          `[1:a][music]amix=inputs=2:duration=longest:dropout_transition=0:weights='1 1'[aout]`,
        '-map', '0:v', '-map', '[aout]',
        '-t', String(totalSeconds),
        '-c:v', 'copy',
        '-c:a', 'aac', '-movflags', '+faststart',
        outPath,
      ],
      { timeout: 60_000, maxBuffer: 1024 * 1024 * 16 },
    );
    return { bytes: await readFile(outPath), renderMs };
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

export interface MotionVideoInput {
  scriptText: string;
  brandSlug: string;
  contentItemId: string;
  renderStyle: string | null;
  theme?: MotionTheme;
}

export interface MotionVideoResult {
  assetPath: string;
  seconds: number;
  renderMs: number;
  theme: MotionTheme;
}

/**
 * The whole motion version for one content item: voice-over (same voice and
 * length budget as the normal render), composition, render, sound mix, and
 * upload to Vercel Blob next to the normal render as `<id>-motion-<time>.mp4`.
 * Never touches the database; the caller decides what to do with the file.
 */
export async function renderMotionVideo(input: MotionVideoInput): Promise<MotionVideoResult> {
  const { cards, track } = await synthesizeWithinBudget(parseBeats(input.scriptText));
  const totalSeconds = Math.ceil(track.totalSeconds + OUTRO_PAD_SECONDS);
  const theme = input.theme ?? defaultMotionTheme(input.renderStyle);
  const primary = (input.renderStyle && STYLE_COLORS[input.renderStyle]) || brandColor(input.brandSlug);
  const html = buildMotionComposition({
    cards: cards as MotionCard[],
    timings: track.timings as MotionTiming[],
    totalSeconds,
    handle: input.brandSlug,
    primary: toCssHex(primary),
    secondary: toCssHex(darken(primary, 0.35)),
    theme,
  });
  const chords = (input.renderStyle && STYLE_CHORDS[input.renderStyle]) || DEFAULT_CHORD;
  const { bytes, renderMs } = await renderMotionComposition(html, totalSeconds, { voiceWav: track.wav, chords });

  // A new name each time (never a query string: Instagram and Facebook are
  // handed this URL as is), so a re-made motion version is never served
  // from a stale cache. The normal render keeps `<id>.mp4` next to it.
  const name = `${input.contentItemId}-motion-${Date.now()}.mp4`;
  if (process.env.BLOB_READ_WRITE_TOKEN) {
    const { put } = await import('@vercel/blob');
    const blob = await put(`renders/${input.brandSlug}/${name}`, bytes, {
      access: 'public',
      contentType: 'video/mp4',
      addRandomSuffix: false,
    });
    return { assetPath: blob.url, seconds: totalSeconds, renderMs, theme };
  }
  const assetPath = join(tmpdir(), 'baza-output', input.brandSlug, name);
  await mkdir(dirname(assetPath), { recursive: true });
  await writeFile(assetPath, bytes);
  return { assetPath, seconds: totalSeconds, renderMs, theme };
}

/**
 * A short sample render with made-up text and no voice: used by the
 * owner-only check on /api/motion-video to prove Chrome and HyperFrames
 * work on the server, without touching any real video or the database.
 */
export async function renderMotionSample(theme: MotionTheme = 'elegant'): Promise<{ bytes: Buffer; renderMs: number }> {
  const cards: MotionCard[] = [
    { kind: 'hook', text: 'Motion videos are working' },
    { kind: 'caption', text: 'Rendered on the server with HyperFrames, free.' },
    { kind: 'cta', text: 'Check passed' },
  ];
  const timings: MotionTiming[] = [
    { start: 0, end: 1.6 },
    { start: 1.8, end: 3.8 },
    { start: 4, end: 5 },
  ];
  const html = buildMotionComposition({
    cards,
    timings,
    totalSeconds: 6,
    handle: 'motion-check',
    primary: '#6B46C1',
    secondary: '#251842',
    theme,
  });
  return renderMotionComposition(html, 6);
}
