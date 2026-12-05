import type { DriveCaptionInput, DriveCaptionResult, DriveCaptionWriter } from './drive-caption-writer.interface.js';

const ANTHROPIC_API_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';

const SYSTEM_PROMPT = `You write the title and social caption for a creator's own real video clip —
a "Drive library" brand that posts its own footage as-is, with no AI
script or AI-generated visuals. You have NOT seen the video, only its
filename and the brand's niche/tone/content pillars, so write something
that reads naturally for that niche without inventing specific visual
details you can't actually know (no "as you can see in this clip...",
no guessing at exact actions, colors, or people). Write the way a
creator captions their own footage: warm, first-person where it fits,
short.

You also write one short line of on-screen text that gets burned onto
the video itself, trending-reel style — almost always a "POV: ..."
hook (lowercase, no punctuation at the end, 40 characters or fewer).
This is separate from the caption: it's the text viewers see overlaid
on the clip, not the post's written caption.

Respond with ONLY a JSON object (no prose, no markdown fences), shaped
exactly like:
{"topic": "...", "caption": "...", "hookOverlay": "..."}

"topic" is a short working title (shown to the operator, not posted).
"caption" is the actual ready-to-post caption, including relevant
hashtags.
"hookOverlay" is the short on-screen "POV: ..." hook line (<=40 chars).`;

const KIDS_SAFETY_ADDENDUM = `This brand is MADE FOR KIDS (COPPA — under-13 audience). The caption must
avoid anything frightening, violent, or sexual; no calls to action aimed
at adults (no "comment below", no external links); no personalized-ad-
style language.`;

export interface AIDriveCaptionWriterOptions {
  apiKey: string;
  model?: string;
}

/** Real adapter for DriveCaptionWriter — chosen by bootstrap.ts based on ANTHROPIC_API_KEY presence, same convention as AIScriptWriter/AIIdeaGenerator. */
export class AIDriveCaptionWriter implements DriveCaptionWriter {
  constructor(private readonly opts: AIDriveCaptionWriterOptions) {}

  async write(input: DriveCaptionInput): Promise<DriveCaptionResult> {
    const system = input.audience === 'MADE_FOR_KIDS' ? `${SYSTEM_PROMPT}\n\n${KIDS_SAFETY_ADDENDUM}` : SYSTEM_PROMPT;

    const userPrompt = [
      `Niche: ${input.niche}`,
      `Platform: ${input.platform}`,
      `Clip filename: ${input.fileName}`,
      input.toneNotes ? `Tone notes: ${input.toneNotes}` : null,
      input.contentPillars.length > 0 ? `Content pillars: ${input.contentPillars.join('; ')}` : null,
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
        max_tokens: 600,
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

    return parseCaption(text);
  }
}

function parseCaption(text: string): DriveCaptionResult {
  const jsonMatch = text.match(/\{[\s\S]*\}/);
  if (!jsonMatch) throw new Error(`Drive caption writer returned no parseable JSON object:\n${text}`);

  let raw: unknown;
  try {
    raw = JSON.parse(jsonMatch[0]);
  } catch (err) {
    throw new Error(`Drive caption writer returned invalid JSON: ${err instanceof Error ? err.message : String(err)}\n${text}`);
  }

  const e = raw as { topic?: unknown; caption?: unknown; hookOverlay?: unknown };
  if (typeof e.topic !== 'string' || typeof e.caption !== 'string') {
    throw new Error(`Drive caption writer response missing topic/caption: ${JSON.stringify(raw)}`);
  }
  return { topic: e.topic, caption: e.caption, hookOverlay: typeof e.hookOverlay === 'string' ? e.hookOverlay : 'POV:' };
}
