import type { Audience, Platform } from '@baza/shared';
import { hasFridaySaturdayWeekend } from './best-time-prior.js';
import { askClaude, firstJsonObject, modelLadder } from '../common/ai/claude.js';
import { WEEKDAY_NAMES } from './time-zone.js';

/**
 * The thinking half of the timing agent: a debate, then a ruling.
 *
 * The numbers are worked out before this runs (evidence.ts): one set of
 * scores from published research, one from the account's own results, and
 * a range the account's share is allowed to take given how much evidence
 * there is. The model is then asked to argue each side honestly — what
 * general research says for a brand like this one, what this account's own
 * numbers actually show and how far they can be trusted — and to rule:
 * how much the account's numbers should count, inside that range.
 *
 * Its power is bounded on purpose. It can adjust the general side for the
 * kind of audience (each hour by 0.6–1.4), and choose the account's share
 * within the range the evidence allows — it cannot trust eight posts as if
 * they were eighty. Every value it returns is checked. With no API key, or
 * if no model answers, the evidence decides by itself and the words are
 * written plainly from the numbers.
 */

export interface DebatePlatformInput {
  platform: Platform;
  connected: boolean;
  /** Strongest hours per weekday on each side, best first. */
  generalTop: Array<{ weekday: number; hours: number[] }>;
  accountTop: Array<{ weekday: number; hours: number[] }> | null;
  postsAnalyzed: number;
  postsMeasured: number;
  /** Posts of the last 90 days per hour of the day. */
  tried: number[];
  hasFollowerActivity: boolean;
  notes: string[];
  agreement: number | null;
  band: [number, number];
  naturalWeight: number;
}

export interface DebateInput {
  brandName: string;
  niche: string;
  audience: Audience;
  timeZone: string;
  platforms: DebatePlatformInput[];
}

export interface Boost {
  /** 0 = Sunday … 6 = Saturday */
  weekdays: number[];
  hours: number[];
  /** 0.6 … 1.4 */
  factor: number;
}

export type Confidence = 'LOW' | 'MEDIUM' | 'HIGH';

export interface Ruling {
  generalCase: string;
  accountCase: string;
  verdict: string;
  summary: string;
  /** Null when the model did not give a usable number — the evidence's own weight stands. */
  accountWeight: number | null;
  confidence: Confidence | null;
  boosts: Boost[];
}

export interface DebateOutput {
  rulings: Partial<Record<Platform, Ruling>>;
  /** The model that answered, or '' when none did. */
  judgedBy: string;
}

const SYSTEM_PROMPT = `You decide when a business should post its short videos. For each platform
you are given two sets of best hours on the audience's own clock:

- GENERAL: from large published studies of when people use the platform.
- ACCOUNT: from this one account's own numbers — how its own posts did at
  each hour compared with its usual, and (where the platform gives it) the
  hours its followers are online. It may be missing.

You also get how much account evidence there is: how many posts, how many
were measured fairly a day after publishing, which hours of the day they
went out in, and where they did clearly better or worse.

For each platform, hold a short honest debate and then rule:

1. "generalCase": the best argument for following general research for a
   brand like this — who its audience is and when they are reachable.
2. "accountCase": the best argument for following this account's own
   numbers — what they actually show. Be exact about their limits: a few
   posts, or posts that all went out at the same hours, cannot say anything
   about the hours that were never tried. If the account is not connected
   or has no numbers, say so plainly instead of inventing a case.
3. "verdict": which side wins and by how much, in plain words, and what
   would make you more sure (for example "ten more posts spread across the
   evening").
4. "accountWeight": a number inside the allowed range you are given — the
   share of the final decision that should come from the account's own
   numbers. Higher when the evidence is broad, fairly measured and
   consistent; lower when it is thin, bunched into a few hours, or noisy.
   When the two sides agree it matters little; when they disagree, this is
   the decision — think about which is more likely to be right.
5. "confidence": "LOW", "MEDIUM" or "HIGH" for the final hours.
6. "boosts": optional adjustments to the GENERAL side for this particular
   audience (young children and their parents, office workers, luxury
   buyers, night-time hobbyists …). Each names weekdays (0=Sunday …
   6=Saturday), hours (0–23) and a factor between 0.6 and 1.4. Few and
   well-reasoned, or none.
7. "summary": two sentences for the owner, who is not technical: the times
   that work best and how sure that is.

Write for a business owner: plain words, no scores, factors or jargon.
Keep each text under 60 words.

Respond with ONLY a JSON object, no code fence, shaped exactly like:
{"platforms":{"YOUTUBE":{"generalCase":"…","accountCase":"…","verdict":"…","accountWeight":0.3,"confidence":"LOW","boosts":[{"weekdays":[1,2,3,4,5],"hours":[19,20],"factor":1.2}],"summary":"…"}}}
Include every platform you were given and no others.`;

export function isTimingAnalystReal(): boolean {
  return !!process.env.ANTHROPIC_API_KEY;
}

const hoursLine = (days: Array<{ weekday: number; hours: number[] }>) =>
  days.map((day) => `- ${WEEKDAY_NAMES[day.weekday]}: ${day.hours.map((hour) => `${hour}:00`).join(', ')}`);

