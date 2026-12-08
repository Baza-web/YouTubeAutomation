import { Composio } from '@composio/core';
import type { Platform } from '@baza/shared';
import { localParts } from './time-zone.js';
import type { AccountNumbers, OwnPost } from './evidence.js';

/**
 * What a connected account itself can tell the timing agent. Read-only:
 * nothing here posts, edits or deletes anything on any platform.
 *
 *  - Instagram: the hours its followers are online (Instagram only gives
 *    this to accounts with 100+ followers) and how its recent posts did.
 *  - Facebook: how the Page's recent posts did.
 *  - YouTube: how the channel's recent videos did.
 *
 * Every read is best-effort. A platform that answers with nothing, or in a
 * shape this does not recognise, simply contributes nothing — the agent
 * then leans on published research instead, and says so.
 */

export type AccountStats = AccountNumbers;

export interface AccountAccess {
  apiKey: string;
  userId: string;
  connectedAccountId: string;
  /** Facebook only: the Page this brand posts to. */
  pageId?: string;
}

export type Session = { execute: (slug: string, args: Record<string, unknown>) => Promise<{ resultType?: string; data?: unknown }> };

const EMPTY: AccountStats = { online: null, posts: [] };
/** A post this young is still collecting its first likes — reading it now would make its hour look weak. */
const MIN_AGE_MS = 48 * 3_600_000;

export async function openAccountSession(platform: Platform, access: AccountAccess): Promise<Session | null> {
  const toolkit = platform === 'YOUTUBE' ? 'youtube' : platform === 'INSTAGRAM' ? 'instagram' : platform === 'FACEBOOK' ? 'facebook' : null;
  if (!toolkit) return null;
  const composio = new Composio({ apiKey: access.apiKey });
  return (await composio.create(access.userId, {
    toolkits: [toolkit],
    connectedAccounts: { [toolkit]: access.connectedAccountId },
  })) as unknown as Session;
}

