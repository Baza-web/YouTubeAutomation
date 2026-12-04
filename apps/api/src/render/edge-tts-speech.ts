import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';
import { resolveFfmpegPath } from './ffmpeg-path.js';

const execFileAsync = promisify(execFile);

const VOICE = 'en-US-AriaNeural';
const CONNECTION_TIMEOUT_MS = 6_000;
const SYNTHESIS_TIMEOUT_MS = 12_000;

/**
 * Real (neural, natural-sounding) voiceover via Microsoft Edge's free
 * "Read Aloud" backend — the same engine Edge's browser reader uses. Not an
 * official public API (no published contract, no key), so this is kept
 * strictly best-effort: speech.ts only uses it when the WHOLE card set
 * synthesizes cleanly, falling back entirely to the existing espeak-ng
 * voice (text2wav) otherwise — see speech.ts for why it's all-or-nothing
 * rather than per-card.
 */
async function synthesizeMp3(tts: MsEdgeTTS, text: string): Promise<Buffer> {
  const { audioStream } = tts.toStream(text);
  const chunks: Buffer[] = [];
  await new Promise<void>((resolve, reject) => {
    audioStream.on('data', (chunk: Buffer) => chunks.push(chunk));
    audioStream.on('close', () => resolve());
    audioStream.on('error', reject);
  });
  return Buffer.concat(chunks);
}

async function mp3ToWav(mp3: Buffer): Promise<Buffer> {
  const ffmpegPath = await resolveFfmpegPath();
  const workDir = await mkdtemp(join(tmpdir(), 'edge-tts-'));
  const inPath = join(workDir, 'in.mp3');
  const outPath = join(workDir, 'out.wav');
  try {
    await writeFile(inPath, mp3);
    await execFileAsync(ffmpegPath, ['-y', '-i', inPath, '-ar', '24000', '-ac', '1', '-sample_fmt', 's16', outPath], {
      timeout: 10_000,
    });
    return await readFile(outPath);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

/** Synthesizes every card's text over one shared connection, returning each as a 16-bit PCM WAV buffer. Throws on any failure — callers fall back entirely to text2wav rather than mix voice engines within one track. */
export async function synthesizeEdgeTtsWavs(texts: string[]): Promise<Buffer[]> {
  const tts = new MsEdgeTTS({ connectionTimeoutMs: CONNECTION_TIMEOUT_MS, synthesisTimeoutMs: SYNTHESIS_TIMEOUT_MS });
  try {
    await tts.setMetadata(VOICE, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
    const wavs: Buffer[] = [];
    for (const text of texts) {
      const mp3 = await synthesizeMp3(tts, text);
      wavs.push(await mp3ToWav(mp3));
    }
    return wavs;
  } finally {
    tts.close();
  }
}
