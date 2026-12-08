/**
 * AI-generated video clips for AI Studio, through MuAPI — the paid service
 * behind the open-source "Open Generative AI" studio the owner asked for
 * (github.com/Anil-matcha/Open-Generative-AI, MIT). That project is a full
 * desktop/web app, not a library, so nothing of it is installed here: this
 * file talks to the same HTTP API it does, and only the small part this
 * app needs — "make one short vertical clip from a text prompt".
 *
 * The API is submit-then-poll:
 *   POST {base}/api/v1/{model}                    → { request_id }
 *   GET  {base}/api/v1/predictions/{id}/result    → { status, outputs: [url] }
 *
 * Every generation costs real money, so this is opt-in per brand
 * (Brand.useAiVideo) and does nothing at all unless MUAPI_API_KEY is set.
 * Best-effort like the other background sources: any failure returns
 * `failed` and the renderer falls through to stock footage, never a
 * failed render.
 */

const BASE_URL = (process.env.MUAPI_BASE_URL || 'https://api.muapi.ai').replace(/\/+$/, '');

/**
 * The only models this app will ever call, whatever the environment
 * says. The service also sells unfiltered ("spicy") variants; keeping a
 * fixed list here means a typo or a changed setting can never route a
 * brand — least of all a made-for-kids one — to one of those.
 */
const ALLOWED_MODELS = [
  'seedance-2.5-flash-text-to-video',
  'seedance-2-text-to-video-fast',
  'kling-4.0-flash-text-to-video',
  'ltx-2.5-fast-text-to-video',
  'wan3.0-text-to-video',
  'veo-4-text-to-video',
] as const;
const DEFAULT_MODEL = ALLOWED_MODELS[0];

const SUCCESS = new Set(['completed', 'succeeded', 'success']);
const FAILURE = new Set(['failed', 'error', 'cancelled', 'canceled']);
const POLL_EVERY_MS = 3_000;
const MAX_CLIP_BYTES = 80 * 1024 * 1024;

export type AiVideoClipResult =
  /** The clip is ready; `buffer` is the mp4. */
  | { status: 'ready'; buffer: Buffer; requestId: string; model: string }
  /** Still generating when the time budget ran out — poll `requestId` again later; it is already paid for. */
  | { status: 'pending'; requestId: string; model: string }
  /** Nothing usable; the caller falls back to its normal background. */
  | { status: 'failed'; reason: string };

export function isAiVideoConfigured(): boolean {
  return !!process.env.MUAPI_API_KEY;
}

export function aiVideoModel(): string {
  const wanted = (process.env.MUAPI_VIDEO_MODEL || '').trim();
  return (ALLOWED_MODELS as readonly string[]).includes(wanted) ? wanted : DEFAULT_MODEL;
}

function clipSeconds(): number {
  const wanted = Number(process.env.MUAPI_VIDEO_SECONDS);
  return Number.isFinite(wanted) && wanted >= 4 && wanted <= 15 ? Math.round(wanted) : 8;
}

/**
 * What the model is asked to draw. The voice-over, captions and music are
 * added afterwards by the normal renderer, so the clip is wanted as silent
 * b-roll: no words on screen, nothing that looks like a logo.
 */
export function buildAiVideoPrompt(input: { topic: string; niche: string; audience: string }): string {
  const kids = input.audience === 'MADE_FOR_KIDS';
  return [
    `Vertical 9:16 ${kids ? 'bright, friendly, colourful animation' : 'cinematic b-roll'} for a short video about: ${input.topic.slice(0, 400)}.`,
    `Channel theme: ${input.niche.slice(0, 160)}.`,
    'Smooth camera movement, one continuous shot, high detail.',
    'No text, no captions, no subtitles, no logos, no watermarks, no brand names.',
    kids
      ? 'Suitable for young children: gentle, safe, no scary or violent imagery, no real people.'
      : 'Family-friendly, no real or recognisable people.',
  ].join(' ');
}

async function fetchJson(url: string, init: RequestInit, timeoutMs: number): Promise<{ ok: boolean; status: number; body: any }> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  const text = await response.text();
  let body: any = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { raw: text.slice(0, 200) };
  }
  return { ok: response.ok, status: response.status, body };
}

