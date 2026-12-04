import { PLATFORMS } from '@baza/shared';
import type { Idea, IdeaGenerator, MoodboardContext } from './idea-generator.interface.js';

const ANTHROPIC_API_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';

const SYSTEM_PROMPT = `You are the brainstorming agent for an automated content studio. Given a
brand's niche, audience, tone, content pillars, and a list of competitor
links for inspiration, generate short-form video ideas for its enabled
social platforms.

Respond with ONLY a JSON array (no prose, no markdown fences), each
element shaped exactly like:
{"topic": "...", "caption": "...", "platform": "YOUTUBE"}

"topic" is a one-line working title for the short/reel. "caption" is the
actual social-post caption text (including relevant hashtags), ready to
post as-is. "platform" must be one of the brand's enabled platforms,
exactly as given. Every idea must be distinct from the others in the
same batch and from the brand's existing content pillars' usual
treatment — look for a fresh angle, not a repeat of the most obvious
one. Treat the competitor links only as a sense of what's working in
this niche right now, never copy a competitor's exact idea.`;

const KIDS_SAFETY_ADDENDUM = `This brand is MADE FOR KIDS (COPPA — under-13 audience). Every idea and
caption must avoid anything frightening, violent, or sexual; no calls to
action aimed at adults (no "comment below", no external links); no
personalized-ad-style language.`;

export interface AIIdeaGeneratorOptions {
  apiKey: string;
  model?: string;
}

/**
 * Real adapter for IdeaGenerator — the moodboard-driven brainstorm step.
 * Swaps in for MockIdeaGenerator the same way AIScriptWriter swaps in for
 * MockScriptWriter: chosen by bootstrap.ts based on ANTHROPIC_API_KEY
 * presence, never silently.
 */
export class AIIdeaGenerator implements IdeaGenerator {
  constructor(private readonly opts: AIIdeaGeneratorOptions) {}

  async brainstorm(context: MoodboardContext, count: number): Promise<Idea[]> {
    const system = context.audience === 'MADE_FOR_KIDS' ? `${SYSTEM_PROMPT}\n\n${KIDS_SAFETY_ADDENDUM}` : SYSTEM_PROMPT;

    const userPrompt = [
      `Niche: ${context.niche}`,
      `Enabled platforms: ${context.enabledPlatforms.join(', ')}`,
      context.toneNotes ? `Tone notes: ${context.toneNotes}` : null,
      context.contentPillars.length > 0 ? `Content pillars: ${context.contentPillars.join('; ')}` : null,
      context.competitorLinks.length > 0 ? `Competitor links for inspiration: ${context.competitorLinks.join(', ')}` : null,
      `Generate exactly ${count} ideas.`,
    ]
      .filter((line): line is string => line !== null)
      .join('\n');

    const response = await fetch(ANTHROPIC_API_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': this.opts.apiKey,
        'anthropic-version': ANTHROPIC_VERSION,
      },
      body: JSON.stringify({
        model: this.opts.model ?? 'claude-sonnet-5-5',
        max_tokens: 1500,
        // This model thinks by default, which otherwise eats the whole
        // max_tokens budget before writing the actual JSON answer (seen in
        // prod: stop_reason "max_tokens" with only an empty "thinking"
        // block, no text block at all). The API's own error for this model
        // says "disabled" isn't a valid value here — "between_tools" is
        // (confirmed against the real API before deploying this).
        thinking: { type: 'between_tools' },
        system,
        messages: [{ role: 'user', content: userPrompt }],
      }),
    });

    if (!response.ok) {
      const body = await response.text();
      throw new Error(`Anthropic API error ${response.status}: ${body}`);
    }

    const data = (await response.json()) as { content: Array<{ type: string; text?: string }> };
    const text = data.content.find((block) => block.type === 'text')?.text;
    if (!text) throw new Error(`Anthropic API returned no text content: ${JSON.stringify(data)}`);

    return parseIdeas(text, context.enabledPlatforms);
  }
}

function parseIdeas(text: string, enabledPlatforms: MoodboardContext['enabledPlatforms']): Idea[] {
  const jsonMatch = text.match(/\[[\s\S]*\]/);
  if (!jsonMatch) throw new Error(`Idea generator returned no parseable JSON array:\n${text}`);

  let raw: unknown;
  try {
    raw = JSON.parse(jsonMatch[0]);
  } catch (err) {
    throw new Error(`Idea generator returned invalid JSON: ${err instanceof Error ? err.message : String(err)}\n${text}`);
  }

  if (!Array.isArray(raw)) throw new Error(`Idea generator JSON was not an array:\n${text}`);

  return raw.map((entry, i) => {
    const e = entry as { topic?: unknown; caption?: unknown; platform?: unknown };
    if (typeof e.topic !== 'string' || typeof e.caption !== 'string') {
      throw new Error(`Idea #${i} missing topic/caption: ${JSON.stringify(entry)}`);
    }
    const platform =
      typeof e.platform === 'string' && PLATFORMS.includes(e.platform as (typeof PLATFORMS)[number]) && enabledPlatforms.includes(e.platform as (typeof PLATFORMS)[number])
        ? (e.platform as (typeof PLATFORMS)[number])
        : enabledPlatforms[i % enabledPlatforms.length];
    return { topic: e.topic, caption: e.caption, platform };
  });
}
