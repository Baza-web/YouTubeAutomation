/**
 * AI-generated video clips for AI Studio. Two paid services can make them;
 * whichever has its key on this site is used, Higgsfield first:
 *
 * - Higgsfield (HIGGSFIELD_API_KEY, "id:secret") — the service behind the
 *   open-source "OpenHiggsfield" studio the owner asked for
 *   (github.com/wide-trace/open-higgsfield). That project is a whole web
 *   app with no licence file, so none of its code is copied here: this file
 *   talks to the same public HTTP API, for the one thing this app needs.
 *     POST {base}/{model}/text-to-video        → { request_id, status_url }
 *     GET  {base}/requests/{id}/status         → { status, video: { url } }
 *   Auth is `Authorization: Key id:secret`.
 * - MuAPI (MUAPI_API_KEY) — github.com/Anil-matcha/Open-Generative-AI.
 *     POST {base}/api/v1/{model}                    → { request_id }
 *     GET  {base}/api/v1/predictions/{id}/result    → { status, outputs: [url] }
 *
 * The clip is drawn from the caption Claude wrote for the post (hashtags,
 * links and handles removed), so the picture shows what the post says.
 *
 * Every generation costs real money, so this is opt-in per brand
 * (Brand.useAiVideo) and does nothing at all unless a key is set.
 * Best-effort like the other background sources: any failure returns
 * `failed` and the renderer falls through to stock footage, never a
 * failed render. A clip still cooking is remembered by its request id
 * ("hf:" in front for Higgsfield) so it is collected, not paid for twice.
 */

const BASE_URL = (process.env.MUAPI_BASE_URL || 'https://api.muapi.ai').replace(/\/+$/, '');
const HF_BASE_URL = (process.env.HIGGSFIELD_API_BASE_URL || 'https://platform.higgsfield.ai').replace(/\/+$/, '');
const HF_PREFIX = 'hf:';

/**
 * Higgsfield models this app may call (each takes "/text-to-video" after
 * it). A fixed list for the same reason as MuAPI's below. Higgsfield's
 * own price check (2026-12-12) for one silent 8 s, 720p, 9:16 clip:
 * Seedance 2.0 Mini 8 credits, 2.0 Fast 20, 2.5 56 — so Mini,
 * the cheapest, is the default; HIGGSFIELD_VIDEO_MODEL picks another.
 */
const HF_ALLOWED_MODELS = [
  'bytedance/seedance-2.0/mini',
  'bytedance/seedance-2.0/fast',
  'bytedance/seedance-2.0',
  'bytedance/seedance-2.5',
] as const;
const HF_DEFAULT_MODEL = HF_ALLOWED_MODELS[0];
/** Statuses Higgsfield never moves off again. */
const HF_FAILURE = new Set(['failed', 'nsfw', 'canceled', 'cancelled']);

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

export type AiVideoProvider = 'higgsfield' | 'muapi';

/** A Higgsfield key is two parts, "id:secret"; anything else is treated as not set. */
function higgsfieldKey(): string | null {
  const key = (process.env.HIGGSFIELD_API_KEY || '').trim();
  const colon = key.indexOf(':');
  return colon > 0 && colon < key.length - 1 ? key : null;
}

/** Which service new clips go to, or null when neither key is on this site. */
export function aiVideoProvider(): AiVideoProvider | null {
  if (higgsfieldKey()) return 'higgsfield';
  if (process.env.MUAPI_API_KEY) return 'muapi';
  return null;
}

export function aiVideoProviderName(): string | null {
  const provider = aiVideoProvider();
  return provider === 'higgsfield' ? 'Higgsfield' : provider === 'muapi' ? 'MuAPI' : null;
}

export function isAiVideoConfigured(): boolean {
  return aiVideoProvider() !== null;
}

function higgsfieldModel(): string {
  const wanted = (process.env.HIGGSFIELD_VIDEO_MODEL || '').trim();
  return (HF_ALLOWED_MODELS as readonly string[]).includes(wanted) ? wanted : HF_DEFAULT_MODEL;
}

function muapiModel(): string {
  const wanted = (process.env.MUAPI_VIDEO_MODEL || '').trim();
  return (ALLOWED_MODELS as readonly string[]).includes(wanted) ? wanted : DEFAULT_MODEL;
}

export function aiVideoModel(): string {
  return aiVideoProvider() === 'higgsfield' ? higgsfieldModel() : muapiModel();
}

function clipSeconds(): number {
  const wanted = Number(process.env.AI_VIDEO_SECONDS || process.env.MUAPI_VIDEO_SECONDS);
  return Number.isFinite(wanted) && wanted >= 4 && wanted <= 15 ? Math.round(wanted) : 8;
}

/**
 * The caption as a description of a picture: hashtags, links, @handles,
 * emoji and calls to action are for the post, not for the video model.
 */
export function captionForVideoPrompt(caption: string | null | undefined): string {
  if (!caption) return '';
  return caption
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[#@][\p{L}\p{N}_]+/gu, ' ')
    .replace(/\p{Extended_Pictographic}/gu, ' ')
    .split(/\n+/)
    .map((line) => line.trim())
    .filter((line) => line && !/\b(link in bio|follow|subscribe|comment|save this|tag a friend|dm us)\b/i.test(line))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500);
}

/**
 * What the model is asked to draw: the post's own caption (written by
 * Claude for this video) first, the title as a fallback. The voice-over,
 * on-screen captions and music are added afterwards by the normal
 * renderer, so the clip is wanted as silent b-roll: no words on screen,
 * nothing that looks like a logo.
 */
