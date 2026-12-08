import type { Platform } from '@baza/shared';

/**
 * Where the timing agent starts before an account has numbers of its own:
 * a score for every hour of the week on the audience's own clock, built
 * from large published studies (read 2026-12-08). They do not agree with
 * each other in detail, so these curves keep only what they share — the
 * overnight dead zone, the broad daytime shape, the stronger weekdays —
 * and the account's own numbers take over as they arrive.
 *
 *  - Instagram — Buffer (9.6M posts): Thu 9am, Wed 12pm, Wed 6pm; best days
 *    Wed, Thu, Tue. Sprout Social (2026): Mon 2–4pm, Tue 1–7pm, Wed 12–9pm,
 *    Thu 12–2pm.
 *    https://buffer.com/resources/when-is-the-best-time-to-post-on-instagram
 *    https://sproutsocial.com/best-times-to-post/instagram-general
 *  - Facebook — Buffer (2026): Thu 9am, midweek mornings. Sprout Social
 *    (2026): Tue and Wed, 12–8pm.
 *    https://buffer.com/resources/best-time-to-post-social-media
 *  - YouTube Shorts — Buffer (2026): Fri 4pm, weekday evenings 6–11pm.
 *    SocialPilot (301k videos): Fri 4–7pm; best days Fri, Sat, Thu.
 *    https://www.socialpilot.co/insights/best-time-to-post-on-youtube
 */

type Curve = { hours: number[]; weekdays: number[] };

// prettier-ignore
const CURVES: Record<Platform, Curve> = {
  INSTAGRAM: {
    //      0     1     2     3     4     5     6     7     8     9    10    11    12    13    14    15    16    17    18    19    20    21    22    23
    hours: [0.10, 0.08, 0.06, 0.06, 0.08, 0.12, 0.25, 0.45, 0.60, 0.80, 0.70, 0.75, 0.90, 0.85, 0.80, 0.75, 0.75, 0.85, 1.00, 0.90, 0.80, 0.65, 0.40, 0.20],
    //         Sun   Mon   Tue   Wed   Thu   Fri   Sat
    weekdays: [0.85, 0.90, 0.95, 1.00, 0.97, 0.88, 0.80],
  },
  FACEBOOK: {
    hours: [0.08, 0.06, 0.05, 0.05, 0.06, 0.10, 0.30, 0.55, 0.75, 1.00, 0.90, 0.80, 0.85, 0.85, 0.80, 0.75, 0.70, 0.70, 0.75, 0.70, 0.60, 0.45, 0.30, 0.15],
    weekdays: [0.75, 0.90, 0.97, 1.00, 0.98, 0.88, 0.72],
  },
  YOUTUBE: {
    hours: [0.10, 0.08, 0.06, 0.06, 0.06, 0.10, 0.20, 0.30, 0.35, 0.40, 0.45, 0.50, 0.60, 0.60, 0.65, 0.80, 1.00, 0.95, 0.95, 0.90, 0.85, 0.80, 0.65, 0.40],
    weekdays: [0.88, 0.85, 0.88, 0.90, 0.95, 1.00, 0.96],
  },
  TIKTOK: {
    hours: [0.15, 0.10, 0.08, 0.06, 0.06, 0.10, 0.25, 0.40, 0.45, 0.50, 0.55, 0.60, 0.70, 0.65, 0.65, 0.70, 0.80, 0.90, 0.95, 1.00, 0.95, 0.85, 0.65, 0.40],
    weekdays: [0.92, 0.88, 0.95, 0.95, 0.97, 1.00, 0.95],
  },
};

/** [weekday 0=Sunday][hour] → 0..1, on the audience's own clock. */
export function priorGrid(platform: Platform): number[][] {
  const curve = CURVES[platform] ?? CURVES.INSTAGRAM;
  return curve.weekdays.map((dayWeight) => curve.hours.map((hourWeight) => round(dayWeight * hourWeight)));
}

export function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** Scales a grid so its best hour is exactly 1. */
export function normalizeGrid(grid: number[][]): number[][] {
  const top = Math.max(...grid.flat(), 0);
  if (top <= 0) return grid.map((row) => row.map(() => 0));
  return grid.map((row) => row.map((value) => round(Math.max(0, value) / top)));
}

export function isGrid(value: unknown): value is number[][] {
  return (
    Array.isArray(value) &&
    value.length === 7 &&
    value.every((row) => Array.isArray(row) && row.length === 24 && row.every((cell) => typeof cell === 'number' && Number.isFinite(cell)))
  );
}
