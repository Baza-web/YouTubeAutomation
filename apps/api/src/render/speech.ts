// Real (not mocked) text-to-speech voiceover, free and license-clean at
// the API level: text2wav is a pure JS/WASM wrapper around espeak-ng, so
// there's no per-call cost and no network dependency at render time. It
// embeds GPL-3.0-licensed espeak-ng data, used here only as a server-side
// runtime dependency (never distributed to end users).
const CARD_GAP_SECONDS = 0.35;

interface WavFormat {
  audioFormat: number;
  channels: number;
  sampleRate: number;
  bitsPerSample: number;
}

interface ParsedWav {
  fmt: WavFormat;
  data: Buffer;
}

export interface CardTiming {
  start: number;
  end: number;
}

export interface VoiceTrack {
  wav: Buffer;
  timings: CardTiming[];
  totalSeconds: number;
}

function parseWav(buf: Buffer): ParsedWav {
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('synthesized speech is not a valid RIFF/WAVE file');
  }
  let offset = 12;
  let fmt: WavFormat | null = null;
  let data: Buffer | null = null;
  while (offset + 8 <= buf.length) {
    const chunkId = buf.toString('ascii', offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    const body = buf.subarray(offset + 8, offset + 8 + chunkSize);
    if (chunkId === 'fmt ') {
      fmt = {
        audioFormat: body.readUInt16LE(0),
        channels: body.readUInt16LE(2),
        sampleRate: body.readUInt32LE(4),
        bitsPerSample: body.readUInt16LE(14),
      };
    } else if (chunkId === 'data') {
      data = body;
    }
    offset += 8 + chunkSize + (chunkSize % 2);
  }
  if (!fmt || !data) throw new Error('synthesized speech is missing a fmt or data chunk');
  return { fmt, data };
}

function silencePcm(fmt: WavFormat, seconds: number): Buffer {
  const bytesPerSample = fmt.bitsPerSample / 8;
  const frameCount = Math.round(seconds * fmt.sampleRate);
  return Buffer.alloc(frameCount * fmt.channels * bytesPerSample);
}

function writeWav(fmt: WavFormat, pcm: Buffer): Buffer {
  const byteRate = fmt.sampleRate * fmt.channels * (fmt.bitsPerSample / 8);
  const blockAlign = fmt.channels * (fmt.bitsPerSample / 8);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(fmt.audioFormat, 20);
  header.writeUInt16LE(fmt.channels, 22);
  header.writeUInt32LE(fmt.sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(fmt.bitsPerSample, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

function pcmDurationSeconds(fmt: WavFormat, pcm: Buffer): number {
  return pcm.length / (fmt.sampleRate * fmt.channels * (fmt.bitsPerSample / 8));
}

/**
 * Synthesizes one WAV clip per card's text, then concatenates them (with a
 * short silence gap between cards) into a single continuous voice track.
 * Returns each card's REAL start/end time in that track, derived from the
 * actual synthesized audio rather than a word-count guess, so burned-in
 * captions can stay in sync with what's actually spoken.
 */
export async function synthesizeVoiceTrack(texts: string[]): Promise<VoiceTrack> {
  const text2wav = (await import('text2wav')).default as (
    text: string,
    opts?: Record<string, unknown>,
  ) => Promise<Uint8Array>;

  const parsed: ParsedWav[] = [];
  for (const text of texts) {
    const raw = await text2wav(text, { voice: 'en-us', speed: 160 });
    parsed.push(parseWav(Buffer.from(raw)));
  }

  const fmt = parsed[0]?.fmt;
  if (!fmt) throw new Error('synthesizeVoiceTrack called with no cards');

  const timings: CardTiming[] = [];
  const chunks: Buffer[] = [];
  let t = 0;
  for (let i = 0; i < parsed.length; i++) {
    const dur = pcmDurationSeconds(fmt, parsed[i].data);
    timings.push({ start: t, end: t + dur });
    chunks.push(parsed[i].data);
    t += dur;
    if (i < parsed.length - 1) {
      chunks.push(silencePcm(fmt, CARD_GAP_SECONDS));
      t += CARD_GAP_SECONDS;
    }
  }

  return { wav: writeWav(fmt, Buffer.concat(chunks)), timings, totalSeconds: t };
}
