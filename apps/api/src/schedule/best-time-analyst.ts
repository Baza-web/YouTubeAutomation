import type { Audience, Platform } from '@baza/shared';
import { WEEKDAY_NAMES } from './time-zone.js';

/**
 * The thinking half of the timing agent. The numbers (published research,
 * followers' active hours, how the account's own posts did) are worked
 * into a score per hour before this runs; the model is then shown those
 * numbers plus what the brand is and who it is for, and may nudge hours up
 * or down — a kids' channel does not peak when a luxury-jewellery one does
 * — and writes, in plain words, what it concluded and why.
 *
 * Its influence is bounded on purpose: it can scale an hour by 0.6–1.4 and
 * nothing else, every value it returns is checked, and with no API key or
 * on any failure the scores stand as computed with a plain summary.
 *
 * Same raw-HTTP adapter shape and model as the writers in render/.
 */

const ANTHROPIC_API_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';

export interface AnalystPlatformInput {
  platform: Platform;
  /** Strongest hours per weekday from the computed scores, best first. */
  topHours: Array<{ weekday: number; hours: number[] }>;
  postsAnalyzed: number;
  /** Hours where the account's own posts did clearly better or worse than its usual, when there are enough posts to say. */
  ownPostNotes: string[];
  hasFollowerActivity: boolean;
}

export interface AnalystInput {
  brandName: string;
  niche: string;
  audience: Audience;
  timeZone: string;
  platforms: AnalystPlatformInput[];
}

export interface Boost {
  /** 0 = Sunday … 6 = Saturday */
  weekdays: number[];
  hours: number[];
  /** 0.6 … 1.4 */
  factor: number;
}

export type AnalystOutput = Partial<Record<Platform, { boosts: Boost[]; summary: string }>>;

const SYSTEM_PROMPT = `You are the timing analyst for a business that posts short videos to social
media. For each platform you are shown the hours that currently score best for
this brand (already combining published research with the account's own
numbers where it has any), the brand's niche, and who its audience is.

Your job:
1. Decide whether this particular brand's audience would be reachable at
   different hours than the scores suggest — because of who they are (for
   example young children and their parents, office workers, luxury buyers,
   night-time hobbyists). If so, return "boosts": each one names weekdays
   (0=Sunday … 6=Saturday), hours (0–23, on the audience's own clock) and a
   factor between 0.6 and 1.4 to scale those hours by. Use few, well-reasoned
   boosts, or none. Never contradict the account's own numbers when they are
   based on many posts; you are refining, not replacing.
2. Write "summary": two or three plain sentences for the business owner, who
   is not technical — which times work best for this brand on this platform
   and why, and how sure that is (say plainly when it rests on general
   research because the account has few posts or no follower numbers yet).
   No jargon, no numbers like scores or factors.

Respond with ONLY a JSON object, no code fence, shaped exactly like:
{"platforms":{"INSTAGRAM":{"boosts":[{"weekdays":[1,2,3,4,5],"hours":[19,20],"factor":1.2}],"summary":"…"}}}
Include every platform you were given and no others.`;

export function isTimingAnalystReal(): boolean {
  return !!process.env.ANTHROPIC_API_KEY;
}

export async function analyseBestTimes(input: AnalystInput): Promise<AnalystOutput> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey || input.platforms.length === 0) return {};

  const lines = [
    `Brand: ${input.brandName}`,
    `Niche: ${input.niche}`,
    `Audience: ${input.audience === 'MADE_FOR_KIDS' ? 'made for kids (under 13) and their parents' : 'general audience'}`,
    `Audience time zone: ${input.timeZone}`,
    '',
    ...input.platforms.flatMap((platform) => [
      `## ${platform.platform}`,
      `Own posts analysed: ${platform.postsAnalyzed}`,
      `Followers' active hours available: ${platform.hasFollowerActivity ? 'yes' : 'no'}`,
      'Current best hours per weekday (best first):',
      ...platform.topHours.map((day) => `- ${WEEKDAY_NAMES[day.weekday]}: ${day.hours.map((hour) => `${hour}:00`).join(', ')}`),
      ...(platform.ownPostNotes.length > 0 ? ['What its own posts show:', ...platform.ownPostNotes.map((note) => `- ${note}`)] : []),
      '',
    ]),
  ];

  const response = await fetch(ANTHROPIC_API_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': ANTHROPIC_VERSION },
    body: JSON.stringify({
      model: 'claude-sonnet-5-5',
      max_tokens: 1500,
      thinking: { type: 'between_tools' },
      system: SYSTEM_PROMPT,
      messages: [{ role: 'user', content: lines.join('\n') }],
    }),
    signal: AbortSignal.timeout(45_000),
  });
  if (!response.ok) {
    console.error('[best-time-analyst] API error', response.status, (await response.text()).slice(0, 300));
    return {};
  }
  const data = (await response.json()) as { stop_reason?: string; content: Array<{ type: string; text?: string }> };
  if (data.stop_reason === 'refusal') return {};
  const text = data.content.find((block) => block.type === 'text')?.text ?? '';
  return parseAnalystAnswer(text, input.platforms.map((platform) => platform.platform));
}

/** Keeps only what is well-formed and in range; anything else is dropped rather than trusted. */
export function parseAnalystAnswer(text: string, platforms: Platform[]): AnalystOutput {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return {};
  }
  const byPlatform = (parsed as { platforms?: unknown })?.platforms;
  if (!byPlatform || typeof byPlatform !== 'object') return {};

  const output: AnalystOutput = {};
  for (const platform of platforms) {
    const entry = (byPlatform as Record<string, unknown>)[platform];
    if (!entry || typeof entry !== 'object') continue;
    const { boosts, summary } = entry as { boosts?: unknown; summary?: unknown };
    const cleanBoosts: Boost[] = [];
    for (const boost of Array.isArray(boosts) ? boosts.slice(0, 8) : []) {
      const { weekdays, hours, factor } = (boost ?? {}) as { weekdays?: unknown; hours?: unknown; factor?: unknown };
      const days = Array.isArray(weekdays) ? weekdays.filter((day): day is number => Number.isInteger(day) && day >= 0 && day <= 6) : [];
      const hrs = Array.isArray(hours) ? hours.filter((hour): hour is number => Number.isInteger(hour) && hour >= 0 && hour <= 23) : [];
      if (days.length === 0 || hrs.length === 0 || typeof factor !== 'number' || !Number.isFinite(factor)) continue;
      cleanBoosts.push({ weekdays: days, hours: hrs, factor: Math.min(1.4, Math.max(0.6, factor)) });
    }
    const cleanSummary = typeof summary === 'string' ? summary.trim().slice(0, 700) : '';
    if (cleanSummary || cleanBoosts.length > 0) output[platform] = { boosts: cleanBoosts, summary: cleanSummary };
  }
  return output;
}
