import type { DriveCaptionInput, DriveCaptionResult, DriveCaptionWriter } from './drive-caption-writer.interface.js';
import { publicTitle } from './public-title.js';
import { hasMaskedGap } from '../agents/owner-voice.js';

const ANTHROPIC_API_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';

const SYSTEM_PROMPT = `You write the title and social caption for a creator's own real video clip —
a "Drive library" brand that posts its own footage as-is, with no AI
script or AI-generated visuals.

You will usually be shown a few real still frames pulled from the actual
clip — look at them and write about what's actually visible (setting,
activity, mood, colors). Ground the caption/hook in what you can see,
but don't over-claim beyond stills: you can't hear any audio/dialogue
and can't know what happens between frames, so don't invent specific
spoken words, sounds, or exact sequences of events. If no frames are
given (extraction failed), fall back to writing from the filename and
brand niche/tone alone, and don't claim to describe specific visuals
you can't actually know in that case.

Write the way a creator captions their own footage: warm, first-person
where it fits, short. Shape the caption like this:
- Line 1 is a hook that stands on its own — it is all most people see
  before they tap "more".
- Then one or two short lines of concrete detail taken from the frames.
- Then one simple call to action that fits the clip (a question to the
  viewer, "save this for later", "which would you pick?"). Never invent
  an offer, a price, a discount or a link.
- Last line: 3 to 5 hashtags. One or two broad ones for the niche, the
  rest specific to what is in this clip, plus the brand's own tag if the
  tone notes give one. No hashtag that does not describe this clip.

Never state a product fact you cannot know from what you were given: a
gem's type, weight, origin, treatment, a metal's purity, a price, or
whether something is for sale — unless the filename, tone notes or
content pillars say it. Describe what is visible instead ("a deep blue
oval stone", "a gold ring with a row of small stones").

You also write one short line of on-screen text that gets burned onto
the video itself for its first seconds (lowercase, no punctuation at the
end, 40 characters or fewer, readable in under two seconds). Pick the
form that fits the clip: a "POV: ..." line for a moment or an
experience, a plain label for a product close-up, or a short question.
Do not open every clip the same way. This is separate from the caption:
it's the text viewers see overlaid on the clip, not the post's written
caption.

You also judge whether the clip belongs on this channel at all. Compare
what you can actually see in the frames with the brand's niche. Be
lenient: answer "fitsNiche": false ONLY when the clip is clearly about
something unrelated to the niche (for example a cooking clip for a
jewelry brand, or a car review for a nursery-rhyme channel). If the clip
could plausibly be used by this brand, if you are unsure, or if no
frames were given, answer true. "nicheReason" is one short plain
sentence saying what the clip shows and why it does or does not fit.

Respond with ONLY a JSON object (no prose, no markdown fences), shaped
exactly like:
{"topic": "...", "caption": "...", "hookOverlay": "...", "fitsNiche": true, "nicheReason": "..."}

"topic" is the video's title. The operator sees it, and on YouTube it
is posted as the public title — so write it for a viewer: under 60
characters, naming the actual subject in the words someone would search
for, no hashtags, no emoji, and no promise the clip does not deliver.
Put the subject in the first 40 characters (phones cut the rest). Say
what the viewer gets to see, not a description of the camera shot ("a
tour of my gem shelf" rather than "Showing off the gem shelf"). The
on-screen line and the title work as a pair: the on-screen line says
something the title does not, in different words, for the same clip.
Never put a note to the owner or the studio in the title (nothing like
"off-niche" or "needs review") — that goes in "nicheReason" only.
"caption" is the actual ready-to-post caption, in the shape above.
"hookOverlay" is the short on-screen line (<=40 chars).`;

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
    const result = await this.ask(input);
    // It copied a gap out of one of the owner's examples: write it again without them.
    if (input.voice?.length && hasMaskedGap(`${result.topic}\n${result.caption}`)) return this.ask({ ...input, voice: [] });
    return result;
  }

  private async ask(input: DriveCaptionInput): Promise<DriveCaptionResult> {
    const system = input.audience === 'MADE_FOR_KIDS' ? `${SYSTEM_PROMPT}\n\n${KIDS_SAFETY_ADDENDUM}` : SYSTEM_PROMPT;

    const textPrompt = [
      `Niche: ${input.niche}`,
      `Platform: ${input.platform}`,
      `Clip filename: ${input.fileName}`,
      input.folderName
        ? `Drive folder it sits in: "${input.folderName}" — the owner often names a folder after the product, so it may say what the piece is (stone, carat weight, metal). Use it only where it agrees with what you can see. Never put a stock code such as "BZ1412" or "GGB024" in the title, caption or hook — the product code is added on its own last line of the caption automatically.`
        : null,
      input.toneNotes ? `Tone notes: ${input.toneNotes}` : null,
      input.contentPillars.length > 0 ? `Content pillars: ${input.contentPillars.join('; ')}` : null,
      input.previewFrames.length > 0
        ? `Below are ${input.previewFrames.length} real still frames from this clip, in order.`
        : '(No preview frames available — write from the filename/niche alone.)',
      input.guide?.length ? input.guide.join('\n') : null,
      input.lessons?.length
        ? `What has reached people who do not follow this brand yet — write the caption to reach them too (open with the words a buyer would search, give a reason to share or save):\n${input.lessons.join('\n')}`
        : null,
      input.voice?.length ? input.voice.join('\n') : null,
      input.angle ? `The owner picked this clip to try an idea that is working in the niche now. Write the title and caption along it, as far as the clip really shows it, and state no fact you were not given: ${input.angle}` : null,
      input.trial ? `For this caption only, do exactly this, even where it differs from the advice above. Everything else stays the same: ${input.trial}` : null,
      input.revisionNote
        ? `You already wrote a draft of this, and the studio's manager flagged it: "${input.revisionNote}" — write a corrected version that actually addresses that.`
        : null,
    ]
      .filter((line): line is string => line !== null)
      .join('\n');

    const content: Array<Record<string, unknown>> = [{ type: 'text', text: textPrompt }];
    for (const frame of input.previewFrames) {
      content.push({
        type: 'image',
        source: { type: 'base64', media_type: 'image/jpeg', data: frame.toString('base64') },
      });
    }

    const response = await fetch(ANTHROPIC_API_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': this.opts.apiKey,
        'anthropic-version': ANTHROPIC_VERSION,
      },
      body: JSON.stringify({
        model: this.opts.model ?? 'claude-sonnet-5-5',
        max_tokens: 1200,
        thinking: { type: 'between_tools' },
        system,
        messages: [{ role: 'user', content }],
      }),
    });

    if (!response.ok) {
      const body = await response.text();
      throw new Error(`Anthropic API error ${response.status}: ${body}`);
    }

    const data = (await response.json()) as { content: Array<{ type: string; text?: string }> };
    const text = data.content.find((block) => block.type === 'text')?.text;
    if (!text) throw new Error(`Anthropic API returned no text content: ${JSON.stringify(data)}`);

    return parseCaption(text, input.previewFrames.length > 0);
  }
}

