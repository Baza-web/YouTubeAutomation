import { createHash } from 'node:crypto';
import { isGrid, normalizeGrid } from './best-time-prior.js';
import { localParts, WEEKDAY_NAMES } from './time-zone.js';

/**
 * The two sides the timing agent weighs, and the sum that comes out.
 *
 *  - The general side: published research on when people use a platform
 *    (best-time-prior.ts), adjusted for the kind of audience this brand has.
 *  - The account side: what this one account's own numbers say — how its
 *    own posts did hour by hour, and (Instagram) when its followers are
 *    online.
 *
 * How much the account side counts is not a fixed number. It grows with
 * the evidence: more posts, spread over more hours and days, measured
 * fairly. An account that has always posted at 6pm has told us nothing
 * about 9am, however many posts it has — so it earns little weight until
 * other hours have been tried (the planner makes sure they are; see
 * schedule-planner.ts).
 *
 * Everything here is plain arithmetic — no network, no database — so it
 * can be tested on its own.
 */

export interface OwnPost {
  id?: string;
  at: Date;
  engagement: number;
  /** True when this is the agent's own reading taken a day after publishing (see result-tracker.ts) rather than a lifetime total. */
  measured?: boolean;
}

export interface AccountNumbers {
  /** [weekday 0=Sunday][hour] on the audience's clock — followers online. Null when the platform gave none. */
  online: number[][] | null;
  posts: OwnPost[];
}

export interface Evidence {
  /** The general side, as given. */
  general: number[][];
  /** The account side; null when the account has nothing to say yet. */
  account: number[][] | null;
  /** What the planner schedules from. */
  final: number[][];
  /** Share of the final scores that comes from the account side, 0..1. */
  weight: number;
  /** The range a judge may choose the weight from, given how much evidence there is. */
  band: [number, number];
  postsAnalyzed: number;
  postsMeasured: number;
  /** How many of the account's posts of the last 90 days went out in each hour of the day. */
  tried: number[];
  hoursTried: number;
  daysTried: number;
  hasFollowerActivity: boolean;
  /** Plain sentences: where the account's own posts did clearly better or worse. */
  notes: string[];
  /** 0..1 — how far the two sides agree on the strongest times. Null when there is no account side. */
  agreement: number | null;
}

/** Fewer own posts than this say nothing reliable about hours. */
export const MIN_POSTS_TO_LEARN = 6;
const ONLINE_WEIGHT = 0.75;
/** How strongly a few posts are pulled back toward "ordinary" — higher means slower to believe them. */
const SHRINK_HOUR = 3;
const SHRINK_DAY = 4;
const SHRINK_CELL = 5;

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * How each post did against the posts around it in time, as a log ratio
 * (0 = ordinary for this account at that point). Comparing with
 * neighbours rather than the all-time average keeps a growing account
 * from making every recent hour look good. Day-after readings and
 * lifetime totals are different measures, so each is compared within its
 * own kind.
 */
export function relativeResults(posts: OwnPost[]): Array<{ at: Date; score: number; measured: boolean }> {
  const results: Array<{ at: Date; score: number; measured: boolean }> = [];
  for (const measured of [true, false]) {
    const group = posts.filter((post) => !!post.measured === measured).sort((a, b) => a.at.getTime() - b.at.getTime());
    if (group.length < 3) continue;
    const smoothing = Math.max(1, 0.05 * median(group.map((post) => post.engagement)));
    group.forEach((post, index) => {
      const from = Math.max(0, index - 5);
      const neighbours = group.slice(from, index + 6).filter((_, offset) => from + offset !== index);
      const usual = median(neighbours.map((other) => other.engagement));
      const ratio = Math.min(5, Math.max(0.2, (post.engagement + smoothing) / (usual + smoothing)));
      results.push({ at: post.at, score: Math.log(ratio), measured });
    });
  }
  return results;
}

interface PostFactors {
  /** [weekday][hour] multiplier around 1 — what the account's own posts say about each hour. */
  factor: number[][];
  tried: number[];
  hoursTried: number;
  daysTried: number;
  count: number;
  measured: number;
  notes: string[];
}

const percent = (multiplier: number) => `${Math.round(Math.abs(multiplier - 1) * 100)}%`;