function describe(platform: DebatePlatformInput): string[] {
  const tried = platform.tried
    .map((count, hour) => ({ count, hour }))
    .filter((entry) => entry.count > 0)
    .map((entry) => `${entry.hour}:00 ×${entry.count}`);
  return [
    `## ${platform.platform}`,
    `Account connected: ${platform.connected ? 'yes' : 'no'}`,
    'GENERAL best hours per weekday (best first):',
    ...hoursLine(platform.generalTop),
    ...(platform.accountTop
      ? [
          'ACCOUNT best hours per weekday (best first):',
          ...hoursLine(platform.accountTop),
          `Own posts analysed: ${platform.postsAnalyzed} (${platform.postsMeasured} measured a day after publishing)`,
          `Followers' online hours available: ${platform.hasFollowerActivity ? 'yes' : 'no'}`,
          `Hours its recent posts went out in: ${tried.length ? tried.join(', ') : 'none in the last 90 days'}`,
          ...(platform.notes.length ? ['Where its own posts did clearly better or worse:', ...platform.notes.map((note) => `- ${note}`)] : ['No hour stands out clearly in its own posts yet.']),
          `The two sides agree on about ${Math.round((platform.agreement ?? 0) * 100)}% of the strongest times.`,
          `Allowed range for accountWeight: ${platform.band[0]} to ${platform.band[1]} (the evidence alone suggests ${platform.naturalWeight}).`,
        ]
      : [
          `ACCOUNT: no usable numbers (${platform.connected ? `only ${platform.postsAnalyzed} posts could be read — too few to compare hours` : 'the account is not connected'}).`,
          'accountWeight must be 0.',
        ]),
    '',
  ];
}

export async function debateBestTimes(input: DebateInput): Promise<DebateOutput> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey || input.platforms.length === 0) return { rulings: {}, judgedBy: '' };

  const lines = [
    `Brand: ${input.brandName}`,
    `Niche: ${input.niche}`,
    `Audience: ${input.audience === 'MADE_FOR_KIDS' ? 'made for kids (under 13) and their parents' : 'general audience'}`,
    `Audience time zone: ${input.timeZone}`,
    ...(input.audience === 'MADE_FOR_KIDS'
      ? ['Note: on YouTube and TikTok the GENERAL side is already the family-day curve for young children watching with a parent (morning, after nap time before dinner, weekend mornings), not adult habits. Do not adjust it for that again.']
      : []),
    ...(hasFridaySaturdayWeekend(input.timeZone)
      ? ['Note: this country\'s weekend is Friday and Saturday (work and school run Sunday to Thursday). The GENERAL side has already been moved onto that week.']
      : []),
    '',
    ...input.platforms.flatMap(describe),
  ];

  const answer = await askClaude({
    apiKey,
    // The owner asked for the strongest model on this decision; it is made
    // only when an account's evidence changes, not on every pass.
    models: modelLadder('TIMING_AGENT_MODEL', 'claude-fable-5-2'),
    system: SYSTEM_PROMPT,
    content: lines.join('\n'),
    maxTokens: 6000,
    effort: 'high',
    timeoutMs: 90_000,
    label: `timing debate ${input.brandName}`,
  });
  if (!answer) return { rulings: {}, judgedBy: '' };
  const rulings = parseDebateAnswer(answer.text, input.platforms);
  return { rulings, judgedBy: Object.keys(rulings).length ? answer.model : '' };
}

const clean = (value: unknown, max = 600) => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').slice(0, max) : '');

/** Keeps only what is well-formed and in range; anything else is dropped rather than trusted. */
export function parseDebateAnswer(text: string, platforms: Array<Pick<DebatePlatformInput, 'platform' | 'band'>>): Partial<Record<Platform, Ruling>> {
  const byPlatform = (firstJsonObject(text) as { platforms?: unknown } | null)?.platforms;
  if (!byPlatform || typeof byPlatform !== 'object') return {};

  const output: Partial<Record<Platform, Ruling>> = {};
  for (const { platform, band } of platforms) {
    const entry = (byPlatform as Record<string, unknown>)[platform];
    if (!entry || typeof entry !== 'object') continue;
    const raw = entry as Record<string, unknown>;

    const boosts: Boost[] = [];
    for (const boost of Array.isArray(raw.boosts) ? raw.boosts.slice(0, 8) : []) {
      const { weekdays, hours, factor } = (boost ?? {}) as { weekdays?: unknown; hours?: unknown; factor?: unknown };
      const days = Array.isArray(weekdays) ? weekdays.filter((day): day is number => Number.isInteger(day) && day >= 0 && day <= 6) : [];
      const hrs = Array.isArray(hours) ? hours.filter((hour): hour is number => Number.isInteger(hour) && hour >= 0 && hour <= 23) : [];
      if (days.length === 0 || hrs.length === 0 || typeof factor !== 'number' || !Number.isFinite(factor)) continue;
      boosts.push({ weekdays: days, hours: hrs, factor: Math.min(1.4, Math.max(0.6, factor)) });
    }

    const weight = typeof raw.accountWeight === 'number' && Number.isFinite(raw.accountWeight) ? Math.min(band[1], Math.max(band[0], raw.accountWeight)) : null;
    const confidence = raw.confidence === 'LOW' || raw.confidence === 'MEDIUM' || raw.confidence === 'HIGH' ? raw.confidence : null;
    const ruling: Ruling = {
      generalCase: clean(raw.generalCase),
      accountCase: clean(raw.accountCase),
      verdict: clean(raw.verdict),
      summary: clean(raw.summary, 700),
      accountWeight: weight,
      confidence,
      boosts,
    };
    if (ruling.verdict || ruling.summary || boosts.length > 0) output[platform] = ruling;
  }
  return output;
}