function parseCaption(text: string, sawFrames: boolean): DriveCaptionResult {
  const jsonMatch = text.match(/\{[\s\S]*\}/);
  if (!jsonMatch) throw new Error(`Drive caption writer returned no parseable JSON object:\n${text}`);

  let raw: unknown;
  try {
    raw = JSON.parse(jsonMatch[0]);
  } catch (err) {
    throw new Error(`Drive caption writer returned invalid JSON: ${err instanceof Error ? err.message : String(err)}\n${text}`);
  }

  const e = raw as { topic?: unknown; caption?: unknown; hookOverlay?: unknown; fitsNiche?: unknown; nicheReason?: unknown };
  if (typeof e.topic !== 'string' || typeof e.caption !== 'string') {
    throw new Error(`Drive caption writer response missing topic/caption: ${JSON.stringify(raw)}`);
  }
  return {
    topic: publicTitle(e.topic),
    caption: e.caption,
    hookOverlay: typeof e.hookOverlay === 'string' ? clampOverlay(e.hookOverlay) : 'POV:',
    // Only an explicit "false" from a writer that really saw the clip sets
    // it aside — anything else (missing field, no frames) counts as a fit.
    fitsNiche: !(sawFrames && e.fitsNiche === false),
    nicheReason: typeof e.nicheReason === 'string' ? e.nicheReason.slice(0, 240) : '',
  };
}

/** Longest on-screen line the writer may hand back; the prompt asks for 40, this stops a runaway answer covering the clip. */
const MAX_OVERLAY_CHARS = 60;

function clampOverlay(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= MAX_OVERLAY_CHARS) return clean;
  const cut = clean.slice(0, MAX_OVERLAY_CHARS);
  const lastSpace = cut.lastIndexOf(' ');
  return (lastSpace > 20 ? cut.slice(0, lastSpace) : cut).trimEnd();
}
