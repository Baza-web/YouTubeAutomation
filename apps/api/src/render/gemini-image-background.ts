import { Composio } from '@composio/core';

const GENERATE_TIMEOUT_MS = 20_000;
const DOWNLOAD_TIMEOUT_MS = 8_000;
const ASPECT_RATIO = '9:16';

function buildPrompt(topic: string): string {
  return (
    `A vivid, cinematic vertical background image for a short-form video about: ${topic}. ` +
    'No text, no watermark, no logos, no legible writing of any kind.'
  );
}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer!);
  }
}

/**
 * Real, on-topic background art via Gemini image generation (Composio's
 * `gemini` toolkit — same `@composio/core` client already used for YouTube
 * publishing, billed per call to this project's Composio wallet, no
 * separate API key needed). Opt-in per brand (Brand.useAiBackground) since
 * it costs real money, unlike the free Pixabay stock-footage path it
 * replaces when enabled. Bounded and best-effort like pixabay-footage.ts:
 * any failure (no key, no connection, timeout, bad response) returns null
 * rather than throwing, so a flaky call never fails a render — the caller
 * falls back to Pixabay/gradient instead.
 */
export async function generateAiBackgroundImage(topic: string, brandSlug: string): Promise<Buffer | null> {
  const apiKey = process.env.COMPOSIO_API_KEY;
  if (!apiKey) return null;
  try {
    const composio = new Composio({ apiKey });
    const session = await composio.create(brandSlug, { toolkits: ['gemini'] });
    const result = await withTimeout(
      session.execute('GEMINI_GENERATE_IMAGE', {
        prompt: buildPrompt(topic),
        aspect_ratio: ASPECT_RATIO,
      }),
      GENERATE_TIMEOUT_MS,
      'Gemini image generation',
    );
    if (result.resultType !== 'completed') return null;
    const imageUrl = (result.data as { image?: { s3url?: string } } | undefined)?.image?.s3url;
    if (!imageUrl) return null;

    const downloadController = new AbortController();
    const downloadTimer = setTimeout(() => downloadController.abort(), DOWNLOAD_TIMEOUT_MS);
    try {
      const res = await fetch(imageUrl, { signal: downloadController.signal });
      if (!res.ok) return null;
      return Buffer.from(await res.arrayBuffer());
    } finally {
      clearTimeout(downloadTimer);
    }
  } catch {
    return null;
  }
}
