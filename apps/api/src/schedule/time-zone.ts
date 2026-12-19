/**
 * Clock arithmetic in a named time zone, with nothing but Intl — the
 * timing agent thinks in "hours on the audience's clock", while every
 * stored time is a plain UTC instant.
 */

export interface LocalParts {
  year: number;
  /** 1–12 */
  month: number;
  day: number;
  /** 0 = Sunday … 6 = Saturday */
  weekday: number;
  hour: number;
  minute: number;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
export const WEEKDAY_NAMES: readonly string[] = WEEKDAYS;

/** The zones offered in the brand's timing settings. Any valid IANA zone works; these are just the short list. */
export const TIME_ZONE_CHOICES: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'Asia/Colombo', label: 'Sri Lanka' },
  { id: 'Asia/Kolkata', label: 'India' },
  { id: 'Asia/Dubai', label: 'UAE / Gulf' },
  { id: 'Asia/Riyadh', label: 'Saudi Arabia' },
  { id: 'Africa/Cairo', label: 'Egypt' },
  { id: 'Asia/Jakarta', label: 'Indonesia (Jakarta)' },
  { id: 'Asia/Singapore', label: 'Singapore / Malaysia' },
  { id: 'Asia/Tokyo', label: 'Japan' },
  { id: 'Australia/Sydney', label: 'Australia (Sydney)' },
  { id: 'Europe/London', label: 'United Kingdom' },
  { id: 'Europe/Paris', label: 'Central Europe' },
  { id: 'Europe/Madrid', label: 'Spain' },
  { id: 'America/Sao_Paulo', label: 'Brazil (São Paulo)' },
  { id: 'America/Mexico_City', label: 'Mexico' },
  { id: 'America/New_York', label: 'US East' },
  { id: 'America/Chicago', label: 'US Central' },
  { id: 'America/Los_Angeles', label: 'US West' },
  { id: 'UTC', label: 'UTC' },
];

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

export function timeZoneLabel(timeZone: string): string {
  return TIME_ZONE_CHOICES.find((choice) => choice.id === timeZone)?.label ?? timeZone;
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(timeZone: string): Intl.DateTimeFormat {
  let found = formatters.get(timeZone);
  if (!found) {
    found = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      weekday: 'short',
      hour: 'numeric',
      minute: 'numeric',
    });
    formatters.set(timeZone, found);
  }
  return found;
}

/** What the clock on the wall says in `timeZone` at this instant. */
export function localParts(date: Date, timeZone: string): LocalParts {
  const parts: Record<string, string> = {};
  for (const part of formatter(timeZone).formatToParts(date)) parts[part.type] = part.value;
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    weekday: Math.max(0, WEEKDAYS.indexOf(parts.weekday as (typeof WEEKDAYS)[number])),
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
  };
}

/** The instant at which the wall clock in `timeZone` reads this date and whole hour. */
export function zonedTimeToUtc(year: number, month: number, day: number, hour: number, timeZone: string): Date {
  const wanted = Date.UTC(year, month - 1, day, hour);
  let guess = wanted;
  // Two passes settle it, including across a daylight-saving change.
  for (let pass = 0; pass < 2; pass += 1) {
    const seen = localParts(new Date(guess), timeZone);
    const seenAsUtc = Date.UTC(seen.year, seen.month - 1, seen.day, seen.hour, seen.minute);
    guess += wanted - seenAsUtc;
  }
  return new Date(guess);
}

/** A calendar date `days` after the given one (plain calendar arithmetic, no zone involved). */
export function addCalendarDays(year: number, month: number, day: number, days: number): { year: number; month: number; day: number; weekday: number } {
  const moved = new Date(Date.UTC(year, month - 1, day + days));
  return { year: moved.getUTCFullYear(), month: moved.getUTCMonth() + 1, day: moved.getUTCDate(), weekday: moved.getUTCDay() };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Tue 8 Dec, 18:00" on the wall clock in `timeZone`. */
export function formatLocal(date: Date, timeZone: string): string {
  const parts = localParts(date, timeZone);
  const hh = String(parts.hour).padStart(2, '0');
  const mm = String(parts.minute).padStart(2, '0');
  return `${WEEKDAYS[parts.weekday]} ${parts.day} ${MONTHS[parts.month - 1]}, ${hh}:${mm}`;
}