export function buildAiVideoPrompt(input: { topic: string; caption?: string | null; niche: string; audience: string }): string {
  const kids = input.audience === 'MADE_FOR_KIDS';
  const scene = captionForVideoPrompt(input.caption);
  return [
    `Vertical 9:16 ${kids ? 'bright, friendly, colourful animation' : 'cinematic b-roll'} for a short video titled "${input.topic.slice(0, 160)}".`,
    scene ? `Show what this post describes: ${scene}` : null,
    `Channel theme: ${input.niche.slice(0, 160)}.`,
    'Smooth camera movement, one continuous shot, high detail.',
    'No text, no captions, no subtitles, no logos, no watermarks, no brand names.',
    kids
      ? 'Suitable for young children: gentle, safe, no scary or violent imagery, no real people.'
      : 'Family-friendly, no real or recognisable people.',
  ]
    .filter((line): line is string => line !== null)
    .join(' ');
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
  /** Same key → same paid request if a submit is retried (Higgsfield only). */
  idempotencyKey?: string;
}): Promise<AiVideoClipResult> {
  // A clip already requested is collected from the service that took it,
  // whichever service new clips go to now.
  const existing = input.existingRequestId ?? null;
  if (existing?.startsWith(HF_PREFIX)) return generateHiggsfieldClip({ ...input, existingRequestId: existing.slice(HF_PREFIX.length) });
  if (existing) return generateMuapiClip(input);
  return aiVideoProvider() === 'higgsfield' ? generateHiggsfieldClip(input) : generateMuapiClip(input);
}

async function generateHiggsfieldClip(input: {
  prompt: string;
  existingRequestId?: string | null;
  budgetMs?: number;
  idempotencyKey?: string;
}): Promise<AiVideoClipResult> {
  const apiKey = higgsfieldKey();
  if (!apiKey) return { status: 'failed', reason: 'the Higgsfield key is not set (it must look like id:secret)' };
  const model = higgsfieldModel();
  const deadline = Date.now() + (input.budgetMs ?? 90_000);
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Authorization: `Key ${apiKey}` };

  try {
    let requestId = input.existingRequestId ?? null;
    if (!requestId) {
      const submit = await fetchJson(
        `${HF_BASE_URL}/${model}/text-to-video`,
        {
          method: 'POST',
          headers: input.idempotencyKey ? { ...headers, 'Idempotency-Key': input.idempotencyKey } : headers,
          body: JSON.stringify({
            prompt: input.prompt,
            aspect_ratio: '9:16',
            duration: clipSeconds(),
            resolution: '720p',
            // The renderer adds the voice-over and music itself.
            generate_audio: false,
          }),
        },
        30_000,
      );
      if (!submit.ok) {
        const why =
          submit.status === 401 || submit.status === 403
            ? 'the Higgsfield key was refused'
            : submit.status === 402
              ? 'the Higgsfield account is out of credits'
              : submit.status === 429
                ? 'Higgsfield is busy (too many requests)'
                : `Higgsfield answered ${submit.status}`;
        console.error('[ai-video-clip] higgsfield submit failed', submit.status, JSON.stringify(submit.body).slice(0, 300));
        return { status: 'failed', reason: why };
      }
      requestId = typeof submit.body?.request_id === 'string' ? submit.body.request_id : null;
      if (!requestId) return { status: 'failed', reason: 'Higgsfield did not return a request id' };
    }

    while (Date.now() + POLL_EVERY_MS < deadline) {
      await new Promise((resolve) => setTimeout(resolve, POLL_EVERY_MS));
      const poll = await fetchJson(`${HF_BASE_URL}/requests/${encodeURIComponent(requestId)}/status`, { headers }, 20_000).catch(() => null);
      if (!poll) continue;
      if (!poll.ok) {
        if (poll.status >= 500 || poll.status === 429) continue;
        console.error('[ai-video-clip] higgsfield poll failed', poll.status, JSON.stringify(poll.body).slice(0, 300));
        return { status: 'failed', reason: `Higgsfield answered ${poll.status} while checking the clip` };
      }
      const status = String(poll.body?.status ?? '').toLowerCase();
      if (HF_FAILURE.has(status)) {
        console.error('[ai-video-clip] higgsfield generation ended without a clip', status);
        return {
          status: 'failed',
          reason: status === 'nsfw' ? 'the video model refused this prompt as unsafe' : 'the video model could not make this clip',
        };
      }
      if (status === 'completed') {
        const url = poll.body?.video?.url;
        const buffer = typeof url === 'string' && httpsOrLocal(url) ? await download(url) : null;
        return buffer
          ? { status: 'ready', buffer, requestId: HF_PREFIX + requestId, model }
          : { status: 'failed', reason: 'the finished clip could not be downloaded' };
      }
    }
    return { status: 'pending', requestId: HF_PREFIX + requestId, model };
  } catch (err) {
    console.error('[ai-video-clip] higgsfield threw', err);
    return { status: 'failed', reason: err instanceof Error ? err.message.slice(0, 120) : 'unexpected error' };
  }
}

/** https only — except against a local stand-in server (tests), which is plain http by nature. */
function httpsOrLocal(url: string): boolean {
  return /^https:\/\//.test(url) || (/^http:\/\/localhost[:/]/.test(url) && /^http:\/\/localhost/.test(HF_BASE_URL));
}

async function generateMuapiClip(input: {
  prompt: string;
  existingRequestId?: string | null;
  budgetMs?: number;
}): Promise<AiVideoClipResult> {
  const apiKey = process.env.MUAPI_API_KEY;
  if (!apiKey) return { status: 'failed', reason: 'MUAPI_API_KEY is not set' };
  const model = muapiModel();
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
