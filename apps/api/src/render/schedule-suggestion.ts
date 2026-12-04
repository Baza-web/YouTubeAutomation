import type { Platform } from '@baza/shared';

/**
 * A starting-point publish-time suggestion, prefilled (editable) on the
 * approval form. This is a general, widely-cited social-media best-
 * practice heuristic per platform — NOT account-specific analytics (this
 * app has no YouTube Analytics/Insights integration feeding real
 * per-channel watch-time data), and it isn't an AI/LLM call either: it's
 * a deterministic lookup, so it's free and instant. Callers/UI should
 * label it honestly as a general default, not a data-driven prediction.
 *
 * Hours are UTC, matching how the approval form's scheduledFor field is
 * interpreted (see actions.ts) — kept deliberately simple (one hour per
 * platform) rather than guessing the operator's own timezone.
 */
const GENERAL_BEST_HOUR_UTC: Record<Platform, number> = {
  YOUTUBE: 15, // early-to-mid afternoon — a commonly-cited general window for Shorts/video
  INSTAGRAM: 18,
  TIKTOK: 19,
  FACEBOOK: 13,
};

/** Next occurrence of that platform's general best-practice hour, at least `minLeadMinutes` out. */
export function suggestPublishTime(platform: Platform, now: Date = new Date(), minLeadMinutes = 30): Date {
  const hour = GENERAL_BEST_HOUR_UTC[platform] ?? 15;
  const candidate = new Date(now);
  candidate.setUTCHours(hour, 0, 0, 0);
  const minTime = now.getTime() + minLeadMinutes * 60_000;
  while (candidate.getTime() < minTime) {
    candidate.setUTCDate(candidate.getUTCDate() + 1);
  }
  return candidate;
}

/** "YYYY-MM-DDTHH:mm" for a <input type="datetime-local"> defaultValue, from a UTC Date. */
export function toDatetimeLocalUtc(date: Date): string {
  return date.toISOString().slice(0, 16);
}