export async function collectAccountStats(platform: Platform, access: AccountAccess, timeZone: string, now = new Date()): Promise<AccountStats> {
  const session = await openAccountSession(platform, access);
  if (!session) return EMPTY;

  if (platform === 'INSTAGRAM') {
    const [online, posts] = await Promise.all([
      instagramOnline(session, timeZone, now).catch(() => null),
      instagramPosts(session, now).catch(() => []),
    ]);
    return { online, posts };
  }
  if (platform === 'FACEBOOK') {
    if (!access.pageId) return EMPTY;
    return { online: null, posts: await facebookPosts(session, access.pageId, now).catch(() => []) };
  }
  return { online: null, posts: await youtubePosts(session, now).catch(() => []) };
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** Finds the list a tool answered with, whether it sits at `data.<key>` or one level further down. */
export function listAt(data: unknown, key: string): Array<Record<string, unknown>> {
  const top = asRecord(data);
  if (!top) return [];
  const direct = top[key];
  if (Array.isArray(direct)) return direct.filter((entry): entry is Record<string, unknown> => !!asRecord(entry));
  for (const inner of Object.values(top)) {
    const nested = asRecord(inner)?.[key];
    if (Array.isArray(nested)) return nested.filter((entry): entry is Record<string, unknown> => !!asRecord(entry));
  }
  return [];
}

export function count(value: unknown): number {
  const number = typeof value === 'string' ? Number(value) : typeof value === 'number' ? value : 0;
  return Number.isFinite(number) && number > 0 ? number : 0;
}

function when(value: unknown): Date | null {
  if (typeof value !== 'string') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Instagram's "online_followers": for each of the last days, how many
 * followers were online in each hour. Each day arrives as
 * `{ value: { "0": n, … "23": n }, end_time }`; hour "0" is the first hour
 * of that day as Instagram counts days, so the real instant of hour h is
 * the day's start (end_time minus a day) plus h hours — which is then read
 * on the audience's own clock.
 */
async function instagramOnline(session: Session, timeZone: string, now: Date): Promise<number[][] | null> {
  const until = Math.floor(now.getTime() / 1000) - 86_400;
  const answer = await session.execute('INSTAGRAM_GET_USER_INSIGHTS', {
    metric: ['online_followers'],
    period: 'lifetime',
    since: until - 21 * 86_400,
    until,
  });
  const metric = listAt(answer.data, 'data').find((entry) => entry.name === 'online_followers');
  const days = Array.isArray(metric?.values) ? (metric.values as unknown[]) : [];
  const sums = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  const samples = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  let seen = 0;
  for (const day of days) {
    const record = asRecord(day);
    const end = when(record?.end_time);
    const hours = asRecord(record?.value);
    if (!end || !hours) continue;
    const dayStart = end.getTime() - 86_400_000;
    for (const [key, value] of Object.entries(hours)) {
      const hour = Number(key);
      if (!Number.isInteger(hour) || hour < 0 || hour > 23) continue;
      const local = localParts(new Date(dayStart + hour * 3_600_000), timeZone);
      sums[local.weekday]![local.hour]! += count(value);
      samples[local.weekday]![local.hour]! += 1;
      seen += count(value);
    }
  }
  if (seen <= 0) return null;
  return sums.map((row, weekday) => row.map((sum, hour) => (samples[weekday]![hour]! > 0 ? sum / samples[weekday]![hour]! : 0)));
}

async function instagramPosts(session: Session, now: Date): Promise<OwnPost[]> {
  const answer = await session.execute('INSTAGRAM_GET_IG_USER_MEDIA', {
    ig_user_id: 'me',
    limit: 100,
    fields: 'id,media_product_type,timestamp,like_count,comments_count',
  });
  return listAt(answer.data, 'data').flatMap((media) => {
    const at = when(media.timestamp);
    // Stories vanish after a day and carry no likes — they would only drag the averages down.
    if (!at || media.media_product_type === 'STORY' || now.getTime() - at.getTime() < MIN_AGE_MS) return [];
    return [{ id: typeof media.id === 'string' ? media.id : undefined, at, engagement: count(media.like_count) + 2 * count(media.comments_count) }];
  });
}

async function facebookPosts(session: Session, pageId: string, now: Date): Promise<OwnPost[]> {
  const answer = await session.execute('FACEBOOK_LIST_PUBLISHED_PAGE_POSTS', {
    page_id: pageId,
    limit: 100,
    fields: 'id,created_time,shares,reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0)',
  });
  return listAt(answer.data, 'data').flatMap((post) => {
    const at = when(post.created_time);
    if (!at || now.getTime() - at.getTime() < MIN_AGE_MS) return [];
    const reactions = count(asRecord(asRecord(post.reactions)?.summary)?.total_count);
    const comments = count(asRecord(asRecord(post.comments)?.summary)?.total_count);
    const shares = count(asRecord(post.shares)?.count);
    return [{ id: typeof post.id === 'string' ? post.id : undefined, at, engagement: reactions + 2 * comments + 3 * shares }];
  });
}

/**
 * A video keeps collecting views for as long as it is up, so an old video
 * always "wins" on raw views. Dividing by the square root of its age in
 * days is a rough way to compare a week-old video with a year-old one.
 */
async function youtubePosts(session: Session, now: Date): Promise<OwnPost[]> {
  const listed = await session.execute('YOUTUBE_LIST_CHANNEL_VIDEOS', { mine: true, maxResults: 50, part: 'snippet' });
  const ids = listAt(listed.data, 'items')
    .map((item) => {
      const snippetId = asRecord(asRecord(item.snippet)?.resourceId)?.videoId;
      const contentId = asRecord(item.contentDetails)?.videoId;
      const plainId = typeof item.id === 'string' ? item.id : asRecord(item.id)?.videoId;
      return [snippetId, contentId, plainId].find((id): id is string => typeof id === 'string' && id.length > 0);
    })
    .filter((id): id is string => !!id);
  if (ids.length === 0) return [];
  const details = await session.execute('YOUTUBE_GET_VIDEO_DETAILS_BATCH', { id: ids, parts: ['snippet', 'statistics'] });
  return listAt(details.data, 'items').flatMap((video) => {
    const at = when(asRecord(video.snippet)?.publishedAt);
    // Under a day old it has barely been shown to anyone yet; the agent's
    // own day-after reading (result-tracker.ts) covers it from then on.
    if (!at || now.getTime() - at.getTime() < 86_400_000) return [];
    const ageDays = Math.max(1, (now.getTime() - at.getTime()) / 86_400_000);
    return [{ id: typeof video.id === 'string' ? video.id : undefined, at, engagement: count(asRecord(video.statistics)?.viewCount) / Math.sqrt(ageDays) }];
  });
}