/**
 * Splits "how did this account's posts do" into what the hour of the day
 * explains, what the weekday explains, and what is left for the exact
 * weekday-and-hour — because thirty posts cannot fill 168 separate boxes,
 * but they can say a good deal about 24 hours and 7 days.
 */
export function postFactors(posts: OwnPost[], timeZone: string, now = new Date()): PostFactors | null {
  const yearAgo = now.getTime() - 365 * 86_400_000;
  const recent = posts.filter((post) => post.at.getTime() >= yearAgo && post.at.getTime() <= now.getTime());
  const results = relativeResults(recent);
  if (results.length < MIN_POSTS_TO_LEARN) return null;

  const placed = results.map((result) => ({ ...result, ...localParts(result.at, timeZone) }));
  // A reading taken a day after publishing is the fairer number, so it counts for more.
  const weightOf = (entry: { measured: boolean }) => (entry.measured ? 1.5 : 1);
  const near = (a: number, b: number) => {
    const gap = Math.min(Math.abs(a - b), 24 - Math.abs(a - b));
    return gap === 0 ? 1 : gap === 1 ? 0.5 : 0;
  };

  const hourEffect = Array.from({ length: 24 }, (_, hour) => {
    let sum = 0;
    let weight = 0;
    for (const entry of placed) {
      const share = near(entry.hour, hour) * weightOf(entry);
      sum += entry.score * share;
      weight += share;
    }
    return sum / (weight + SHRINK_HOUR);
  });
  const dayEffect = Array.from({ length: 7 }, (_, weekday) => {
    const ofDay = placed.filter((entry) => entry.weekday === weekday);
    const weight = ofDay.reduce((total, entry) => total + weightOf(entry), 0);
    return ofDay.reduce((total, entry) => total + entry.score * weightOf(entry), 0) / (weight + SHRINK_DAY);
  });
  const factor = Array.from({ length: 7 }, (_, weekday) =>
    Array.from({ length: 24 }, (_, hour) => {
      let sum = 0;
      let weight = 0;
      for (const entry of placed) {
        if (entry.weekday !== weekday) continue;
        const share = near(entry.hour, hour) * weightOf(entry);
        sum += (entry.score - hourEffect[entry.hour]! - dayEffect[entry.weekday]!) * share;
        weight += share;
      }
      const cellEffect = sum / (weight + SHRINK_CELL);
      return Math.min(2.5, Math.max(0.4, Math.exp(hourEffect[hour]! + dayEffect[weekday]! + cellEffect)));
    }),
  );

  const hourCount = Array<number>(24).fill(0);
  const dayCount = Array<number>(7).fill(0);
  const tried = Array<number>(24).fill(0);
  const ninetyDaysAgo = now.getTime() - 90 * 86_400_000;
  for (const entry of placed) {
    hourCount[entry.hour]! += 1;
    dayCount[entry.weekday]! += 1;
    if (entry.at.getTime() >= ninetyDaysAgo) tried[entry.hour]! += 1;
  }

  const notes: string[] = [];
  hourEffect.forEach((effect, hour) => {
    const multiplier = Math.exp(effect);
    if (hourCount[hour]! >= 3 && (multiplier >= 1.2 || multiplier <= 0.83)) {
      notes.push(`${hourCount[hour]} posts that went out around ${hour}:00 did about ${percent(multiplier)} ${multiplier > 1 ? 'better' : 'worse'} than this account's usual`);
    }
  });
  dayEffect.forEach((effect, weekday) => {
    const multiplier = Math.exp(effect);
    if (dayCount[weekday]! >= 3 && (multiplier >= 1.2 || multiplier <= 0.83)) {
      notes.push(`${dayCount[weekday]} posts on a ${WEEKDAY_NAMES[weekday]} did about ${percent(multiplier)} ${multiplier > 1 ? 'better' : 'worse'} than usual`);
    }
  });

  return {
    factor,
    tried,
    hoursTried: hourCount.filter((count) => count > 0).length,
    daysTried: dayCount.filter((count) => count > 0).length,
    count: placed.length,
    measured: placed.filter((entry) => entry.measured).length,
    notes: notes.slice(0, 10),
  };
}

function topSlots(grid: number[][], count: number): Array<{ weekday: number; hour: number }> {
  return grid
    .flatMap((row, weekday) => row.map((score, hour) => ({ weekday, hour, score })))
    .sort((a, b) => b.score - a.score)
    .slice(0, count);
}

