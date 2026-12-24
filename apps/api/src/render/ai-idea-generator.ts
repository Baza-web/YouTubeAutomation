import { PLATFORMS } from '@baza/shared';
import type { Idea, IdeaGenerator, MoodboardContext } from './idea-generator.interface.js';
import { publicTitle } from './public-title.js';
import { hasMaskedGap } from '../agents/owner-voice.js';
import { ideaMemoryBrief, topicsToAvoid } from '../agents/idea-memory.js';

const ANTHROPIC_API_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';

const SYSTEM_PROMPT = `You are the brainstorming agent for an automated content studio. Given a
brand's niche, audience, tone, content pillars, and a list of competitor
links for inspiration, generate short-form video ideas for its enabled
social platforms.

Respond with ONLY a JSON array (no prose, no markdown fences), each
element shaped exactly like:
{"topic": "...", "caption": "...", "platform": "YOUTUBE"}

"topic" is a one-line title for the short/reel; on YouTube it is posted
as the public title, so keep it under 60 characters (YouTube refuses
over 100), put the subject in the first 40 characters, and use the
words someone would search for (no hashtags, no emoji, no notes to the
studio). "caption" is the
actual social-post caption text, ready to post as-is: a first line that
works as a hook on its own, one or two short lines of substance, one
simple call to action, then 3 to 5 hashtags on the last line (one or
two broad for the niche, the rest specific to this idea). "platform"
must be one of the brand's enabled platforms, exactly as given.

Every idea must sit squarely inside the brand's niche as written — if
an idea would not obviously belong on a channel about that niche, drop
it. Within the niche, every idea must be distinct from the others in
the same batch and from the content pillars' most obvious treatment:
look for a fresh angle, not a repeat. You are given competitor links
only as names for a sense of the niche; you cannot open them, so do not
claim to know what they posted, and never copy a competitor's idea.
Do not invent product facts, prices, offers or guarantees.

You may also be given this brand's own history: ideas already made, ideas
the owner approved, ideas the owner rejected (sometimes with a note), ideas
the owner swapped out without deciding, and a short note on what the brand
uses and turns down. Learn from it:
- Never offer an idea that is on the already-made, rejected or swapped-out
  lists, and never a reworded version of one. Every idea must be new.
- A rejected idea is a "no" to that idea. Several rejected ideas of the
  same kind, with nothing like them approved, is a "no" to that kind:
  stay away from it. One reject alone says nothing about a kind.
- Lean toward the kinds of idea the owner approved, with a fresh subject
  each time.
You may also be given what this channel's POSTED videos showed: which
did better or worse than the channel's own other videos, and why. Use it:
write the next ideas, titles and captions the way the stronger videos were
written, and steer away from what the weaker ones did. Early evidence is a
hint, not a rule.
The history never widens the niche: an idea outside the niche is still
out, whatever was approved before.`;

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
      ...ideaMemoryBrief(context.memory),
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
        max_tokens: 2500,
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

    // A plain last check on the answer: an idea whose title is word for
    // word one the brand already has, rejected or swapped out is dropped.
    const avoid = topicsToAvoid(context.memory);
    const seen = new Set<string>();
    return parseIdeas(text, context.enabledPlatforms).filter((idea) => {
      const key = idea.topic.trim().toLowerCase().replace(/\s+/g, ' ');
      if (avoid.has(key) || seen.has(key)) return false;
      // A gap copied out of one of the owner's example captions.
      if (hasMaskedGap(`${idea.topic}\n${idea.caption}`)) return false;
      seen.add(key);
      return true;
    });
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
    return { topic: publicTitle(e.topic), caption: e.caption, platform };
  });
}
