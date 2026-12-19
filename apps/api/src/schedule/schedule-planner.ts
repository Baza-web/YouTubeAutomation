import { addCalendarDays, localParts, zonedTimeToUtc } from './time-zone.js';

/**
 * The timing agent's one decision, kept free of the database so it can be
 * tested on its own: given the scheduled videos of one account, the times
 * already spoken for, and a score for every hour of the week, where does
 * each video go?
 *
 * Rules, in order:
 *  1. A time that is already strong (close to its day's best) and far
 *     enough from everything else is left exactly where the owner put it.
 *  2. Otherwise the video moves to the strongest free hour of the day the
 *     owner picked — "free" meaning at least the minimum gap from every
 *     other post on that account.
 *  3. A day only has so many strong hours that far apart; when they run
 *     out, the video goes to the next day, and so on.
 *  4. Nothing is ever placed in the past, and if no slot turns up inside
 *     the search window the video keeps its own time.
 *  4b. With a daily limit, a day that already has that many posts on the
 *     account is full: the video goes to the next day with room.
 *  5. Fair testing: when several free hours of a day are nearly as strong
 *     as each other, the one this account has posted in least is chosen.
 *     Always taking the single top hour would mean the account never finds
 *     out whether the runner-up is in fact better for it — so every strong
 *     hour gets measured, and the scores then sharpen from real results.
 */

export interface PlanInput {
  now: Date;
  /** The audience's zone — `grid` is on this clock. */
  timeZone: string;
  /** [weekday 0=Sunday][hour] → 0..1 */
  grid: number[][];
  minGapHours: number;
  /** The most posts on this account in one day of the audience's calendar. 0 or left out = no limit. */
  maxPerDay?: number;
  /** Times on this account that will not move: pinned videos, videos placed earlier, posts that just went out. */
  taken: Date[];
  items: Array<{ id: string; scheduledFor: Date }>;
  /** Never place a video sooner than this from now. */
  leadMinutes?: number;
  horizonDays?: number;
  /** Skip rule 1 — always pick a slot (used to suggest a time, where there is no owner's choice to respect). */
  alwaysPick?: boolean;
  /** Rule 5: how many of this account's recent posts went out in each hour of the day (24 numbers). Left out, the top hour always wins. */
  tried?: number[];
}

export type PlanReason = 'KEPT' | 'BETTER_HOUR' | 'SPACING' | 'NO_SLOT';

export interface PlanResult {
  id: string;
  from: Date;
  to: Date;
  moved: boolean;
  reason: PlanReason;
  /** The chosen time's score against the best hour of the whole week, 0..1. */
  score: number;
}

/** A time is "strong" when it reaches this share of its own day's best hour… */
const KEEP_SHARE_OF_DAY = 0.85;
/** …a slot is worth moving a video to at this share of its day's best… */
const SLOT_SHARE_OF_DAY = 0.6;
/** …and never when the hour is this weak against the week's best. */
const SLOT_SHARE_OF_WEEK = 0.35;
/** Rule 5: a free hour within this share of the day's best free hour is "nearly as strong". */
const CONTENDER_SHARE = 0.9;

