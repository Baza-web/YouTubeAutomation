import type { Audience } from '@baza/shared';
import { askClaude, firstJsonObject, modelLadder } from '../common/ai/claude.js';

/**
 * The niche agent's one judgement: does this clip belong on this brand's
 * channel?
 *
 * It replaces the lenient "is it clearly unrelated?" question the caption
 * writer used to answer on the side. That writer's job is to find a way to
 * caption whatever it is given — which is exactly why a gemstone filmed in
 * a garden was being written up as a "travel find". Here nothing is being
 * captioned: the only question is whether the main subject of the footage
 * is the subject the owner set for the brand.
 *
 * Three answers, not two. MATCH is loaded. NO_MATCH is set aside. UNSURE —
 * frames that do not show enough, or a real borderline — is set aside too,
 * marked as "not sure", so the owner can bring it in with one press. The
 * owner's own past rulings are shown to the agent and outrank its reading,
 * so it learns where this owner draws the line — and so are the owner's
 * approvals and rejects on the review list (clip-taste.ts), so it learns
 * what kind of clip each brand really uses.
 */

export type NicheVerdict = 'MATCH' | 'UNSURE' | 'NO_MATCH';

export interface NicheScreenInput {
  brandName: string;
  niche: string;
  audience: Audience;
  contentPillars: string[];
  fileName: string;
  /** Still frames from the clip, in order. */
  frames: Buffer[];
  /** What clips looked like that the owner brought in after the agent set them aside. */
  ownerSaidBelongs: string[];
  /** What clips looked like that the owner removed as off-niche. */
  ownerSaidNot: string[];
  /** The owner's latest approvals and rejects on the review list — what the brand really uses, and what it turned down. */
  ownerApproved?: Array<{ shows: string; note: string | null }>;
  ownerRejected?: Array<{ shows: string; note: string | null }>;
  /** What the agent has learned from all of this owner's decisions so far. */
  taste?: { uses: string; avoids: string } | null;
}

export interface NicheScreenResult {
  verdict: NicheVerdict;
  /** What the clip shows, one plain sentence. */
  sees: string;
  /** Why it does or does not belong, one plain sentence. */
  reason: string;
  /** The model that judged, or 'stand-in' when none was available. */
  model: string;
  /** True when no judge could be reached at all — the clip has not really been looked at and should be tried again later. */
  failed?: boolean;
}

export interface NicheScreener {
  screen(input: NicheScreenInput): Promise<NicheScreenResult>;
}

const SYSTEM_PROMPT = `You are the gatekeeper for one brand's video channel. The owner has named
the brand's niche. Clips come from the owner's Google Drive, which holds
footage for several different brands, so many clips will not belong here.
You are shown a few still frames from one clip and must decide whether its
main subject belongs to this brand's niche.

Answer with one of:
- "MATCH" — the main subject of the clip is clearly the subject the niche
  names.
- "NO_MATCH" — the main subject is something else.
- "UNSURE" — the frames do not show enough to tell, or it is a real
  borderline case that a reasonable owner could decide either way.

How to judge:
- Judge the subject on screen, not a mood, a setting or a story that could
  be told about it. A clip does not match because a caption could be
  written to connect it: a gemstone filmed in a garden is not travel
  content, and a car parked outside a jewellery shop is not jewellery
  content.
- Read the niche the way its owner means it. "Only" means only. The same
  subject in a closely related form still counts: for a sapphire jewellery
  brand, a loose sapphire being shown to the camera is the same subject.
- You cannot verify things a video cannot show — the exact species of a
  gemstone, whether metal is silver or white gold, where a place is. If
  the clip shows the kind of thing the niche is about, do not reject it
  over a detail you cannot check; if the detail is the whole point of the
  niche and you truly cannot tell, answer "UNSURE".
- The filename is only a hint for when the frames are unclear.
- If the owner's own past rulings are listed, they outrank your reading:
  rule the way the owner has ruled on similar clips.
- You may also be shown what the owner approved and rejected on the review
  list, and a short note on what this brand uses. Approvals show what the
  brand really posts: a clip of the same kind belongs. A reject can be
  about quality rather than subject, so one reject alone decides nothing.
  But when several rejected clips are the same kind of thing as this clip,
  and nothing like it was approved, the owner does not use that kind of
  clip on this brand: answer "NO_MATCH", and say so plainly in the reason
  ("You have rejected several clips like this one"). When the rejects and
  approvals look alike, ignore the rejects and judge on the niche.
- With no frames at all, answer "UNSURE".

"sees" is one plain sentence saying what the clip shows. "reason" is one
plain sentence, for the owner, saying why it does or does not belong —
name the niche in it. No jargon.

Respond with ONLY a JSON object, no code fence:
{"verdict":"MATCH","sees":"…","reason":"…"}`;

const clean = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').slice(0, max) : '');

