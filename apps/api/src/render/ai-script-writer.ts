import type { Audience } from '@baza/shared';
import type { ScriptWriter } from './renderer.interface.js';

const ANTHROPIC_API_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';

const DIRECTOR_SYSTEM_PROMPT = `You write short-film scripts for an automated content studio. Every
script must follow lemo-opuscar's DIRECTOR.md beat structure exactly,
using these section headers, in this order, each on its own line:

HOOK (0-3s): one line/image that stops a scrolling thumb — no slow intro.
SETUP: who/what wants something, established fast.
TURN: the one thing that changes — the whole reason this film exists.
ENDING: echoes the opening image or line; land, don't trail off.
SOUND: name the ambience bed, the foley, and when music drops out before the turn.
CTA: like/follow/subscribe, brand-appropriate.
FOOTAGE: five stock-video search phrases, separated by commas.

Write the actual content for each beat (not the instructions above) in
one or two concrete sentences per beat — specific images and lines, not
generic descriptions. One subject, one goal, one turn. No stock-footage
or generic-template filler: a reader should be able to tell this script
apart from every other script for this brand.

HOOK and CTA are also shown as large on-screen text, so keep them
readable at a glance: HOOK is one sentence of 12 words or fewer, CTA is
8 words or fewer.

FOOTAGE is never spoken or shown: it only chooses the free stock clips
that play behind the voice, one after another. Give exactly five plain
English phrases of one to three words each, in the order the script
mentions things, each naming something a camera can simply film (for
example: blue sapphire ring, gemstone closeup, ocean waves). Use
everyday words a stock library would label a clip with, and name the
video's main subject in most phrases. No brand names, no people's
names, no abstract ideas, no text or logos.`;

const KIDS_SAFETY_ADDENDUM = `This content is MADE FOR KIDS (COPPA — under-13 audience). Hard
constraints, not suggestions: nothing frightening, violent, or sexual;
no calls to action aimed at adults (no "comment below", no external
links); no imitation of a real child's voice; no personalized-ad-style
language. Keep the CTA simple and brand-appropriate for a kids channel
(e.g. "sing along next time"). FOOTAGE phrases must be gentle,
child-friendly subjects only: animals, nature, toys, colours, food.`;

export interface AIScriptWriterOptions {
  apiKey: string;
  model?: string;
}

/**
 * Phase 1 real adapter for ScriptWriter: a single Claude Messages API call
 * per script, scoped to the brand's niche and audience. Swaps in for
 * MockScriptWriter without touching ContentPipelineService — see
 * docs/phase1-publishing.md for the "agent does the needful" wiring this
 * is part of.
 */
export class AIScriptWriter implements ScriptWriter {
  constructor(private readonly opts: AIScriptWriterOptions) {}

  async writeScript(topic: string, brandNiche: string, audience: Audience, revisionNote?: string, lessons?: string[]): Promise<string> {
    const system =
      audience === 'MADE_FOR_KIDS' ? `${DIRECTOR_SYSTEM_PROMPT}\n\n${KIDS_SAFETY_ADDENDUM}` : DIRECTOR_SYSTEM_PROMPT;

    // What this channel's posted videos showed — the strong ones are the model to follow.
    const learned = lessons && lessons.length ? `\n\nWhat this channel's posted videos have shown so far (follow what worked, avoid what did not):\n${lessons.join('\n')}` : '';
    const userContent = revisionNote
      ? `Brand niche: ${brandNiche}\nTopic: "${topic}"${learned}\n\nYou already wrote a draft of this script, and the studio's manager flagged it: "${revisionNote}"\n\nWrite a corrected script that actually addresses that feedback.`
      : `Brand niche: ${brandNiche}\nTopic: "${topic}"${learned}\n\nWrite the script.`;

    const response = await fetch(ANTHROPIC_API_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': this.opts.apiKey,
        'anthropic-version': ANTHROPIC_VERSION,
      },
      body: JSON.stringify({
        model: this.opts.model ?? 'claude-sonnet-5-5',
        max_tokens: 800,
        // See ai-idea-generator.ts: this model thinks by default, which
        // otherwise consumes the whole max_tokens budget before writing
        // the actual script.
        thinking: { type: 'between_tools' },
        system,
        messages: [{ role: 'user', content: userContent }],
      }),
    });

    if (!response.ok) {
      const body = await response.text();
      throw new Error(`Anthropic API error ${response.status}: ${body}`);
    }

    const data = (await response.json()) as { content: Array<{ type: string; text?: string }> };
    const text = data.content.find((block) => block.type === 'text')?.text;
    if (!text) throw new Error(`Anthropic API returned no text content: ${JSON.stringify(data)}`);
    return `[${brandNiche}] "${topic}"\n\n${text.trim()}`;
  }
}