function outputUrl(result: any): string | null {
  const candidate = result?.outputs?.[0] ?? result?.url ?? result?.output?.url ?? result?.output?.[0] ?? result?.video_url;
  // https only — except against a local stand-in server (tests), which is plain http by nature.
  const allowed = BASE_URL.startsWith('http://localhost') ? /^https?:\/\// : /^https:\/\//;
  return typeof candidate === 'string' && allowed.test(candidate) ? candidate : null;
}

async function download(url: string): Promise<Buffer | null> {
  const response = await fetch(url, { signal: AbortSignal.timeout(45_000) });
  if (!response.ok) return null;
  const bytes = Buffer.from(await response.arrayBuffer());
  return bytes.length > 1_000 && bytes.length <= MAX_CLIP_BYTES ? bytes : null;
}

/**
 * Generates one clip, or picks up one that was already requested
 * (`existingRequestId`) so a clip that was still cooking last time is
 * collected rather than paid for twice. Never waits past `budgetMs`.
 */
export async function generateAiVideoClip(input: {
  prompt: string;
  existingRequestId?: string | null;
  budgetMs?: number;
}): Promise<AiVideoClipResult> {
  const apiKey = process.env.MUAPI_API_KEY;
  if (!apiKey) return { status: 'failed', reason: 'MUAPI_API_KEY is not set' };
  const model = aiVideoModel();
  const deadline = Date.now() + (input.budgetMs ?? 90_000);
  const headers = { 'Content-Type': 'application/json', 'x-api-key': apiKey };

  try {
    let requestId = input.existingRequestId ?? null;
    if (!requestId) {
      const submit = await fetchJson(
        `${BASE_URL}/api/v1/${model}`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ prompt: input.prompt, aspect_ratio: '9:16', duration: clipSeconds() }),
        },
        30_000,
      );
      if (!submit.ok) {
        const why = submit.status === 401 || submit.status === 403 ? 'the MuAPI key was refused' : submit.status === 402 ? 'the MuAPI account is out of credit' : `MuAPI answered ${submit.status}`;
        console.error('[ai-video-clip] submit failed', submit.status, JSON.stringify(submit.body).slice(0, 300));
        return { status: 'failed', reason: why };
      }
      // Some models answer with the finished clip straight away.
      const immediate = outputUrl(submit.body);
      requestId = submit.body?.request_id ?? submit.body?.id ?? null;
      if (immediate) {
        const buffer = await download(immediate);
        if (buffer) return { status: 'ready', buffer, requestId: String(requestId ?? 'immediate'), model };
      }
      if (!requestId) return { status: 'failed', reason: 'MuAPI did not return a request id' };
      requestId = String(requestId);
    }

    while (Date.now() + POLL_EVERY_MS < deadline) {
      await new Promise((resolve) => setTimeout(resolve, POLL_EVERY_MS));
      const poll = await fetchJson(`${BASE_URL}/api/v1/predictions/${encodeURIComponent(requestId)}/result`, { headers }, 20_000).catch(
        () => null,
      );
      if (!poll) continue;
      if (!poll.ok) {
        if (poll.status >= 500) continue;
        console.error('[ai-video-clip] poll failed', poll.status, JSON.stringify(poll.body).slice(0, 300));
        return { status: 'failed', reason: `MuAPI answered ${poll.status} while checking the clip` };
      }
      const status = String(poll.body?.status ?? '').toLowerCase();
      if (FAILURE.has(status)) {
        console.error('[ai-video-clip] generation failed', JSON.stringify(poll.body).slice(0, 300));
        return { status: 'failed', reason: 'the video model could not make this clip' };
      }
      if (SUCCESS.has(status)) {
        const url = outputUrl(poll.body);
        const buffer = url ? await download(url) : null;
        return buffer
          ? { status: 'ready', buffer, requestId, model }
          : { status: 'failed', reason: 'the finished clip could not be downloaded' };
      }
    }
    return { status: 'pending', requestId, model };
  } catch (err) {
    console.error('[ai-video-clip] threw', err);
    return { status: 'failed', reason: err instanceof Error ? err.message.slice(0, 120) : 'unexpected error' };
  }
}
