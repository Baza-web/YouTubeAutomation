/**
 * YouTube allows each channel's app only so many uploads a day. When that is
 * used up the upload is refused with a 429 "Video Uploads per day" (or a
 * quotaExceeded / uploadLimitExceeded reason). Nothing is wrong with the
 * video — it only has to wait for the limit to reset, which YouTube does at
 * midnight Pacific time. Instead of leaving such a video marked "failed",
 * the pipeline keeps it approved and schedules it for just after the reset
 * (see ContentPipelineService.publish).
 */

const DAILY_LIMIT_PATTERNS = [
  /video uploads per day/i,
  /uploadLimitExceeded/i,
  /quotaExceeded/i,
  /quota exceeded/i,
  /exceeded your quota/i,
  /dailyLimitExceeded/i,
];

export function isYouTubeDailyLimit(message: string): boolean {
  return DAILY_LIMIT_PATTERNS.some((pattern) => pattern.test(message));
}

/** Minutes after the reset before trying again, so the new day has surely begun on YouTube's side. */
const AFTER_RESET_MINUTES = 15;
const RESET_TIME_ZONE = 'America/Los_Angeles';

/** How far `zone` is ahead of UTC at `at`, in minutes (Pacific: -480 or -420). */
function zoneOffsetMinutes(at: Date, zone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(at);
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return Math.round((asUtc - Math.floor(at.getTime() / 1000) * 1000) / 60_000);
}

/** The next midnight in Pacific time after `now`, plus a short margin. */
export function nextYouTubeLimitReset(now: Date): Date {
  const offset = zoneOffsetMinutes(now, RESET_TIME_ZONE);
  const local = new Date(now.getTime() + offset * 60_000);
  const nextLocalMidnight = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + 1);
  // Midnight local → UTC, using the offset in force at that moment (the
  // clocks may have changed overnight).
  let reset = nextLocalMidnight - offset * 60_000;
  const offsetThen = zoneOffsetMinutes(new Date(reset), RESET_TIME_ZONE);
  if (offsetThen !== offset) reset = nextLocalMidnight - offsetThen * 60_000;
  return new Date(reset + AFTER_RESET_MINUTES * 60_000);
}

/** Thrown when a YouTube upload was held for the next day; the item is still approved and scheduled. */
export class YouTubeDailyLimitError extends Error {
  constructor(readonly retryAt: Date) {
    super(
      `YouTube's daily upload limit for this channel is used up. Nothing is wrong with the video: it stays approved and will go out by itself after the limit resets (${retryAt.toISOString()}).`,
    );
    this.name = 'YouTubeDailyLimitError';
  }
}
