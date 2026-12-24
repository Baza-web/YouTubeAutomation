import { prisma } from '../prisma/client.js';
import { logActivity } from '../activity/activity-log.service.js';
import { addCalendarDays, formatLocal, isValidTimeZone, localParts, zonedTimeToUtc } from './time-zone.js';

/**
 * A person moving posts on the Schedule tab. It only changes when an already
 * approved post goes out, never whether it does. A post moved by hand is
 * pinned: the timing agent leaves it where the person put it.
 */
export interface PostMove {
  id: string;
  /** The time the person saw. If the post is no longer there, nothing moves. */
  from: Date;
  to: Date;
}
export type MoveResult = { ok: true; moves: PostMove[]; note: string | null } | { ok: false; error: string };

const HOUR = 3_600_000;
/** The publisher looks every few minutes; closer than this a post may already be on its way. */
const LEAD_MS = 5 * 60_000;
const FARTHEST_MS = 366 * 24 * HOUR;
const CHANGED = 'The schedule has changed since you opened it, so nothing was moved. Have another look and try again.';
const NAMES: Record<string, string> = { YOUTUBE: 'YouTube', INSTAGRAM: 'Instagram', FACEBOOK: 'Facebook', TIKTOK: 'TikTok' };

const brandOf = (brandId: string) =>
  prisma.brand.findUniqueOrThrow({ where: { id: brandId }, select: { audienceTimeZone: true, minPostGapHours: true } });
const zoneOf = (brand: { audienceTimeZone: string }) => (isValidTimeZone(brand.audienceTimeZone) ? brand.audienceTimeZone : 'UTC');

/** All of the moves, or none of them. */
export async function movePosts(brandId: string, moves: PostMove[], who: string, now = new Date()): Promise<MoveResult> {
  const real = moves.filter((move) => move.from.getTime() !== move.to.getTime());
  if (new Set(moves.map((move) => move.id)).size !== moves.length || moves.length > 100) return { ok: false, error: CHANGED };
  if (moves.some((move) => Number.isNaN(move.from.getTime()) || Number.isNaN(move.to.getTime()))) return { ok: false, error: 'Pick a day and a time.' };
  if (real.some((move) => move.to.getTime() < now.getTime() + LEAD_MS)) {
    return { ok: false, error: 'That time has already passed or is only minutes away. Pick a later one, or open the post and use “Publish now instead”.' };
  }
  if (real.some((move) => move.to.getTime() > now.getTime() + FARTHEST_MS)) return { ok: false, error: 'That is more than a year away. Pick an earlier day.' };
  if (real.length === 0) return { ok: true, moves: [], note: null };

  try {
    await prisma.$transaction(async (tx) => {
      for (const move of real) {
        const updated = await tx.contentItem.updateMany({
          where: { id: move.id, brandId, status: 'APPROVED', publishClaimedAt: null, scheduledFor: move.from },
          data: { scheduledFor: move.to, requestedFor: null, scheduleLocked: true, scheduleOptimizedAt: now },
        });
        if (updated.count !== 1) throw new Error(CHANGED);
      }
    });
  } catch (err) {
    if (err instanceof Error && err.message === CHANGED) return { ok: false, error: CHANGED };
    throw err;
  }
  const brand = await brandOf(brandId);
  const zone = zoneOf(brand);
  await Promise.all(real.map((move) => logActivity(move.id, 'CEO', 'Moved by hand', `${formatLocal(move.from, zone)} → ${formatLocal(move.to, zone)} by ${who}. The timing agent will not move it.`)));
  return { ok: true, moves: real, note: await tooClose(brandId, real.map((move) => move.id), brand.minPostGapHours) };
}

/** Moves one post to another day (YYYY-MM-DD on the audience's calendar): the same hour if this account is free then, else its nearest free hour. */
export async function movePostToDay(brandId: string, id: string, from: Date, day: string, who: string, now = new Date()): Promise<MoveResult> {
  const [, y, m, d] = (/^(\d{4})-(\d{2})-(\d{2})$/.exec(day) ?? []).map(Number);
  const item = await prisma.contentItem.findFirst({ where: { id, brandId }, select: { platform: true } });
  if (!y || !m || !d || !item || Number.isNaN(from.getTime())) return { ok: false, error: CHANGED };
  const brand = await brandOf(brandId);
  const zone = zoneOf(brand);
  const seen = localParts(from, zone);
  if (seen.year === y && seen.month === m && seen.day === d) return { ok: true, moves: [], note: null };

  const same = new Date(zonedTimeToUtc(y, m, d, seen.hour, zone).getTime() + seen.minute * 60_000);
  const hours = Array.from({ length: 16 }, (_, index) => zonedTimeToUtc(y, m, d, index + 7, zone)).sort(
    (a, b) => Math.abs(a.getTime() - same.getTime()) - Math.abs(b.getTime() - same.getTime()),
  );
  const open = [same, ...hours].filter((time) => time.getTime() >= now.getTime() + LEAD_MS);
  if (open.length === 0) return { ok: false, error: 'That day is nearly over. Pick another day, or open the post and use “Publish now instead”.' };

  const gap = brand.minPostGapHours * HOUR;
  const midnight = zonedTimeToUtc(y, m, d, 0, zone).getTime();
  const after = addCalendarDays(y, m, d, 1);
  const end = zonedTimeToUtc(after.year, after.month, after.day, 0, zone).getTime();
  const [waiting, sent] = await Promise.all([
    prisma.contentItem.findMany({
      where: { brandId, platform: item.platform, status: 'APPROVED', id: { not: id }, scheduledFor: { gte: new Date(midnight - gap), lte: new Date(end + gap) } },
      select: { scheduledFor: true },
    }),
    prisma.publishLog.findMany({ where: { platform: item.platform, publishedAt: { gte: new Date(midnight - gap) }, contentItem: { brandId } }, select: { publishedAt: true } }),
  ]);
  const taken = [...waiting.map((row) => row.scheduledFor!.getTime()), ...sent.map((row) => row.publishedAt.getTime())];
  const to = open.find((time) => taken.every((other) => Math.abs(other - time.getTime()) >= gap)) ?? open[0]!;
  return movePosts(brandId, [{ id, from, to }], who, now);
}

/** Wall-clock text from a date-and-time box ("2026-12-28T18:30") as an instant in the audience's zone. */
export function localTextToUtc(text: string, timeZone: string): Date | null {
  const [, y, m, d, hh, mm] = (/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(text) ?? []).map(Number);
  if (!y || !m || !d || hh === undefined || mm === undefined) return null;
  return new Date(zonedTimeToUtc(y, m, d, hh, timeZone).getTime() + mm * 60_000);
}

async function tooClose(brandId: string, ids: string[], gapHours: number): Promise<string | null> {
  const rows = await prisma.contentItem.findMany({ where: { brandId, status: 'APPROVED', scheduledFor: { not: null } }, select: { id: true, platform: true, scheduledFor: true } });
  const moved = new Set(ids);
  const tight = new Set<string>();
  for (const a of rows) {
    if (!moved.has(a.id)) continue;
    if (rows.some((b) => b.id !== a.id && b.platform === a.platform && Math.abs(b.scheduledFor!.getTime() - a.scheduledFor!.getTime()) < gapHours * HOUR)) {
      tight.add(NAMES[a.platform] ?? a.platform);
    }
  }
  return tight.size ? `Some ${[...tight].join(' and ')} posts are now less than ${gapHours} hours apart.` : null;
}