export function planSchedule(input: PlanInput): PlanResult[] {
  const { now, timeZone, grid } = input;
  const gapMs = Math.max(1, input.minGapHours) * 3_600_000;
  const earliest = now.getTime() + (input.leadMinutes ?? 15) * 60_000;
  const horizon = input.horizonDays ?? 14;
  const weekBest = Math.max(...grid.flat(), 0.0001);
  const taken = input.taken.map((date) => date.getTime());
  const maxPerDay = input.maxPerDay && input.maxPerDay > 0 ? input.maxPerDay : 0;
  const dayKey = (time: number) => {
    const parts = localParts(new Date(time), timeZone);
    return `${parts.year}-${parts.month}-${parts.day}`;
  };
  const roomOnDay = (time: number) => !maxPerDay || taken.filter((other) => dayKey(other) === dayKey(time)).length < maxPerDay;
  const clear = (time: number) => taken.every((other) => Math.abs(other - time) >= gapMs) && roomOnDay(time);
  const scoreAt = (date: Date) => {
    const parts = localParts(date, timeZone);
    return grid[parts.weekday]?.[parts.hour] ?? 0;
  };
  // Counts what has been tried, including what this very run places.
  const tried = input.tried && input.tried.length === 24 ? [...input.tried] : null;
  if (tried) for (const time of taken) if (time > now.getTime()) tried[localParts(new Date(time), timeZone).hour]! += 1;

  const results: PlanResult[] = [];
  const queue = [...input.items].sort((a, b) => a.scheduledFor.getTime() - b.scheduledFor.getTime());

  for (const item of queue) {
    const requested = item.scheduledFor.getTime();
    const requestedParts = localParts(item.scheduledFor, timeZone);
    const requestedScore = scoreAt(item.scheduledFor);
    const requestedDayBest = Math.max(...(grid[requestedParts.weekday] ?? [0]), 0.0001);
    const strongHour = requestedScore >= KEEP_SHARE_OF_DAY * requestedDayBest && requestedScore >= SLOT_SHARE_OF_WEEK * weekBest;

    if (!input.alwaysPick && requested >= earliest && strongHour && clear(requested)) {
      taken.push(requested);
      results.push({ id: item.id, from: item.scheduledFor, to: item.scheduledFor, moved: false, reason: 'KEPT', score: requestedScore / weekBest });
      continue;
    }

    // Search from the day the owner picked (or today, if that day has passed).
    const startParts = localParts(new Date(Math.max(requested, earliest)), timeZone);
    let chosen: { time: number; score: number; hour: number } | null = null;
    for (let offset = 0; offset <= horizon && !chosen; offset += 1) {
      const day = addCalendarDays(startParts.year, startParts.month, startParts.day, offset);
      const row = grid[day.weekday] ?? [];
      const dayBest = Math.max(...row, 0.0001);
      const free: Array<{ time: number; score: number; hour: number }> = [];
      for (let hour = 0; hour < 24; hour += 1) {
        const score = row[hour] ?? 0;
        if (score < SLOT_SHARE_OF_DAY * dayBest || score < SLOT_SHARE_OF_WEEK * weekBest) continue;
        const time = zonedTimeToUtc(day.year, day.month, day.day, hour, timeZone).getTime();
        if (time < earliest || !clear(time)) continue;
        free.push({ time, score, hour });
      }
      if (free.length === 0) continue;
      const bestFree = Math.max(...free.map((slot) => slot.score));
      // Without a record of what has been tried, only the very best counts.
      const contenders = free.filter((slot) => slot.score >= (tried ? CONTENDER_SHARE * bestFree : bestFree - 1e-9));
      contenders.sort(
        (a, b) =>
          (tried ? tried[a.hour]! - tried[b.hour]! : 0) ||
          b.score - a.score ||
          Math.abs(a.time - requested) - Math.abs(b.time - requested),
      );
      chosen = contenders[0]!;
    }

    if (!chosen) {
      taken.push(requested);
      results.push({ id: item.id, from: item.scheduledFor, to: item.scheduledFor, moved: false, reason: 'NO_SLOT', score: requestedScore / weekBest });
      continue;
    }
    taken.push(chosen.time);
    if (tried) tried[chosen.hour]! += 1;
    results.push({
      id: item.id,
      from: item.scheduledFor,
      to: new Date(chosen.time),
      moved: chosen.time !== requested,
      reason: strongHour && requested >= earliest ? 'SPACING' : 'BETTER_HOUR',
      score: chosen.score / weekBest,
    });
  }
  return results;
}

/** The strongest hours of each weekday, best first — for showing the plan in plain words. */
export function topHoursByWeekday(grid: number[][], perDay = 3, minGapHours = 3): Array<{ weekday: number; hours: number[] }> {
  return grid.map((row, weekday) => {
    const ranked = row.map((score, hour) => ({ hour, score })).sort((a, b) => b.score - a.score);
    const hours: number[] = [];
    for (const candidate of ranked) {
      if (hours.length >= perDay) break;
      if (hours.every((picked) => Math.abs(picked - candidate.hour) >= minGapHours)) hours.push(candidate.hour);
    }
    return { weekday, hours };
  });
}
