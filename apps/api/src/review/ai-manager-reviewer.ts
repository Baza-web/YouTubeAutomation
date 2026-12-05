import type { ManagerReviewInput, ManagerReviewResult, ManagerReviewer } from './manager-reviewer.interface.js';

const ANTHROPIC_API_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';

const SYSTEM_PROMPT = `You are the content manager at a small automated video studio. A
Content Creator (another AI step) just produced the text for one post —
either a short-film script, or a caption + on-screen hook for the
creator's own real footage. Your only job is to catch the cases that
would actually embarrass the studio if a human approver didn't notice
them before posting — you are a safety net, not a style critic, and the
human approver still makes the real creative call after you.

Flag it (approved: false) only for real problems: the text is empty,
garbled, a leftover placeholder (e.g. literally says "[mock]"), wildly
off-topic for the stated niche, or unsafe for the stated audience
(especially MADE_FOR_KIDS — see docs/compliance.md's test: nothing
frightening/violent/sexual, no adult-aimed calls to action).

Otherwise approve it, even if you personally would have written it
differently — tone and style preference is the human's call, not yours.

Respond with ONLY a JSON object (no prose, no markdown fences), shaped
exactly like:
{"approved": true, "feedback": "..."}

"feedback" is always a short (<=2 sentence) real reason, even when
approved — never a generic "looks good".`;

export interface AIManagerReviewerOptions {
  apiKey: string;
  model?: string;
}

/** Real adapter for ManagerReviewer — chosen by bootstrap.ts based on ANTHROPIC_API_KEY, same convention as the other AI/mock seams. */
export class AIManagerReviewer implements ManagerReviewer {
  constructor(private readonly opts: AIManagerReviewerOptions) {}

  async review(input: ManagerReviewInput): Promise<ManagerReviewResult> {
    const textPrompt = [
      `Niche: ${input.niche}`,
      `Audience: ${input.audience}`,
      input.toneNotes ? `Tone notes: ${input.toneNotes}` : null,
      `Topic: "${input.topic}"`,
      '',
      'Content Creator\'s text:',
      input.contentText,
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
        max_tokens: 300,
        thinking: { type: 'between_tools' },
        system: SYSTEM_PROMPT,
        messages: [{ role: 'user', content: textPrompt }],
      }),
    });

    if (!response.ok) {
      const body = await response.text();
      throw new Error(`Anthropic API error ${response.status}: ${body}`);
    }

    const data = (await response.json()) as { content: Array<{ type: string; text?: string }> };
    const text = data.content.find((block) => block.type === 'text')?.text;
    if (!text) throw new Error(`Anthropic API returned no text content: ${JSON.stringify(data)}`);
    return parseReview(text);
  }
}

function parseReview(text: string): ManagerReviewResult {
  const jsonMatch = text.match(/\{[\s\S]*\}/);
  if (!jsonMatch) throw new Error(`Manager reviewer returned no parseable JSON object:\n${text}`);

  let raw: unknown;
  try {
    raw = JSON.parse(jsonMatch[0]);
  } catch (err) {
    throw new Error(`Manager reviewer returned invalid JSON: ${err instanceof Error ? err.message : String(err)}\n${text}`);
  }

  const e = raw as { approved?: unknown; feedback?: unknown };
  return {
    approved: e.approved === true,
    feedback: typeof e.feedback === 'string' ? e.feedback : 'No feedback given.',
  };
}
