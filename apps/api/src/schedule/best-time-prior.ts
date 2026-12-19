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

/**
 * Made-for-kids YouTube and TikTok: young children watch with a parent
 * nearby, so the day follows a family's day rather than an office
 * worker's. Read 2026-12-19:
 *
 *  - AIR Media-Tech, kids & teens uploads (2026): Friday did best (379%
 *    more views than Wednesday, the weakest day); strong upload hours
 *    16:00 and 23:00 UTC; family viewing mid-morning and early evening,
 *    weekend mornings, weekday afternoons after nap or school.
 *    https://air.io/en/youtube-hacks/best-time-to-post-youtube-kids-videos
 *  - Buffer (1M+ videos, all content): weekdays 3–5pm.
 *    https://buffer.com/library/best-time-to-post-on-youtube/
 *
 * So: a morning bump (breakfast, before nursery), a quiet nap-time dip,
 * the strongest stretch after nap and before dinner, a short bedtime
 * window, and nothing late at night. Weekend mornings count extra.
 */
// prettier-ignore
const KIDS_VIDEO: Curve = {
  //      0     1     2     3     4     5     6     7     8     9    10    11    12    13    14    15    16    17    18    19    20    21    22    23
  hours: [0.04, 0.03, 0.03, 0.03, 0.04, 0.10, 0.35, 0.65, 0.80, 0.75, 0.70, 0.62, 0.55, 0.48, 0.50, 0.72, 1.00, 0.97, 0.88, 0.70, 0.45, 0.22, 0.10, 0.06],
  //         Sun   Mon   Tue   Wed   Thu   Fri   Sat
  weekdays: [0.93, 0.84, 0.84, 0.80, 0.88, 1.00, 0.96],
};
/** Breakfast-time viewing is stronger on days off. */
const KIDS_WEEKEND_MORNING = { hours: [7, 8, 9, 10, 11], factor: 1.18 };

/**
 * Zones whose weekend is Friday + Saturday (working week Sunday–Thursday).
 * The studies above are from Saturday + Sunday weekends, so in these
 * zones each day takes the role of the day after it: Friday behaves like
 * a Saturday, Thursday like a Friday (the last school day before the
 * weekend), and so on. The UAE moved to Saturday + Sunday in 2022 and is
 * not here.
 * https://www.thenationalnews.com/mena/2021/12/07/when-is-the-weekend-in-the-arab-world
 */
const FRIDAY_SATURDAY_WEEKEND = new Set([
  'Asia/Riyadh', 'Asia/Kuwait', 'Asia/Qatar', 'Asia/Bahrain', 'Asia/Muscat', 'Asia/Baghdad',
  'Africa/Cairo', 'Africa/Algiers', 'Africa/Tripoli', 'Asia/Amman', 'Asia/Aden',
]);

export function hasFridaySaturdayWeekend(timeZone: string | undefined): boolean {
  return !!timeZone && FRIDAY_SATURDAY_WEEKEND.has(timeZone);
}

/** 0 = Sunday. Saturday and Sunday, or Friday and Saturday in the zones above. */
export function weekendDays(timeZone: string | undefined): number[] {
  return hasFridaySaturdayWeekend(timeZone) ? [5, 6] : [6, 0];
}

export interface PriorContext {
  /** Brand.audience — "MADE_FOR_KIDS" switches YouTube and TikTok to the family-day curve. */
  audience?: string;
  /** Brand.audienceTimeZone — decides which days are the weekend. */
  timeZone?: string;
}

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

/** Whether this brand's starting point is the family-day curve. */
export function usesKidsCurve(platform: Platform, context: PriorContext = {}): boolean {
  return context.audience === 'MADE_FOR_KIDS' && (platform === 'YOUTUBE' || platform === 'TIKTOK');
}

/**
 * [weekday 0=Sunday][hour] → 0..1, on the audience's own clock. With no
 * context this is the general curve on a Saturday + Sunday weekend.
 */
export function priorGrid(platform: Platform, context: PriorContext = {}): number[][] {
  const kids = usesKidsCurve(platform, context);
  const curve = kids ? KIDS_VIDEO : (CURVES[platform] ?? CURVES.INSTAGRAM);
  // In a Friday + Saturday zone, day d plays the part day d+1 has in the studies.
  const shift = hasFridaySaturdayWeekend(context.timeZone) ? 1 : 0;
  const weekend = new Set(weekendDays(context.timeZone));
  const grid = [0, 1, 2, 3, 4, 5, 6].map((day) => {
    const dayWeight = curve.weekdays[(day + shift) % 7]!;
    return curve.hours.map((hourWeight, hour) => {
      const boost = kids && weekend.has(day) && KIDS_WEEKEND_MORNING.hours.includes(hour) ? KIDS_WEEKEND_MORNING.factor : 1;
      return dayWeight * hourWeight * boost;
    });
  });
  return kids ? normalizeGrid(grid) : grid.map((row) => row.map(round));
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
