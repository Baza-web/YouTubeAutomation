import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { VideoRenderer } from './renderer.interface.js';
import { synthesizeVoiceTrack, type CardTiming } from './speech.js';
import { fetchStockFootageSet, footageQueries } from './pixabay-footage.js';
import { generateAiBackgroundImage } from './gemini-image-background.js';
import { resolveFfmpegPath } from './ffmpeg-path.js';

const execFileAsync = promisify(execFile);
const MODULE_DIR = dirname(fileURLToPath(import.meta.url));

/**
 * `import.meta.url`-based resolution (MODULE_DIR) is correct when this
 * file runs from its real source location (plain tsx/CLI use), but on
 * Vercel it bakes in the *build container's* absolute path
 * (`/vercel/path0/...`), which doesn't exist at runtime — the deployed
 * function's real root is `/var/task/...`. `process.cwd()` reliably
 * reflects the real runtime root there instead (confirmed by directly
 * listing candidate directories in production), so it's tried first;
 * MODULE_DIR stays as a fallback for the plain-source case.
 */
export function resolveFontsDir(): string {
  const candidates = [
    join(process.cwd(), '..', 'api', 'assets', 'fonts'),
    join(MODULE_DIR, '..', '..', 'assets', 'fonts'),
    join(process.cwd(), 'apps', 'api', 'assets', 'fonts'),
  ];
  return candidates.find((dir) => existsSync(dir)) ?? candidates[0];
}
const FONTS_DIR = resolveFontsDir();

const WIDTH = 720;
const HEIGHT = 1280;
const FPS = 30;
// Real speech, not a word-count guess, now sets each card's and the whole
// reel's length — this is a budget to keep the final video short-form,
// not an estimate; cards get dropped (see synthesizeWithinBudget) if the
// real voiceover runs long.
const MAX_TOTAL_SECONDS = 48;
export const OUTRO_PAD_SECONDS = 1.2;
const WRAP_COLUMNS = 22;
/** Longest stretch one stock clip stays on screen before the picture changes. */
const MAX_SEGMENT_SECONDS = 5;
const MIN_SEGMENT_SECONDS = 0.8;

// A small fixed palette, picked per brand from a hash of its slug so the
// same brand always renders in the same color but different brands don't
// all look identical. Saturated, legible-with-white-text, kids-safe tones.
const PALETTE = ['0x2B6CB0', '0xB83280', '0x2F855A', '0xC05621', '0x6B46C1', '0x2C7A7B'];

// A skill pack's renderStyle (see skills/skill-packs.ts) picks a fixed,
// on-brand color instead of the slug-hash fallback — so choosing a skill
// pack visibly changes the rendered reel, not just the written tone.
export const STYLE_COLORS: Record<string, string> = {
  'kids-bright': '0xC05621',
  'elegant-jewel': '0x6B46C1',
  'comedy-pop': '0xB83280',
  'finance-trust': '0x2B6CB0',
  'fitness-energy': '0x2F855A',
  'cozy-recipe': '0x2C7A7B',
  'lifestyle-warm': '0xC87F3C',
};

// Three-note chord beds (Hz) for the procedural, royalty-free music bed —
// picked per skill pack so the background music's mood roughly matches
// the brand's tone (bright major triad vs. a mellower one) without
// needing any sourced/licensed audio file.
export const STYLE_CHORDS: Record<string, [number, number, number]> = {
  'kids-bright': [261.63, 329.63, 392.0], // C major — bright, playful
  'elegant-jewel': [220.0, 277.18, 329.63], // A minor-ish, mellow
  'comedy-pop': [293.66, 369.99, 440.0], // D major, upbeat
  'finance-trust': [196.0, 246.94, 293.66], // G major, steady
  'fitness-energy': [329.63, 415.3, 493.88], // E major, energetic
  'cozy-recipe': [174.61, 220.0, 261.63], // F major, warm
  'lifestyle-warm': [207.65, 261.63, 311.13], // G#/Ab major-ish, warm and easy
};
export const DEFAULT_CHORD: [number, number, number] = [220.0, 277.18, 329.63];

export function darken(colorHex: string, factor: number): string {
  const hex = colorHex.replace(/^0x/, '');
  const channel = (start: number) => Math.round(parseInt(hex.slice(start, start + 2), 16) * factor);
  const toHex = (n: number) => Math.max(0, Math.min(255, n)).toString(16).padStart(2, '0');
  return `0x${toHex(channel(0))}${toHex(channel(2))}${toHex(channel(4))}`;
}

