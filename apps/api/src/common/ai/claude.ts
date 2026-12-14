/**
 * One place the background agents ask Claude from. Same raw-HTTP shape as
 * the writers in render/, plus a short ladder of models: the first one
 * named is asked first, and if it cannot answer (not available to this
 * API key, declined, timed out, overloaded) the next one is asked. The
 * last rung is the model and request shape the rest of this app already
 * uses in production, so an agent never ends up with no answer just
 * because a newer model was unavailable.
 *
 * Returns the text together with the model that actually wrote it, so the
 * caller can record who gave a verdict.
 */

const ANTHROPIC_API_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

export type ClaudeContent = string | Array<Record<string, unknown>>;

export interface ClaudeAsk {
  apiKey: string;
  /** Asked in this order; the first that answers wins. */
  models: string[];
  system: string;
  content: ClaudeContent;
  maxTokens: number;
  effort?: 'low' | 'medium' | 'high';
  /** Per model. */
  timeoutMs?: number;
  label: string;
  /**
   * Server tools run by the API itself (web search, web fetch). When set,
   * a paused turn is resumed a few times, and the answer carries what the
   * tools returned so the caller can check every link the model cites
   * against pages it was really shown.
   */
  tools?: Array<Record<string, unknown>>;
}

export interface ClaudeUsage {
  inputTokens: number;
  outputTokens: number;
  webSearches: number;
  webFetches: number;
}

export interface ClaudeAnswer {
  text: string;
  model: string;
  usage: ClaudeUsage;
  /** Everything the server tools returned, serialised — empty when no tools ran. */
  toolEvidence: string;
}

/** Models whose thinking is always on and is steered with `effort` (no `thinking` field is sent). */
const ALWAYS_THINKING = /^claude-(fable|mythos|opus)-5/;

function bodyFor(model: string, ask: ClaudeAsk): { body: Record<string, unknown>; beta: string | null } {
  const base = {
    model,
    max_tokens: ask.maxTokens,
    system: ask.system,
    messages: [{ role: 'user', content: ask.content }],
  };
  if (ALWAYS_THINKING.test(model)) {
    // If the model's safety check declines, the API itself retries on its
    // own fallback model inside the same request.
    return { body: { ...base, output_config: { effort: ask.effort ?? 'medium' }, fallbacks: 'default' }, beta: FALLBACK_BETA };
  }
  // The shape every other writer in this app sends to claude-sonnet-5-5.
  return { body: { ...base, thinking: { type: 'between_tools' } }, beta: null };
}

type Block = { type: string; text?: string; citations?: Array<{ url?: string; title?: string }> } & Record<string, unknown>;
type ApiResponse = {
  model?: string;
  stop_reason?: string;
  content?: Block[];
  container?: { id?: string } | null;
  usage?: { input_tokens?: number; output_tokens?: number; server_tool_use?: { web_search_requests?: number; web_fetch_requests?: number } };
};

/** One HTTP request, with one retry when the API is busy. 'next' = give up on this model. */
async function post(model: string, ask: ClaudeAsk, body: Record<string, unknown>, beta: string | null): Promise<ApiResponse | 'next'> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let response: Response;
    try {
      response = await fetch(ANTHROPIC_API_URL, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': ask.apiKey,
          'anthropic-version': ANTHROPIC_VERSION,
          ...(beta ? { 'anthropic-beta': beta } : {}),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(ask.timeoutMs ?? 60_000),
      });
    } catch (err) {
      console.error(`[claude] ${ask.label}: ${model} did not answer`, err instanceof Error ? err.message : err);
      return 'next';
    }
    if (response.ok) return (await response.json()) as ApiResponse;
    const detail = (await response.text().catch(() => '')).slice(0, 300);
    console.error(`[claude] ${ask.label}: ${model} answered ${response.status}`, detail);
    // Busy or briefly broken: one more try on the same model. Anything else
    // (not allowed, unknown model, bad request) will not improve by repeating.
    const worthRetrying = response.status === 429 || response.status >= 500;
    if (!worthRetrying || attempt === 1) return 'next';
    await new Promise((resolve) => setTimeout(resolve, 2500));
  }
  return 'next';
}

async function askOne(model: string, ask: ClaudeAsk): Promise<ClaudeAnswer | 'next'> {
  const { body, beta } = bodyFor(model, ask);
  if (ask.tools?.length) body.tools = ask.tools;
  const messages = body.messages as Array<Record<string, unknown>>;
  const usage: ClaudeUsage = { inputTokens: 0, outputTokens: 0, webSearches: 0, webFetches: 0 };
  const evidence: string[] = [];
  let container: string | undefined;
  let data: ApiResponse | 'next' = 'next';

  // A turn that uses server tools can pause; it is resumed by sending the
  // paused answer back unchanged (no extra "continue" message).
  for (let resume = 0; resume < 4; resume += 1) {
    data = await post(model, ask, container ? { ...body, container } : body, beta);
    if (data === 'next') return 'next';
    usage.inputTokens += data.usage?.input_tokens ?? 0;
    usage.outputTokens += data.usage?.output_tokens ?? 0;
    usage.webSearches += data.usage?.server_tool_use?.web_search_requests ?? 0;
    usage.webFetches += data.usage?.server_tool_use?.web_fetch_requests ?? 0;
    if (data.container?.id) container = data.container.id;
    for (const block of data.content ?? []) {
      if (block.type !== 'text') evidence.push(JSON.stringify(block));
    }
    if (data.stop_reason !== 'pause_turn') break;
    messages.push({ role: 'assistant', content: data.content ?? [] });
  }
  if (data === 'next') return 'next';

  if (data.stop_reason === 'refusal') {
    console.error(`[claude] ${ask.label}: ${model} declined`);
    return 'next';
  }
  if (data.stop_reason === 'pause_turn') {
    console.error(`[claude] ${ask.label}: ${model} was still working after several resumes`);
    return 'next';
  }
  const text = (data.content ?? []).filter((block) => block.type === 'text').map((block) => block.text ?? '').join('');
  if (!text.trim()) {
    console.error(`[claude] ${ask.label}: ${model} returned no text (stop_reason ${data.stop_reason})`);
    return 'next';
  }
  return { text, model: data.model || model, usage, toolEvidence: evidence.join('\n') };
}

export async function askClaude(ask: ClaudeAsk): Promise<ClaudeAnswer | null> {
  for (const model of ask.models) {
    const answer = await askOne(model, ask);
    if (answer !== 'next') return answer;
  }
  return null;
}

/** The first `{ … }` in a model's answer, parsed — or null. Never throws. */
export function firstJsonObject(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

/**
 * Which models an agent asks, best first. `envName` lets the owner pin one
 * (for cost, or to try a newer model) without a code change; the proven
 * production model is always kept as the last rung.
 */
export function modelLadder(envName: string, preferred: string): string[] {
  const pinned = process.env[envName]?.trim();
  const ladder = [pinned || preferred, 'claude-sonnet-5-5'];
  return [...new Set(ladder)];
}
