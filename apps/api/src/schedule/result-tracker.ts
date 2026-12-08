import { prisma } from '../prisma/client.js';
import { asRecord, count, listAt, openAccountSession, type AccountAccess } from './account-stats.js';
import type { OwnPost } from './evidence.js';

/**
 * The timing agent's own measurement of what it published.
 *
 * A video's lifetime views say little about the hour it went out: an old
 * video has simply had longer to collect them. So every video this app
 * publishes to YouTube is read once, about a day after it went out, and
 * that reading is kept. Comparing day-after numbers with day-after numbers
 * is what lets the agent say "this hour works better for this channel"
 * and mean it.
 *
 * Read-only on YouTube. Only videos published through this app are
 * measured (those are the ones whose exact publish time it knows).
 */

/** Read a video once it is at least this old … */
const MEASURE_AFTER_HOURS = 24;
/** … and not once it is older than this — a later reading is no longer a "first day" number. */
const MEASURE_BEFORE_HOURS = 72;

export async function measureDuePosts(brandId: string, access: AccountAccess, now = new Date()): Promise<number> {
  const due = await prisma.publishLog.findMany({
    where: {
      platform: 'YOUTUBE',
      contentItem: { brandId },
      publishedAt: {
        gte: new Date(now.getTime() - MEASURE_BEFORE_HOURS * 3_600_000),
        lte: new Date(now.getTime() - MEASURE_AFTER_HOURS * 3_600_000),
      },
    },
    select: { externalId: true, publishedAt: true },
  });
  if (due.length === 0) return 0;
  const already = new Set(
    (await prisma.postMeasurement.findMany({ where: { platform: 'YOUTUBE', externalId: { in: due.map((log) => log.externalId) } }, select: { externalId: true } })).map(
      (row) => row.externalId,
    ),
  );
  const pending = due.filter((log) => log.externalId && !already.has(log.externalId));
  if (pending.length === 0) return 0;

  const session = await openAccountSession('YOUTUBE', access);
  if (!session) return 0;
  const details = await session.execute('YOUTUBE_GET_VIDEO_DETAILS_BATCH', { id: pending.map((log) => log.externalId).slice(0, 50), parts: ['statistics'] });
  let measured = 0;
  for (const video of listAt(details.data, 'items')) {
    const id = typeof video.id === 'string' ? video.id : null;
    const log = pending.find((entry) => entry.externalId === id);
    const statistics = asRecord(video.statistics);
    if (!id || !log || !statistics) continue;
    const saved = await prisma.postMeasurement
      .create({
        data: {
          brandId,
          platform: 'YOUTUBE',
          externalId: id,
          publishedAt: log.publishedAt,
          views: Math.round(count(statistics.viewCount)),
          likes: Math.round(count(statistics.likeCount)),
          comments: Math.round(count(statistics.commentCount)),
          ageHours: (now.getTime() - log.publishedAt.getTime()) / 3_600_000,
          measuredAt: now,
        },
      })
      .catch(() => null); // unique(platform, externalId) — another pass measured it first
    if (saved) measured += 1;
  }
  return measured;
}

/**
 * Swaps in the day-after reading wherever one exists, and adds measured
 * videos the channel listing no longer reaches. A reading taken a little
 * later than 24 hours is scaled back to a 24-hour figure.
 */
export async function withMeasurements(brandId: string, platform: string, posts: OwnPost[]): Promise<OwnPost[]> {
  const rows = await prisma.postMeasurement.findMany({ where: { brandId, platform }, orderBy: { publishedAt: 'desc' }, take: 200 });
  if (rows.length === 0) return posts;
  const byId = new Map(rows.map((row) => [row.externalId, row]));
  const merged: OwnPost[] = posts.filter((post) => !post.id || !byId.has(post.id));
  for (const row of rows) {
    merged.push({
      id: row.externalId,
      at: row.publishedAt,
      engagement: (row.views + 5 * row.likes + 10 * row.comments) / Math.sqrt(Math.max(1, row.ageHours / 24)),
      measured: true,
    });
  }
  return merged;
}
