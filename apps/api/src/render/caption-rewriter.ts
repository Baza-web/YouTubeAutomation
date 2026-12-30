import type { Audience, Platform } from '@baza/shared';
import { hasMaskedGap } from '../agents/owner-voice.js';

/**
 * The "AI caption" box on every video waiting for approval: the owner types
 * what they want the caption to say, in any rough form, and this turns it
 * into a finished, ready-to-post caption in the brand's voice.
 *
 * The owner's words are the substance. The model's job is wording, not
 * content — it must not add facts, prices, offers or claims the owner did
 * not write. Frames from the clip (when there are any) are only there so
 * the result does not contradict what is actually on screen.
 *
 * Same raw-HTTP adapter shape and model as the other writers here
 * (ai-drive-caption-writer.ts), chosen by ANTHROPIC_API_KEY presence; with
 * no key it falls back to a tidy-up of the owner's own words so the box
 * still works locally.
 */

const ANTHROPIC_API_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';

/** Longest caption any of the platforms here accepts comfortably (Instagram's limit is 2,200). */
export const MAX_CAPTION_CHARS = 2000;
/** Longest note the owner can give the rewriter. */
export const MAX_CAPTION_NOTES_CHARS = 1500;

const SYSTEM_PROMPT = `You rewrite the social-media caption for one short video, for the
person who owns the channel.

They give you their own words — notes, points, a rough draft, in any
language or level of polish. Those words are the substance of the
caption. Your job is the wording:

- Say what they said. Keep every fact, name, price, offer, date and
  call to action exactly as they gave it.
- Do not add facts, claims, prices, offers, guarantees or details they
  did not write. If their notes are thin, write a short caption rather
  than padding it with invented specifics.
- Write it in the brand's voice (niche and tone notes are given), ready
  to post as-is on the stated platform: a strong first line, short
  lines, natural language.
- If their notes contain no call to action, do not invent an offer; a
  simple question to the viewer is fine.
- End with 3 to 6 relevant hashtags, unless their notes say otherwise.
  If they gave hashtags, use theirs.
- If their notes include an instruction about style or length ("make it
  shorter", "no emojis", "more formal"), follow it.
- Write in the same language as their notes.

You may also be shown the current caption and a few still frames from
the video. Use them only as background, so the new caption does not
contradict what is on screen. The owner's words always win over both.

Respond with ONLY the caption text — no quotes around it, no preamble,
no explanation.`;

const KIDS_SAFETY_ADDENDUM = `This brand is MADE FOR KIDS (COPPA — under-13 audience). The caption must
avoid anything frightening, violent, or sexual; no calls to action aimed
at adults (no "comment below", no external links); no personalized-ad-
style language. If the owner's notes ask for any of those, leave that
part out.`;

export interface CaptionRewriteInput {
  /** What the owner typed in the "AI caption" box. */
  ownerNotes: string;
  currentCaption: string | null;
  topic: string;
  niche: string;
  audience: Audience;
  toneNotes: string | null;
  contentPillars: string[];
  platform: Platform;
  /** A few JPEG stills from the clip, when it could be read. May be empty. */
  previewFrames: Buffer[];
  /** What the business agreed this brand is and may claim (agents/marketing-guide.ts). */
  guide?: string[];
  /** How the owner writes, learned from their own edits (agents/owner-voice.ts). */
  voice?: string[];
}

export function isCaptionRewriterReal(): boolean {
  return !!process.env.ANTHROPIC_API_KEY;
}

export async function rewriteCaption(input: CaptionRewriteInput): Promise<string> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return tidyOwnWords(input);

  const system = input.audience === 'MADE_FOR_KIDS' ? `${SYSTEM_PROMPT}\n\n${KIDS_SAFETY_ADDENDUM}` : SYSTEM_PROMPT;
  const textPrompt = [
    `Niche: ${input.niche}`,
    `Platform: ${input.platform}`,
    `Working title: ${input.topic}`,
    input.toneNotes ? `Tone notes: ${input.toneNotes}` : null,
    input.contentPillars.length > 0 ? `Content pillars: ${input.contentPillars.join('; ')}` : null,
    input.guide?.length ? input.guide.join('\n') : null,
    input.voice?.length ? input.voice.join('\n') : null,
    input.currentCaption ? `Current caption (background only):\n${input.currentCaption}` : null,
    input.previewFrames.length > 0
      ? `Below the notes are ${input.previewFrames.length} still frames from the video (background only).`
      : null,
    `The owner's words — write the caption from these:\n${input.ownerNotes}`,
  ]
    .filter((line): line is string => line !== null)
    .join('\n\n');

  const content: Array<Record<string, unknown>> = [{ type: 'text', text: textPrompt }];
  for (const frame of input.previewFrames) {
    content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: frame.toString('base64') } });
  }

  const response = await fetch(ANTHROPIC_API_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': ANTHROPIC_VERSION },
    body: JSON.stringify({
      model: 'claude-sonnet-5-5',
      max_tokens: 1200,
      thinking: { type: 'between_tools' },
      system,
      messages: [{ role: 'user', content }],
    }),
    signal: AbortSignal.timeout(45_000),
  });
  if (!response.ok) {
    console.error('[caption-rewriter] API error', response.status, (await response.text()).slice(0, 300));
    throw new Error('The caption could not be written just now. Please try again in a moment.');
  }

  const data = (await response.json()) as { stop_reason?: string; content: Array<{ type: string; text?: string }> };
  if (data.stop_reason === 'refusal') {
    throw new Error('The AI would not write a caption from those words. Try wording it differently.');
  }
  const text = data.content.find((block) => block.type === 'text')?.text?.trim();
  if (!text) throw new Error('The caption came back empty. Please try again.');
  if (input.voice?.length && hasMaskedGap(text)) return rewriteCaption({ ...input, voice: [] });
  return clean(text);
}

/** Strips wrapping quotes / code fences a model sometimes adds, and keeps it inside the platforms' limits. */
function clean(text: string): string {
  let out = text.replace(/^```[a-z]*\n?/i, '').replace(/\n?```$/, '').trim();
  if (/^["“].*["”]$/s.test(out)) out = out.slice(1, -1).trim();
  return out.slice(0, MAX_CAPTION_CHARS);
}

/** No AI key: the owner's own words, tidied, with one hashtag from the niche. Never invents anything. */
function tidyOwnWords(input: CaptionRewriteInput): string {
  const words = input.ownerNotes.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  const sentence = words.charAt(0).toUpperCase() + words.slice(1);
  const tag = input.niche.replace(/[^\p{L}\p{N}]+/gu, '');
  const hasTags = /#[\p{L}\p{N}_]+/u.test(sentence);
  return clean(hasTags || !tag ? sentence : `${sentence}\n\n#${tag}`);
}