export interface Card {
  text: string;
  kind: 'hook' | 'caption' | 'cta';
}

const BEAT_PATTERN = /^(HOOK|SETUP|TURN|ENDING|CTA)\s*(?:\([^)]*\))?\s*:\s*(.+)$/i;

export function parseBeats(scriptText: string): Card[] {
  const cards: Card[] = [];
  for (const rawLine of scriptText.split('\n')) {
    const match = BEAT_PATTERN.exec(rawLine.trim());
    if (!match) continue;
    const beat = match[1].toUpperCase();
    const text = match[2].trim();
    if (!text) continue;
    cards.push({ text, kind: beat === 'HOOK' ? 'hook' : beat === 'CTA' ? 'cta' : 'caption' });
  }
  if (cards.length > 0) return cards;

  // Fallback: no recognizable beat sheet (e.g. a freeform script) — split
  // into sentence-ish chunks instead of failing the render.
  return scriptText
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 8)
    .map((text, i, arr) => ({ text, kind: i === arr.length - 1 ? 'cta' : i === 0 ? 'hook' : 'caption' }) as Card);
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

function escapeAss(text: string): string {
  return text.replace(/\\/g, '/').replace(/[{}]/g, '');
}

export function brandColor(brandSlug: string): string {
  let hash = 0;
  for (let i = 0; i < brandSlug.length; i++) hash = (hash * 31 + brandSlug.charCodeAt(i)) >>> 0;
  return PALETTE[hash % PALETTE.length];
}