export function parseNicheAnswer(text: string): Pick<NicheScreenResult, 'verdict' | 'sees' | 'reason'> | null {
  const raw = firstJsonObject(text) as { verdict?: unknown; sees?: unknown; reason?: unknown } | null;
  if (!raw) return null;
  const verdict = raw.verdict === 'MATCH' || raw.verdict === 'NO_MATCH' || raw.verdict === 'UNSURE' ? raw.verdict : null;
  if (!verdict) return null;
  return { verdict, sees: clean(raw.sees, 200), reason: clean(raw.reason, 240) };
}

const decisionLines = (entries: Array<{ shows: string; note: string | null }>) =>
  entries.map((entry) => `- ${entry.shows}${entry.note ? ` — owner's note: ${entry.note}` : ''}`).join('\n');

/** Everything the agent is told about the brand and its owner before it sees the frames. */
export function buildNicheBrief(input: Omit<NicheScreenInput, 'frames'> & { frameCount: number }): string {
  const approved = input.ownerApproved ?? [];
  const rejected = input.ownerRejected ?? [];
  return [
    `Brand: ${input.brandName}`,
    `Niche: ${input.niche}`,
    `Audience: ${input.audience === 'MADE_FOR_KIDS' ? 'made for kids' : 'general'}`,
    input.contentPillars.length ? `What the brand posts about: ${input.contentPillars.join('; ')}` : null,
    `Clip filename: ${input.fileName}`,
    input.ownerSaidBelongs.length ? `The owner brought these in after they were set aside — clips like these DO belong:\n${input.ownerSaidBelongs.map((line) => `- ${line}`).join('\n')}` : null,
    input.ownerSaidNot.length ? `The owner removed these as off-niche — clips like these do NOT belong:\n${input.ownerSaidNot.map((line) => `- ${line}`).join('\n')}` : null,
    input.taste?.uses ? `What you have learned about this brand from the owner's decisions so far — it uses: ${input.taste.uses}` : null,
    input.taste?.avoids ? `…and it turns down: ${input.taste.avoids}` : null,
    approved.length ? `The owner's latest APPROVED clips on this brand:\n${decisionLines(approved)}` : null,
    rejected.length ? `The owner's latest REJECTED clips on this brand:\n${decisionLines(rejected)}` : null,
    `Below are ${input.frameCount} still frames from the clip, in order.`,
  ]
    .filter((line): line is string => line !== null)
    .join('\n');
}

export class AINicheScreener implements NicheScreener {
  constructor(private readonly apiKey: string) {}

  async screen(input: NicheScreenInput): Promise<NicheScreenResult> {
    if (input.frames.length === 0) {
      return { verdict: 'UNSURE', sees: '', reason: 'The clip could not be opened to look at, so it was not judged.', model: '' };
    }
    const text = buildNicheBrief({ ...input, frameCount: input.frames.length });
    const content: Array<Record<string, unknown>> = [{ type: 'text', text }];
    for (const frame of input.frames) {
      content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: frame.toString('base64') } });
    }

    const answer = await askClaude({
      apiKey: this.apiKey,
      models: modelLadder('NICHE_AGENT_MODEL', 'claude-opus-5-5'),
      system: SYSTEM_PROMPT,
      content,
      maxTokens: 3000,
      effort: 'low',
      timeoutMs: 40_000,
      label: `niche check ${input.brandName}`,
    });
    const parsed = answer ? parseNicheAnswer(answer.text) : null;
    // No answer is not a "no": the clip is held as "not sure" rather than
    // loaded unchecked or thrown out unjudged.
    if (!answer || !parsed) {
      return { verdict: 'UNSURE', sees: '', reason: 'The niche agent could not get an answer for this clip just now.', model: '', failed: true };
    }
    return { ...parsed, model: answer.model };
  }
}

/**
 * No ANTHROPIC_API_KEY means no real judge. Everything counts as a match,
 * except a filename that says otherwise — which lets the whole flow be
 * exercised locally.
 */
export class MockNicheScreener implements NicheScreener {
  async screen(input: NicheScreenInput): Promise<NicheScreenResult> {
    if (/off[-_ ]?topic/i.test(input.fileName)) {
      return { verdict: 'NO_MATCH', sees: `[stand-in] "${input.fileName}"`, reason: `[stand-in] Does not look like ${input.niche} content.`, model: 'stand-in' };
    }
    if (/unsure/i.test(input.fileName)) {
      return { verdict: 'UNSURE', sees: `[stand-in] "${input.fileName}"`, reason: `[stand-in] Could not tell whether this is ${input.niche} content.`, model: 'stand-in' };
    }
    return { verdict: 'MATCH', sees: `[stand-in] "${input.fileName}"`, reason: `[stand-in] Fits ${input.niche}.`, model: 'stand-in' };
  }
}

export function buildNicheScreener(): NicheScreener {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  return apiKey ? new AINicheScreener(apiKey) : new MockNicheScreener();
}