/** Share of one side's strongest times that the other side also ranks among its strongest (an hour either way counts). */
export function agreementBetween(a: number[][], b: number[][], count = 14): number {
  const topA = topSlots(a, count);
  const topB = topSlots(b, count);
  const hits = topA.filter((slot) => topB.some((other) => other.weekday === slot.weekday && Math.abs(other.hour - slot.hour) <= 1)).length;
  return hits / count;
}

export function combine(general: number[][], account: number[][] | null, weight: number): number[][] {
  if (!account || weight <= 0) return normalizeGrid(general);
  return normalizeGrid(
    general.map((row, weekday) => row.map((value, hour) => Math.pow(Math.max(value, 0), 1 - weight) * Math.pow(Math.max(account[weekday]![hour]!, 0), weight))),
  );
}

export function buildEvidence(input: {
  general: number[][];
  numbers: AccountNumbers;
  timeZone: string;
  now?: Date;
  /** A judge's choice of weight; clamped to the band. Left out, the evidence decides. */
  weight?: number;
}): Evidence {
  const now = input.now ?? new Date();
  const general = normalizeGrid(input.general);
  const factors = postFactors(input.numbers.posts, input.timeZone, now);
  const online = input.numbers.online && isGrid(input.numbers.online) && Math.max(...input.numbers.online.flat()) > 0 ? normalizeGrid(input.numbers.online) : null;

  // Posts only teach about hours when they were spread over several.
  const spread = factors
    ? Math.max(Math.min(1, (factors.hoursTried - 1) / 4), 0.5 * Math.min(1, (factors.daysTried - 1) / 4))
    : 0;
  const fromPosts = factors ? (factors.count / (factors.count + 25)) * spread : 0;
  const fromOnline = online ? ONLINE_WEIGHT : 0;
  const natural = 1 - (1 - fromPosts) * (1 - fromOnline);
  const band: [number, number] = natural > 0 ? [round2(0.6 * natural), round2(Math.min(0.95, 1.3 * natural + 0.05))] : [0, 0];
  const weight = natural > 0 ? Math.min(band[1], Math.max(band[0], input.weight ?? natural)) : 0;

  // What the account itself says: when its followers are online (or, where
  // the platform does not tell, the general shape) bent by how its own
  // posts did.
  const account =
    natural > 0
      ? normalizeGrid((online ?? general).map((row, weekday) => row.map((value, hour) => value * (factors?.factor[weekday]![hour] ?? 1))))
      : null;

  return {
    general,
    account,
    final: combine(general, account, weight),
    weight: round2(weight),
    band,
    postsAnalyzed: factors?.count ?? 0,
    postsMeasured: factors?.measured ?? 0,
    tried: triedHours(input.numbers.posts, input.timeZone, now),
    hoursTried: factors?.hoursTried ?? 0,
    daysTried: factors?.daysTried ?? 0,
    hasFollowerActivity: !!online,
    notes: factors?.notes ?? [],
    agreement: account ? round2(agreementBetween(general, account)) : null,
  };
}

/** How many posts of the last 90 days went out in each hour of the day — counted even when there are too few to compare. */
export function triedHours(posts: OwnPost[], timeZone: string, now = new Date()): number[] {
  const tried = Array<number>(24).fill(0);
  const from = now.getTime() - 90 * 86_400_000;
  for (const post of posts) {
    const time = post.at.getTime();
    if (time >= from && time <= now.getTime()) tried[localParts(post.at, timeZone).hour]! += 1;
  }
  return tried;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Changes only when the evidence itself changes in a way that could change
 * the verdict — a new post, a newly measured one, follower numbers
 * appearing, or the account's strongest hours shifting. The analyst is
 * asked again only then.
 */
export function evidenceKey(parts: { context: string; evidence: Evidence }): string {
  const { evidence } = parts;
  const leaders = evidence.account ? evidence.account.map((row) => row.indexOf(Math.max(...row))) : [];
  return createHash('sha1')
    .update(
      JSON.stringify([
        parts.context,
        evidence.postsAnalyzed,
        evidence.postsMeasured,
        evidence.tried,
        evidence.hasFollowerActivity,
        leaders,
        evidence.band,
      ]),
    )
    .digest('hex')
    .slice(0, 16);
}