function toAssTimestamp(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  const cs = Math.round((seconds - Math.floor(seconds)) * 100);
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

function buildAss(cards: Card[], timings: CardTiming[], brandSlug: string, totalSeconds: number): string {
  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: ${WIDTH}
PlayResY: ${HEIGHT}
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Hook,DejaVu Sans,58,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,4,0,8,50,50,120,1
Style: Caption,DejaVu Sans,48,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,4,0,5,60,60,0,1
Style: CTA,DejaVu Sans,50,&H0000D7FF,&H000000FF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,4,0,2,50,50,140,1
Style: Brand,DejaVu Sans,30,&H00CCCCCC,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,2,40,40,50,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  const events: string[] = [];
  for (let i = 0; i < cards.length; i++) {
    const card = cards[i];
    const { start, end } = timings[i];
    const style = card.kind === 'hook' ? 'Hook' : card.kind === 'cta' ? 'CTA' : 'Caption';
    const wrapped = wordWrap(escapeAss(card.text), WRAP_COLUMNS);
    events.push(`Dialogue: 0,${toAssTimestamp(start)},${toAssTimestamp(end)},${style},,0,0,0,,{\\fad(250,250)}${wrapped}`);
  }
  events.push(`Dialogue: 0,0:00:00.00,${toAssTimestamp(totalSeconds)},Brand,,0,0,0,,@${escapeAss(brandSlug)}`);

  return header + events.join('\n') + '\n';
}

/**
 * Synthesizes the whole voiceover up front, then — only if the real
 * speech runs longer than the short-form budget — drops caption cards
 * (never the hook or the CTA) and re-synthesizes, until it fits.
 */
export async function synthesizeWithinBudget(cards: Card[]): Promise<{ cards: Card[]; track: Awaited<ReturnType<typeof synthesizeVoiceTrack>> }> {
  let working = cards;
  let track = await synthesizeVoiceTrack(working.map((c) => c.text));
  while (track.totalSeconds > MAX_TOTAL_SECONDS && working.length > 2) {
    const dropIndex = working.findIndex((c) => c.kind === 'caption');
    if (dropIndex === -1) break;
    working = working.filter((_, i) => i !== dropIndex);
    track = await synthesizeVoiceTrack(working.map((c) => c.text));
  }
  return { cards: working, track };
}

/** One stretch of the background: which stock clip, where in it to start, and for how long. */
export interface BackgroundSegment {
  clip: number;
  offset: number;
  seconds: number;
}

/**
 * Cuts the background into short stretches that follow the voice: the
 * picture changes when the next card starts, and a card that runs long is
 * split so no single shot sits for more than a few seconds. A clip used
 * again continues from where it stopped instead of replaying its opening.
 * `clipSeconds[i]` is clip i's real length (0 if unknown).
 */
export function planSegments(
  timings: CardTiming[],
  totalSeconds: number,
  clipForCard: number[],
  clipSeconds: number[],
): BackgroundSegment[] {
  const segments: BackgroundSegment[] = [];
  const playhead = clipSeconds.map(() => 0);
  for (let i = 0; i < timings.length; i++) {
    const start = i === 0 ? 0 : timings[i].start;
    const end = i === timings.length - 1 ? totalSeconds : timings[i + 1].start;
    const length = end - start;
    if (length <= 0) continue;
    if (length < MIN_SEGMENT_SECONDS && segments.length > 0) {
      segments[segments.length - 1].seconds += length;
      continue;
    }
    const clip = Math.max(0, Math.min(clipSeconds.length - 1, clipForCard[i] ?? 0));
    const parts = Math.ceil(length / MAX_SEGMENT_SECONDS);
    const partSeconds = length / parts;
    for (let p = 0; p < parts; p++) {
      const known = clipSeconds[clip] > 0 ? clipSeconds[clip] : 0;
      let offset = playhead[clip];
      if (known && offset + partSeconds > known) offset = 0;
      segments.push({ clip, offset, seconds: partSeconds });
      playhead[clip] = offset + partSeconds;
    }
  }
  return segments;
}

/** What a finished render was actually made from — for logs and the owner-only check. */
export interface RenderInfo {
  seconds: number;
  background: 'drive-clip' | 'ai-image' | 'stock-clips' | 'gradient';
  clips: number;
  segments: number;
  queries: string[];
  /** For each stock clip used: the phrase it was picked for and the clip's own tags. */
  picked: Array<{ phrase: string; tags: string }>;
}

/**
 * Real, free VideoRenderer: no headless browser, no per-video API cost.
 * Turns the AI script-writer's lemo-opuscar beat sheet (HOOK/SETUP/TURN/
 * ENDING/CTA) into a vertical, captioned, narrated reel — the same
 * faceless-short format the beat structure was already written for:
 *   - Real speech (text2wav/espeak-ng, free, no API) narrates each card;
 *     each card's actual on-screen time comes from its own synthesized
 *     clip's real length, so captions stay in sync with what's spoken.
 *   - A procedural, royalty-free music bed (a soft sine-wave chord pad,
 *     no sourced/licensed audio) plays low under the voice.
 *   - The background is an animated gradient with a slow Ken Burns-style
 *     zoom (ffmpeg's `gradients`+`zoompan` lavfi filters) instead of a
 *     flat color, so the reel has motion even with no stock footage.
 *   - Captions still burn in via ffmpeg's libass-based `subtitles` filter
 *     (not `drawtext`, which the static ffmpeg binary bundled for
 *     serverless doesn't include) with a font shipped in this repo
 *     (apps/api/assets/fonts) so rendering never depends on fonts
 *     happening to exist on whatever machine runs it.
 *
 * Output persistence: a real file on disk is useless across separate
 * serverless invocations (render now, publish later), so when
 * BLOB_READ_WRITE_TOKEN is set (Vercel deployments — see the connected
 * "baza-content-assets" Blob store) the finished mp4 is uploaded to Vercel
 * Blob and its public URL is returned. Without that token (local CLI/demo
 * use) it falls back to a local path under the OS temp dir — not
 * process.cwd()/output, which is read-only on Vercel's serverless
 * filesystem outside /tmp — same convention as MockVideoRenderer.
 */
export class FfmpegVideoRenderer implements VideoRenderer {
  constructor(private readonly outputRoot = join(tmpdir(), 'baza-output')) {}

  async render(
    scriptText: string,
    brandSlug: string,
    contentItemId: string,
    renderStyle: string | null,
    topic?: string,
    useAiBackground?: boolean,
    driveClipBuffer?: Buffer | null,
  ): Promise<string> {
    const { bytes, info } = await this.renderToBytes(scriptText, brandSlug, renderStyle, topic, useAiBackground, driveClipBuffer);
    console.log(`[render] ${brandSlug}/${contentItemId}: ${info.seconds}s, background ${info.background}, ${info.clips} clip(s) in ${info.segments} shot(s)`);

    if (process.env.BLOB_READ_WRITE_TOKEN) {
      const { put } = await import('@vercel/blob');
      const blob = await put(`renders/${brandSlug}/${contentItemId}.mp4`, bytes, {
        access: 'public',
        contentType: 'video/mp4',
        addRandomSuffix: false,
      });
      return blob.url;
    }

    const assetPath = join(this.outputRoot, brandSlug, `${contentItemId}.mp4`);
    await mkdir(dirname(assetPath), { recursive: true });
    await writeFile(assetPath, bytes);
    return assetPath;
  }

  /** Makes the video and hands back the file itself — nothing is stored anywhere. */
  async renderToBytes(
    scriptText: string,
    brandSlug: string,
    renderStyle: string | null,
    topic?: string,
    useAiBackground?: boolean,
    driveClipBuffer?: Buffer | null,
  ): Promise<{ bytes: Buffer; info: RenderInfo }> {
    const parsedCards = parseBeats(scriptText);
    const { cards, track } = await synthesizeWithinBudget(parsedCards);
    const totalSeconds = Math.ceil(track.totalSeconds + OUTRO_PAD_SECONDS);
    const ass = buildAss(cards, track.timings, brandSlug, totalSeconds);

    const primaryColor = (renderStyle && STYLE_COLORS[renderStyle]) || brandColor(brandSlug);
    const secondaryColor = darken(primaryColor, 0.35);
    const [f1, f2, f3] = (renderStyle && STYLE_CHORDS[renderStyle]) || DEFAULT_CHORD;

    const workDir = await mkdtemp(join(tmpdir(), 'baza-render-'));
    const assPath = join(workDir, 'captions.ass');
    const voicePath = join(workDir, 'voice.wav');
    const outPath = join(workDir, 'out.mp4');
    await writeFile(assPath, ass, 'utf8');
    await writeFile(voicePath, track.wav);

    // Background priority: a brand-supplied Drive clip (driveClipBuffer,
    // see drive-source.ts) > an opt-in, one-off Gemini image (useAiBackground,
    // costs real money — see gemini-image-background.ts) > real stock
    // footage (pixabay-footage.ts, free) > an animated gradient. Each step
    // is best-effort and bounded well under the ffmpeg timeout below, so a
    // slow/missing call at any step never turns into a failed render — it
    // just falls through to the next one.
    let driveClipPath: string | null = null;
    if (driveClipBuffer) {
      driveClipPath = join(workDir, 'drive-clip.mp4');
      await writeFile(driveClipPath, driveClipBuffer);
    }
    let aiImagePath: string | null = null;
    if (!driveClipPath && useAiBackground) {
      const aiBytes = await generateAiBackgroundImage(topic ?? brandSlug, brandSlug);
      if (aiBytes) {
        const ext = aiBytes.length >= 2 && aiBytes[0] === 0x89 && aiBytes[1] === 0x50 ? 'png' : 'jpg';
        aiImagePath = join(workDir, `ai-background.${ext}`);
        await writeFile(aiImagePath, aiBytes);
      }
    }
    // Stock footage is several short clips, one per part of the script,
    // cut together so the picture changes with the voice (planSegments).
    const queries = driveClipPath || aiImagePath ? [] : footageQueries(cards, topic ?? brandSlug, scriptText);
    const footage = queries.length > 0 ? await fetchStockFootageSet(queries, topic ?? brandSlug) : null;
    const footagePaths: string[] = [];
    if (footage) {
      for (let i = 0; i < footage.clips.length; i++) {
        const clipPath = join(workDir, `footage-${i}.mp4`);
        await writeFile(clipPath, footage.clips[i].bytes);
        footagePaths.push(clipPath);
      }
    }
    const segments = footage
      ? planSegments(track.timings, totalSeconds, footage.clipForQuery, footage.clips.map((c) => c.seconds))
      : [];
    // A Drive clip is one full-motion video: loop if short, trim if long.
    const videoBackgroundPath = driveClipPath;

    try {
      const ffmpegPath = await resolveFfmpegPath();
      const musicFadeOutStart = Math.max(0, totalSeconds - 2);
      const fill = `scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=increase,crop=${WIDTH}:${HEIGHT},setsar=1`;
      let backgroundInputArgs: string[];
      let backgroundFilter: string;
      if (aiImagePath) {
        backgroundInputArgs = ['-loop', '1', '-i', aiImagePath];
        backgroundFilter = `[0:v]${fill},zoompan=z='min(zoom+0.0008,1.15)':d=1:s=${WIDTH}x${HEIGHT}:fps=${FPS}`;
      } else if (videoBackgroundPath) {
        backgroundInputArgs = ['-stream_loop', '-1', '-i', videoBackgroundPath];
        backgroundFilter = `[0:v]${fill},trim=duration=${totalSeconds},fps=${FPS}`;
      } else if (segments.length > 0) {
        // One input per shot: each reads its clip from its own start point
        // (looping only if the clip is too short), is cropped to fill the
        // vertical frame, then the shots are joined end to end with plain
        // cuts. The last frame is held briefly so the picture can never
        // end before the voice does.
        backgroundInputArgs = segments.flatMap((seg) => {
          const known = footage!.clips[seg.clip].seconds;
          const loop = !known || seg.offset + seg.seconds + 0.5 > known ? ['-stream_loop', '-1'] : [];
          return [...loop, '-ss', seg.offset.toFixed(2), '-t', (seg.seconds + 1).toFixed(2), '-i', footagePaths[seg.clip]];
        });
        const shots = segments
          .map((seg, k) => `[${k}:v]${fill},fps=${FPS},trim=duration=${seg.seconds.toFixed(3)},setpts=PTS-STARTPTS[s${k}]`)
          .join(';');
        const joined = segments.map((_, k) => `[s${k}]`).join('');
        backgroundFilter = `${shots};${joined}concat=n=${segments.length}:v=1:a=0,tpad=stop_mode=clone:stop_duration=2`;
      } else {
        backgroundInputArgs = ['-f', 'lavfi', '-i', `gradients=s=${WIDTH}x${HEIGHT}:r=${FPS}:d=${totalSeconds}:c0=${primaryColor}:c1=${secondaryColor}:speed=0.02`];
        backgroundFilter = `[0:v]zoompan=z='min(zoom+0.0008,1.15)':d=1:s=${WIDTH}x${HEIGHT}:fps=${FPS}`;
      }
      // Audio inputs come after however many picture inputs there are.
      const a = segments.length > 0 && !aiImagePath && !videoBackgroundPath ? segments.length : 1;
      await execFileAsync(
        ffmpegPath,
        [
          '-y',
          ...backgroundInputArgs,
          '-i', voicePath,
          '-f', 'lavfi', '-i', `sine=frequency=${f1}:duration=${totalSeconds}`,
          '-f', 'lavfi', '-i', `sine=frequency=${f2}:duration=${totalSeconds}`,
          '-f', 'lavfi', '-i', `sine=frequency=${f3}:duration=${totalSeconds}`,
          '-filter_complex',
          `${backgroundFilter},subtitles=${assPath}:fontsdir=${FONTS_DIR}[vout];` +
            `[${a + 1}:a][${a + 2}:a][${a + 3}:a]amix=inputs=3:duration=longest:dropout_transition=0,volume=0.12,afade=t=in:d=1.5,afade=t=out:st=${musicFadeOutStart}:d=2[music];` +
            `[${a}:a][music]amix=inputs=2:duration=longest:dropout_transition=0:weights='1 1'[aout]`,
          '-map', '[vout]', '-map', '[aout]',
          '-t', String(totalSeconds),
          '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
          '-c:a', 'aac', '-movflags', '+faststart',
          outPath,
        ],
        // Was 55s (just under Vercel Hobby's 60s route ceiling). Now on
        // Vercel Pro (180s route budget, see brands/[slug]/page.tsx),
        // raised to leave real headroom for everything that now runs
        // before this call (TTS synth, and optionally a Drive clip
        // download — see drive-source.ts) while still finishing well
        // inside the route's own ceiling.
        { timeout: 150_000, maxBuffer: 1024 * 1024 * 16 },
      );

      const bytes = await readFile(outPath);
      return {
        bytes,
        info: {
          seconds: totalSeconds,
          background: aiImagePath ? 'ai-image' : videoBackgroundPath ? 'drive-clip' : segments.length > 0 ? 'stock-clips' : 'gradient',
          clips: footagePaths.length,
          segments: segments.length,
          queries,
          picked: (footage?.clips ?? []).map((c) => ({ phrase: c.query, tags: c.tags.slice(0, 160) })),
        },
      };
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  }
}
