import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/**
 * Owner's rule (2026-12-17): "Videos with original audio shouldn't go with
 * added audio. Some we already edit 100% and upload to drive, so only with
 * unwanted background [sound] only render with the audio on file."
 *
 * So before an automatic Human Studio video gets a song from the music
 * library, the clip's own sound is checked:
 *
 *   - no sound at all (or near-silent)         → add the song
 *   - straight off a phone camera (the file
 *     still has the camera's make/model tags)  → the sound is just the room;
 *                                                the song replaces it
 *   - no camera tags, but only quiet hiss      → same: the song replaces it
 *   - anything else (an exported edit with its
 *     own music or voice)                      → keep its sound, no song
 *
 * Measured on the owner's real clips: raw iPhone clips carry
 * com.apple.quicktime.make/model and their sound has a spectral flatness of
 * ~0.08–0.13 (broadband room noise); a finished CapCut-style export had no
 * camera tags, −18 dB average loudness and flatness ~0.03 (music).
 */
export type ClipSoundKind = 'silent' | 'camera' | 'noise' | 'finished';

export interface ClipSoundFacts {
  hasAudio: boolean;
  /** Average loudness over the part checked, dB (volumedetect mean_volume); null if unknown. */
  meanDb: number | null;
  /** Average spectral flatness 0..1 (1 = pure noise, near 0 = tones / music / voice); null if unknown. */
  flatness: number | null;
  /** The phone or camera that recorded it, from the file's own tags (e.g. "Apple iPhone 17 Pro Max"), if still there. */
  camera: string | null;
}

export interface ClipSoundDecision {
  kind: ClipSoundKind;
  /** True when the library song should go on this video. */
  addSong: boolean;
  /** Level for the clip's own sound under the song: 0 = replaced, 1 = kept. */
  originalVolume: number;
  /** Plain words for the activity log. */
  reason: string;
}

/** Below this the clip counts as silent. */
const SILENT_DB = -50;
/** Sound flatter than this is room noise rather than music or a voice. */
const NOISE_FLATNESS = 0.06;
/** …but only when it is also this quiet — a loud, flat track is more likely a real (if noisy) soundtrack. */
const NOISE_MAX_DB = -24;
/** How much of the clip is listened to. */
const CHECK_SECONDS = 20;

export function decideClipSound(facts: ClipSoundFacts): ClipSoundDecision {
  if (!facts.hasAudio || (facts.meanDb != null && facts.meanDb < SILENT_DB)) {
    return { kind: 'silent', addSong: true, originalVolume: 0, reason: 'the clip has no sound of its own' };
  }
  if (facts.camera) {
    return {
      kind: 'camera',
      addSong: true,
      originalVolume: 0,
      reason: `straight from the camera (${facts.camera}), so its sound is just the room — replaced it with your song`,
    };
  }
  if (facts.flatness != null && facts.meanDb != null && facts.flatness > NOISE_FLATNESS && facts.meanDb < NOISE_MAX_DB) {
    return { kind: 'noise', addSong: true, originalVolume: 0, reason: 'its sound is only background noise — replaced it with your song' };
  }
  return {
    kind: 'finished',
    addSong: false,
    originalVolume: 1,
    reason: 'it already has its own music or voice (a finished edit), so it keeps that sound and no song was added',
  };
}

/** Reads the tag lines ffmpeg prints for the input. Exported for tests. */
export function parseSoundProbe(stderr: string): Omit<ClipSoundFacts, 'flatness'> {
  // Only the input's description — not the output section ffmpeg prints after "Stream mapping".
  const input = stderr.split(/\nStream mapping:|\nOutput #0/)[0];
  const hasAudio = /Stream #0:\d+[^\n]*: Audio: (?!none)/.test(input);
  const tag = (pattern: RegExp) => input.match(pattern)?.[1]?.trim() || null;
  const make = tag(/com\.apple\.quicktime\.make\s*:\s*([^\n]+)/) ?? tag(/com\.android\.manufacturer\s*:\s*([^\n]+)/);
  const model = tag(/com\.apple\.quicktime\.model\s*:\s*([^\n]+)/) ?? tag(/com\.android\.model\s*:\s*([^\n]+)/);
  const android = /com\.android\.version\s*:/.test(input);
  const camera = make || model ? [make, model].filter(Boolean).join(' ') : android ? 'an Android phone' : null;
  const mean = stderr.match(/mean_volume:\s*(-?[\d.]+|-inf) dB/)?.[1];
  const meanDb = mean == null ? null : mean === '-inf' ? -91 : Number(mean);
  return { hasAudio, meanDb: Number.isFinite(meanDb as number) ? meanDb : null, camera };
}

/**
 * Listens to the first 20 s of the clip. Never throws: if the check itself
 * fails it says so, and the caller keeps the clip's own sound (adding a song
 * over a finished edit is the mistake the owner asked us not to make).
 */
export async function checkClipSound(ffmpegPath: string, clipBytes: Buffer): Promise<{ facts: ClipSoundFacts | null; decision: ClipSoundDecision }> {
  const workDir = await mkdtemp(join(tmpdir(), 'clip-sound-'));
  try {
    const clipPath = join(workDir, 'clip');
    const flatPath = join(workDir, 'flatness.txt');
    await writeFile(clipPath, clipBytes);
    let stderr = '';
    try {
      const result = await execFileAsync(
        ffmpegPath,
        [
          '-hide_banner', '-nostdin',
          '-t', String(CHECK_SECONDS),
          '-i', clipPath,
          '-map', '0:a:0?', '-vn',
          '-af', `volumedetect,aspectralstats=measure=flatness,ametadata=mode=print:key=lavfi.aspectralstats.1.flatness:file=${flatPath}`,
          '-f', 'null', '-',
        ],
        { maxBuffer: 8 * 1024 * 1024, timeout: 60_000 },
      );
      stderr = result.stderr;
    } catch (err) {
      // A clip with no sound makes ffmpeg stop with "no stream" — its description is still in stderr.
      stderr = String((err as { stderr?: string }).stderr ?? '');
      if (!stderr) throw err;
    }
    // ffmpeg could not even open it — don't guess "silent" and put a song on it.
    if (!/Input #0/.test(stderr)) throw new Error('ffmpeg could not read the clip');
    const probe = parseSoundProbe(stderr);
    let flatness: number | null = null;
    try {
      const values = [...(await readFile(flatPath, 'utf8')).matchAll(/flatness=([\d.]+)/g)].map((m) => Number(m[1]));
      if (values.length) flatness = values.reduce((sum, value) => sum + value, 0) / values.length;
    } catch {
      // No audio, or no stats written — flatness stays unknown.
    }
    const facts: ClipSoundFacts = { ...probe, flatness };
    return { facts, decision: decideClipSound(facts) };
  } catch (err) {
    console.error('[clip-sound] could not check the clip sound; keeping its own sound', err);
    return {
      facts: null,
      decision: { kind: 'finished', addSong: false, originalVolume: 1, reason: "its sound couldn't be checked, so it keeps its own sound and no song was added" },
    };
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
