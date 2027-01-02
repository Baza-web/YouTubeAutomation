import { prisma } from '../prisma/client.js';
import { sendTelegram } from '../notifications/telegram.js';
import { logActivity } from '../activity/activity-log.service.js';
import { normalise, ourTextStarts, type PlatformPost } from '../pipeline/duplicate-watch.js';
import { noteAgentRun } from './agent-run.js';

/**
 * The watchdog agent: every hour it looks over every brand for things that
 * went wrong or are about to, and tells the owner once per problem.
 *
 *  - the same video (same file, or same title) posted twice on one social,
 *    or booked to go out a second time
 *  - a post that failed or was cut off, and one that is overdue
 *  - comments that could not be posted
 *  - a social that lost its connection while videos are booked on it
 *  - another agent that has gone quiet
 *
 * When a social never confirmed a post, it looks at the brand's own account
 * and says whether the post is there.
 *
 * It only reads and reports. It never posts, retries, moves, rejects or
 * deletes anything. A problem that goes away closes itself.
 */

export type WatchdogKind = 'REPEAT_POSTED' | 'REPEAT_COMING' | 'POST_FAILED' | 'POST_LATE' | 'COMMENT_FAILED' | 'NOT_CONNECTED' | 'AGENT_QUIET';

export interface Finding {
  key: string;
  kind: WatchdogKind;
  brandId: string;
  urgent: boolean;
  title: string;
  detail: string;
  /** The tab on the brand page where it can be dealt with. */
  place: string;
  /** What it saw on the account itself (JSON), for a post that was never confirmed. */
  proof?: string;
}

/** What can still be stopped or saved comes before what has already happened. */
const ORDER: string[] = ['NOT_CONNECTED', 'REPEAT_COMING', 'POST_LATE', 'AGENT_QUIET', 'POST_FAILED', 'REPEAT_POSTED', 'COMMENT_FAILED'];
const byImportance = (a: { kind: string }, b: { kind: string }) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind);

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** The same video again within this long counts as a repeat; later than that it is a fair re-run. */
export const REPEAT_WITHIN_MS = 30 * DAY;
const SHOW_POSTED_REPEAT_MS = 7 * DAY;
const SHOW_FAILED_MS = 7 * DAY;
const LATE_AFTER_MS = HOUR;
const COMMENT_WINDOW_MS = 3 * DAY;
const KEEP_CLOSED_MS = 30 * DAY;

const NAME: Record<string, string> = { YOUTUBE: 'YouTube', INSTAGRAM: 'Instagram', FACEBOOK: 'Facebook', TIKTOK: 'TikTok' };
const nameOf = (platform: string) => NAME[platform] ?? platform;

function list(parts: string[]): string {
  return parts.length <= 1 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

function short(text: string, max = 70): string {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

function when(date: Date, timeZone: string, withTime = false): string {
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}), timeZone }).format(date);
}

// ------------------------------------------------------------------ repeats

export interface VideoOnSocial {
  /** The original card; copies for other socials share it. */
  rootId: string;
  platform: string;
  title: string;
  contentHash: string | null;
  at: Date;
  sent: boolean;
}

export const sameTitle = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export interface Repeat {
  latestRootId: string;
  title: string;
  platforms: string[];
  first: Date;
  latest: Date;
  sent: boolean;
  sameFile: boolean;
}

/** The same video twice on one social of one brand. One entry per later video, across its socials. */
export function findRepeats(videos: VideoOnSocial[]): Repeat[] {
  const sorted = [...videos].sort((a, b) => a.at.getTime() - b.at.getTime());
  const found = new Map<string, Repeat>();
  sorted.forEach((later, index) => {
    for (let i = index - 1; i >= 0; i--) {
      const earlier = sorted[i]!;
      if (later.at.getTime() - earlier.at.getTime() > REPEAT_WITHIN_MS) break;
      if (earlier.platform !== later.platform || earlier.rootId === later.rootId) continue;
      const sameFile = Boolean(later.contentHash) && later.contentHash === earlier.contentHash;
      const title = sameTitle(later.title);
      if (!sameFile && (title.length < 8 || title !== sameTitle(earlier.title))) continue;
      const known = found.get(later.rootId);
      if (!known) {
        found.set(later.rootId, { latestRootId: later.rootId, title: later.title, platforms: [later.platform], first: earlier.at, latest: later.at, sent: later.sent, sameFile });
      } else {
        if (!known.platforms.includes(later.platform)) known.platforms.push(later.platform);
        if (earlier.at < known.first) known.first = earlier.at;
        if (later.at > known.latest) known.latest = later.at;
        // Still to go out somewhere: there is time to change it.
        known.sent = known.sent && later.sent;
        known.sameFile = known.sameFile || sameFile;
      }
      break;
    }
  });
  return [...found.values()];
}

/** The file id Drive videos carry in their stored address (".../<driveFileId>-raw.mp4"). */
export const driveFileOf = (path: string | null) => path?.match(/\/([^/]+)-raw\.\w+(?:\?.*)?$/)?.[1] ?? null;

interface BrandRow {
  id: string;
  name: string;
  audienceTimeZone: string;
}

async function checkRepeats(brand: BrandRow, now: Date): Promise<Finding[]> {
  const items = await prisma.contentItem.findMany({
    where: {
      brandId: brand.id,
      OR: [{ status: 'APPROVED', scheduledFor: { not: null } }, { publishLogs: { some: { publishedAt: { gte: new Date(now.getTime() - REPEAT_WITHIN_MS - SHOW_POSTED_REPEAT_MS) } } } }],
    },
    select: { id: true, copyOfId: true, platform: true, topic: true, rawAssetPath: true, scheduledFor: true, publishLogs: { select: { publishedAt: true }, orderBy: { publishedAt: 'desc' }, take: 1 } },
  });
  const fileIds = [...new Set(items.map((item) => driveFileOf(item.rawAssetPath)).filter((id): id is string => !!id))];
  const clips = fileIds.length ? await prisma.driveSourceClip.findMany({ where: { brandId: brand.id, driveFileId: { in: fileIds } }, select: { driveFileId: true, contentHash: true } }) : [];
  const hashOf = new Map(clips.map((clip) => [clip.driveFileId, clip.contentHash || null]));
  const videos: VideoOnSocial[] = [];
  for (const item of items) {
    const sentAt = item.publishLogs[0]?.publishedAt ?? null;
    const at = sentAt ?? item.scheduledFor;
    if (!at) continue;
    const file = driveFileOf(item.rawAssetPath);
    videos.push({ rootId: item.copyOfId ?? item.id, platform: item.platform, title: item.topic, contentHash: file ? (hashOf.get(file) ?? null) : null, at, sent: Boolean(sentAt) });
  }
  return findRepeats(videos)
    .filter((repeat) => !repeat.sent || now.getTime() - repeat.latest.getTime() <= SHOW_POSTED_REPEAT_MS)
    .map((repeat) => {
      const where = list(repeat.platforms.map(nameOf));
      const why = repeat.sameFile ? 'It is the same video file.' : 'The titles are the same but the files are different, so it may be two takes of one item.';
      return repeat.sent
        ? {
            key: `repeat-posted:${repeat.latestRootId}`,
            kind: 'REPEAT_POSTED' as const,
            brandId: brand.id,
            urgent: false,
            title: `“${short(repeat.title)}” went out twice on ${where}`,
            detail: `Posted ${when(repeat.first, brand.audienceTimeZone)} and ${when(repeat.latest, brand.audienceTimeZone)}. ${why} If you don't want both, delete one on the social itself.`,
            place: 'history',
          }
        : {
            key: `repeat-coming:${repeat.latestRootId}`,
            kind: 'REPEAT_COMING' as const,
            brandId: brand.id,
            urgent: true,
            title: `“${short(repeat.title)}” is booked twice on ${where}`,
            detail: `${when(repeat.first, brand.audienceTimeZone)} and ${when(repeat.latest, brand.audienceTimeZone)}. ${why} You can still cancel one or change its title.`,
            place: 'schedule',
          };
    });
}

// ------------------------------------------------------------------ posts

const FAIL_ACTIONS = ['Publish failed', 'Uploaded, but needs attention', 'Posting was cut off part-way'];

/** Reads the brand's own recent posts on a social; null when it cannot. */
export type PostReader = (brandId: string, platform: string, since: Date) => Promise<PlatformPost[] | null>;

export type Proof = { state: 'LIVE'; id: string; url: string; at: string; kind: string } | { state: 'ABSENT' };

export function readProof(stored: string | null | undefined): Proof | null {
  if (!stored) return null;
  try {
    const value = JSON.parse(stored) as Proof;
    return value.state === 'LIVE' ? (value.id && value.url ? value : null) : value.state === 'ABSENT' ? value : null;
  } catch {
    return null;
  }
}

/** Is our video among the account's posts from around the time it was sent? Null = the list does not say. */
export function lookFor(video: { topic: string; caption: string | null; triedAt: Date }, posts: PlatformPost[], takenIds: Set<string>): Proof | null {
  const from = video.triedAt.getTime() - 2 * HOUR;
  const to = video.triedAt.getTime() + 3 * HOUR;
  const starts = ourTextStarts(video);
  if (starts.length === 0) return null;
  const match = posts.find((post) => {
    const at = post.postedAt.getTime();
    return post.kind !== 'STORY' && post.text && post.permalink && at >= from && at <= to && !takenIds.has(post.id) && starts.some((start) => normalise(post.text!).startsWith(start));
  });
  if (match) return { state: 'LIVE', id: match.id, url: match.permalink!, at: match.postedAt.toISOString(), kind: match.kind };
  // The platforms list 50 at a time: a full list may stop before the moment we care about.
  const reachesBack = posts.length < 50 || posts.some((post) => post.postedAt.getTime() < from);
  return reachesBack ? { state: 'ABSENT' } : null;
}

const UNCONFIRMED = /probably been posted|cut off part-way|timed out/i;
const ABOUT_STORY = /this Story|^Story:/i;

/** What a failed post means for the owner, in plain words. */
export function plainFailure(platform: string, action: string | null, detail: string | null): { title: string; detail: string; urgent: boolean } {
  const social = nameOf(platform);
  const text = `${action ?? ''} ${detail ?? ''}`;
  if (UNCONFIRMED.test(text)) {
    return { title: `may already be on ${social}`, detail: `${social} did not confirm the post in time. Look at the account first. Only try again if it is not there, or it goes out twice.`, urgent: true };
  }
  if (/ENOSPC|no space left/i.test(text)) return { title: `did not post to ${social}`, detail: 'The server ran out of space for a moment. That has been fixed, so it is safe to try again.', urgent: true };
  if (/quota|429|per day/i.test(text)) return { title: `did not post to ${social}`, detail: `${social}'s daily upload limit was reached. It can go out another day.`, urgent: true };
  if (/not connected|token|unauthori[sz]ed|401|expired/i.test(text)) return { title: `did not post to ${social}`, detail: `${social} did not accept the sign-in. Reconnect it under Setup, then try again.`, urgent: true };
  return { title: `did not post to ${social}`, detail: 'Open the video to see the reason and try again.', urgent: true };
}

async function checkPosts(brand: BrandRow, now: Date, look: PostReader | null): Promise<Finding[]> {
  const [failed, late] = await Promise.all([
    prisma.contentItem.findMany({
      where: { brandId: brand.id, status: 'FAILED', updatedAt: { gte: new Date(now.getTime() - SHOW_FAILED_MS) } },
      select: { id: true, topic: true, caption: true, platform: true, activityLog: { where: { action: { in: FAIL_ACTIONS } }, orderBy: { createdAt: 'desc' }, take: 6, select: { action: true, detail: true, createdAt: true } } },
    }),
    prisma.contentItem.findMany({
      where: { brandId: brand.id, status: 'APPROVED', scheduledFor: { lt: new Date(now.getTime() - LATE_AFTER_MS) } },
      select: { id: true, topic: true, platform: true, scheduledFor: true },
    }),
  ]);
  // The last try only: everything within ten minutes of the newest failure.
  const tries = failed.map((item) => {
    const newest = item.activityLog[0]?.createdAt.getTime() ?? 0;
    const lastTry = item.activityLog.filter((entry) => newest - entry.createdAt.getTime() < 10 * 60_000);
    const notStory = lastTry.filter((entry) => !ABOUT_STORY.test(entry.detail ?? ''));
    return { item, entry: notStory[0] ?? lastTry[0] ?? null, storyOnly: lastTry.length > 0 && notStory.length === 0 };
  });
  const proofs = await proveUnconfirmed(brand, tries.filter((row) => !row.storyOnly), now, look);

  const problems = tries.flatMap(({ item, entry, storyOnly }): Finding[] => {
    const base = { key: `failed:${item.id}`, kind: 'POST_FAILED' as const, brandId: brand.id, place: 'history' };
    const name = `“${short(item.topic)}”`;
    const social = nameOf(item.platform);
    if (storyOnly && entry && UNCONFIRMED.test(entry.detail ?? '')) {
      // A Story is gone after a day, so there is nothing left to check or fix.
      if (now.getTime() - entry.createdAt.getTime() > DAY) return [];
      return [{ ...base, urgent: false, title: `The ${social} Story of ${name} was not confirmed`, detail: `${social} was slow to answer. The Story is probably up; it disappears by itself after a day.` }];
    }
    const proof = proofs.get(item.id);
    if (proof?.state === 'LIVE') {
      return [{ ...base, urgent: false, title: `${name} is on ${social} after all`, detail: `${social} never confirmed it, so I looked: it went up ${when(new Date(proof.at), brand.audienceTimeZone, true)}. Mark it as posted, so it is not sent twice.`, proof: JSON.stringify(proof) }];
    }
    if (proof?.state === 'ABSENT') {
      return [{ ...base, urgent: true, title: `${name} did not post to ${social}`, detail: `${social} never confirmed it, so I looked at the account and it is not there. Open the video to send it again.`, proof: JSON.stringify(proof) }];
    }
    const reason = plainFailure(item.platform, entry?.action ?? null, entry?.detail ?? null);
    return [{ ...base, urgent: reason.urgent, title: `${name} ${reason.title}`, detail: reason.detail }];
  });
  return [
    ...problems,
    ...late.map((item) => ({
      key: `late:${item.id}`,
      kind: 'POST_LATE' as const,
      brandId: brand.id,
      urgent: true,
      title: `“${short(item.topic)}” is late on ${nameOf(item.platform)}`,
      detail: `It was due ${when(item.scheduledFor!, brand.audienceTimeZone, true)} and has not gone out.`,
      place: 'schedule',
    })),
  ];
}

/** Looks at the brand's own account for posts that were sent but never confirmed. Each is looked up once. */
async function proveUnconfirmed(
  brand: BrandRow,
  tries: Array<{ item: { id: string; topic: string; caption: string | null; platform: string }; entry: { action: string; detail: string | null; createdAt: Date } | null }>,
  now: Date,
  look: PostReader | null,
): Promise<Map<string, Proof>> {
  const out = new Map<string, Proof>();
  const unsure = tries.filter(({ entry }) => entry && UNCONFIRMED.test(`${entry.action} ${entry.detail ?? ''}`));
  if (unsure.length === 0) return out;
  const before = await prisma.watchdogIssue.findMany({ where: { brandId: brand.id, key: { in: unsure.map(({ item }) => `failed:${item.id}`) } }, select: { key: true, proof: true } });
  const stored = new Map(before.map((row) => [row.key, readProof(row.proof)]));
  const todo = new Map<string, typeof unsure>();
  for (const row of unsure) {
    const known = stored.get(`failed:${row.item.id}`);
    if (known) out.set(row.item.id, known);
    // Give the social an hour to show it before saying it is not there.
    else if (now.getTime() - row.entry!.createdAt.getTime() > HOUR) todo.set(row.item.platform, [...(todo.get(row.item.platform) ?? []), row]);
  }
  if (!look) return out;
  for (const [platform, rows] of todo) {
    try {
      const since = new Date(Math.min(...rows.map((row) => row.entry!.createdAt.getTime())) - DAY);
      const posts = await look(brand.id, platform, since);
      if (!posts) continue;
      const logs = await prisma.publishLog.findMany({ where: { platform, externalId: { in: posts.map((post) => post.id) }, contentItemId: { notIn: rows.map((row) => row.item.id) } }, select: { externalId: true } });
      const taken = new Set(logs.map((log) => log.externalId));
      for (const { item, entry } of rows) {
        const proof = lookFor({ topic: item.topic, caption: item.caption, triedAt: entry!.createdAt }, posts, taken);
        if (!proof) continue;
        if (proof.state === 'LIVE') taken.add(proof.id);
        out.set(item.id, proof);
      }
    } catch (err) {
      // Not being able to look leaves the plain "may already be there" message.
      console.error('[watchdog] could not look at the account', brand.id, platform, err);
    }
  }
  return out;
}

// ------------------------------------------------------------------ comments

async function checkComments(brand: BrandRow, now: Date): Promise<Finding[]> {
  const failed = await prisma.engagementTask.findMany({
    where: { brandId: brand.id, status: 'FAILED', decidedAt: { gte: new Date(now.getTime() - COMMENT_WINDOW_MS) } },
    orderBy: { decidedAt: 'desc' },
    select: { error: true },
  });
  if (failed.length === 0) return [];
  const reason = failed.map((task) => task.error).find((error) => error && !/\(failed\)/.test(error));
  return [
    {
      key: `comments:${brand.id}`,
      kind: 'COMMENT_FAILED',
      brandId: brand.id,
      urgent: false,
      title: failed.length === 1 ? 'A comment could not be posted' : `${failed.length} comments could not be posted`,
      detail: reason ? short(reason, 200) : 'YouTube, Instagram or Facebook refused and gave no reason. Often comments are turned off on that video.',
      place: 'talk',
    },
  ];
}

// ------------------------------------------------------------------ connections

export type StatusReader = (brandId: string) => Promise<Array<{ platform: string; status: string }>>;

async function checkConnections(brand: BrandRow, now: Date, read: StatusReader): Promise<Finding[]> {
  const booked = await prisma.contentItem.groupBy({
    by: ['platform'],
    where: { brandId: brand.id, status: 'APPROVED', platform: { not: 'TIKTOK' }, scheduledFor: { gte: now, lt: new Date(now.getTime() + 7 * DAY) } },
    _count: { _all: true },
  });
  if (booked.length === 0) return [];
  const status = new Map((await read(brand.id)).map((row) => [row.platform, row.status]));
  return booked
    .filter((row) => status.get(row.platform) !== 'CONNECTED')
    .map((row) => ({
      key: `connection:${brand.id}:${row.platform}`,
      kind: 'NOT_CONNECTED' as const,
      brandId: brand.id,
      urgent: true,
      title: `${nameOf(row.platform)} is not connected`,
      detail: `${row._count._all} ${row._count._all === 1 ? 'video is' : 'videos are'} booked there in the next 7 days and will not go out until it is connected again.`,
      place: 'setup',
    }));
}

// ------------------------------------------------------------------ the other agents

const EXPECTED: Array<{ agent: string; label: string; quietAfter: number }> = [
  { agent: 'TIMING', label: 'timing agent', quietAfter: 6 * HOUR },
  { agent: 'NICHE', label: 'niche agent', quietAfter: 6 * HOUR },
  { agent: 'REACH', label: 'reach agent', quietAfter: 6 * HOUR },
  { agent: 'ENGAGE', label: 'comment agent', quietAfter: 6 * HOUR },
];

/** An agent that worked in the last two weeks but not lately. Judged over the whole business, not per brand. */
export function quietAgents(last: Map<string, Date>, now: Date): Array<{ agent: string; label: string; hours: number }> {
  return EXPECTED.flatMap(({ agent, label, quietAfter }) => {
    const at = last.get(agent);
    if (!at) return [];
    const age = now.getTime() - at.getTime();
    return age > quietAfter && age < 14 * DAY ? [{ agent, label, hours: Math.round(age / HOUR) }] : [];
  });
}

async function checkAgents(brands: BrandRow[], now: Date): Promise<Finding[]> {
  const rows = await prisma.agentRun.groupBy({ by: ['agent'], where: { brandId: { in: brands.map((brand) => brand.id) } }, _max: { ranAt: true } });
  const last = new Map(rows.flatMap((row) => (row._max.ranAt ? [[row.agent, row._max.ranAt] as const] : [])));
  return quietAgents(last, now).map(({ agent, label, hours }) => ({
    key: `agent:${agent}`,
    kind: 'AGENT_QUIET' as const,
    brandId: brands[0]!.id,
    urgent: true,
    title: `The ${label} has stopped working`,
    detail: `Its last round, on any brand, was ${hours} hours ago. It normally works every hour.`,
    place: '',
  }));
}

// ------------------------------------------------------------------ one round

export interface WatchdogRound {
  accountId: string;
  open: number;
  fresh: number;
  closed: number;
  skipped: string[];
}

/** One look over a business: stores what is wrong, closes what is fixed, tells the owner about new things once. */
export async function watchAccount(accountId: string, read: StatusReader | null, now = new Date(), look: PostReader | null = null): Promise<WatchdogRound> {
  const brands = await prisma.brand.findMany({ where: { accountId }, orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }], select: { id: true, name: true, audienceTimeZone: true } });
  const round: WatchdogRound = { accountId, open: 0, fresh: 0, closed: 0, skipped: [] };
  if (brands.length === 0) return round;

  const findings: Finding[] = [];
  // A check that could not run says nothing about its problems, so those stay as they were.
  const unknown: Array<{ kinds: WatchdogKind[]; brandId?: string }> = [];
  const attempt = async (kinds: WatchdogKind[], brandId: string | undefined, check: () => Promise<Finding[]>) => {
    try {
      findings.push(...(await check()));
    } catch (err) {
      console.error('[watchdog] check failed', kinds.join(','), brandId ?? accountId, err);
      unknown.push({ kinds, brandId });
      round.skipped.push(kinds[0]!);
    }
  };
  for (const brand of brands) {
    await Promise.all([
      attempt(['REPEAT_POSTED', 'REPEAT_COMING'], brand.id, () => checkRepeats(brand, now)),
      attempt(['POST_FAILED', 'POST_LATE'], brand.id, () => checkPosts(brand, now, look)),
      attempt(['COMMENT_FAILED'], brand.id, () => checkComments(brand, now)),
      read ? attempt(['NOT_CONNECTED'], brand.id, () => checkConnections(brand, now, read)) : unknown.push({ kinds: ['NOT_CONNECTED'], brandId: brand.id }),
    ]);
  }
  await attempt(['AGENT_QUIET'], undefined, () => checkAgents(brands, now));

  const known = new Map((await prisma.watchdogIssue.findMany({ where: { accountId } })).map((issue) => [issue.key, issue]));
  const fresh: Array<Finding & { id: string }> = [];
  for (const finding of findings) {
    const { key, ...rest } = finding;
    const before = known.get(key);
    if (before && !before.resolvedAt) {
      await prisma.watchdogIssue.update({ where: { id: before.id }, data: { ...rest, lastSeenAt: now } });
      continue;
    }
    // New, or back after it had gone away. createMany + skipDuplicates: of two rounds that race, one tells the owner.
    if (before) {
      const reopened = await prisma.watchdogIssue.updateMany({ where: { id: before.id, resolvedAt: { not: null } }, data: { ...rest, firstSeenAt: now, lastSeenAt: now, resolvedAt: null, dismissedAt: null } });
      if (reopened.count > 0) fresh.push({ ...finding, id: before.id });
    } else {
      const written = await prisma.watchdogIssue.createMany({ data: [{ accountId, key, ...rest, firstSeenAt: now, lastSeenAt: now }], skipDuplicates: true });
      if (written.count > 0) {
        const row = await prisma.watchdogIssue.findUniqueOrThrow({ where: { accountId_key: { accountId, key } }, select: { id: true } });
        fresh.push({ ...finding, id: row.id });
      }
    }
  }

  const seen = new Set(findings.map((finding) => finding.key));
  const gone = [...known.values()].filter(
    (issue) => !issue.resolvedAt && !seen.has(issue.key) && !unknown.some((skip) => skip.kinds.includes(issue.kind as WatchdogKind) && (!skip.brandId || skip.brandId === issue.brandId)),
  );
  if (gone.length > 0) await prisma.watchdogIssue.updateMany({ where: { id: { in: gone.map((issue) => issue.id) } }, data: { resolvedAt: now } });
  await prisma.watchdogIssue.deleteMany({ where: { accountId, resolvedAt: { lt: new Date(now.getTime() - KEEP_CLOSED_MS) } } });

  for (const brand of brands) {
    const count = findings.filter((finding) => finding.brandId === brand.id && finding.kind !== 'AGENT_QUIET').length;
    await noteAgentRun(brand.id, 'WATCHDOG', count === 0 ? 'Checked posts, bookings, comments and connections. All clear.' : `Found ${count} ${count === 1 ? 'thing' : 'things'} to look at.`, now);
  }

  if (fresh.length > 0) await tell(accountId, fresh, new Map(brands.map((brand) => [brand.id, brand.name])), now);
  round.open = findings.length;
  round.fresh = fresh.length;
  round.closed = gone.length;
  return round;
}

/** One message for everything new in this round, on the bell and on Telegram. */
async function tell(accountId: string, fresh: Array<Finding & { id: string }>, names: Map<string, string>, now: Date): Promise<void> {
  const ordered = [...fresh].sort(byImportance);
  const line = (finding: Finding) => (finding.kind === 'AGENT_QUIET' ? finding.title : `${names.get(finding.brandId) ?? 'A brand'}: ${finding.title}`);
  const first = ordered[0]!;
  const title = ordered.length === 1 ? `Watchdog — ${line(first)}` : `Watchdog — ${ordered.length} new things to look at`;
  const lines = ordered.length === 1 ? [first.detail] : ordered.slice(0, 5).map((finding) => `• ${line(finding)}`);
  if (ordered.length > 5) lines.push(`and ${ordered.length - 5} more on your dashboard`);
  try {
    await prisma.notification.upsert({
      where: { contentItemId_kind: { contentItemId: first.id, kind: 'WATCHDOG' } },
      create: { accountId, brandId: first.brandId, contentItemId: first.id, kind: 'WATCHDOG', title, body: lines.join('\n'), createdAt: now },
      update: { title, body: lines.join('\n'), createdAt: now, readAt: null },
    });
    await sendTelegram(accountId, `⚠️ ${title}\n\n${lines.join('\n')}`);
  } catch (err) {
    console.error('[watchdog] could not tell the owner', accountId, err);
  }
}

export async function runWatchdogPass(budgetMs: number, read: StatusReader | null, now = new Date(), look: PostReader | null = null): Promise<WatchdogRound[]> {
  const started = Date.now();
  const accounts = await prisma.account.findMany({ where: { brands: { some: {} } }, select: { id: true } });
  const rounds: WatchdogRound[] = [];
  for (const account of accounts) {
    if (Date.now() - started > budgetMs) break;
    try {
      rounds.push(await watchAccount(account.id, read, now, look));
    } catch (err) {
      console.error('[watchdog] round failed', account.id, err);
    }
  }
  return rounds;
}

// ------------------------------------------------------------------ for the page

export interface WatchdogView {
  checkedAt: Date | null;
  issues: Array<{ id: string; key: string; brandId: string; kind: string; urgent: boolean; title: string; detail: string; brandName: string; href: string; postUrl: string | null; firstSeenAt: Date }>;
}

/** `brandIds` limits it to some of the business's brands. */
export async function watchdogView(accountId: string, brandIds?: readonly string[]): Promise<WatchdogView> {
  const only = brandIds ? { brandId: { in: [...brandIds] } } : {};
  const [rows, last] = await Promise.all([
    prisma.watchdogIssue.findMany({
      where: { accountId, ...only, resolvedAt: null, dismissedAt: null },
      orderBy: { firstSeenAt: 'desc' },
      include: { brand: { select: { name: true, slug: true } } },
    }),
    prisma.agentRun.findFirst({ where: { agent: 'WATCHDOG', ...only, brand: { accountId } }, orderBy: { ranAt: 'desc' }, select: { ranAt: true } }),
  ]);
  return {
    checkedAt: last?.ranAt ?? null,
    issues: rows.sort(byImportance).map((row) => ({
      id: row.id,
      key: row.key,
      brandId: row.brandId,
      kind: row.kind,
      urgent: row.urgent,
      title: row.title,
      detail: row.detail,
      brandName: row.kind === 'AGENT_QUIET' ? 'All brands' : row.brand.name,
      href: `/brands/${row.brand.slug}${row.place ? `#${row.place}` : ''}`,
      postUrl: foundUrl(row.proof),
      firstSeenAt: row.firstSeenAt,
    })),
  };
}

function foundUrl(stored: string | null): string | null {
  const proof = readProof(stored);
  return proof?.state === 'LIVE' && /^https:\/\//.test(proof.url) ? proof.url : null;
}

/**
 * "Mark as posted", pressed by the owner on a post the watchdog found on the
 * account. Writes down what already happened; nothing is sent anywhere.
 */
export async function confirmFoundPost(accountId: string, issueId: string): Promise<boolean> {
  const issue = await prisma.watchdogIssue.findFirst({ where: { id: issueId, accountId, kind: 'POST_FAILED', resolvedAt: null } });
  const proof = readProof(issue?.proof);
  if (!issue || proof?.state !== 'LIVE') return false;
  const itemId = issue.key.replace(/^failed:/, '');
  const item = await prisma.contentItem.findFirst({ where: { id: itemId, brandId: issue.brandId, brand: { accountId } }, select: { id: true, platform: true, madeForKids: true } });
  if (!item) return false;
  const placement = item.platform === 'YOUTUBE' ? null : proof.kind;
  const done = await prisma.$transaction(async (tx) => {
    const updated = await tx.contentItem.updateMany({ where: { id: item.id, status: 'FAILED' }, data: { status: 'PUBLISHED', publishedUrl: proof.url } });
    if (updated.count === 0) return false;
    // An unconfirmed post may already have a line without its real address: correct that one.
    const line = await tx.publishLog.findFirst({ where: { contentItemId: item.id, platform: item.platform, OR: [{ externalId: proof.id }, { placement }] } });
    const real = { externalId: proof.id, url: proof.url, publishedAt: new Date(proof.at) };
    if (line) await tx.publishLog.update({ where: { id: line.id }, data: real });
    else await tx.publishLog.create({ data: { contentItemId: item.id, platform: item.platform, placement, madeForKids: item.madeForKids, ...real } });
    await tx.watchdogIssue.update({ where: { id: issue.id }, data: { resolvedAt: new Date() } });
    return true;
  });
  if (done) await logActivity(item.id, 'Publishing', 'Marked as posted', `The watchdog found it on the account: ${proof.url}`);
  return done;
}

/** The owner has seen it. It stays hidden until the problem goes away and comes back. */
export async function dismissWatchdogIssue(accountId: string, issueId: string): Promise<boolean> {
  const updated = await prisma.watchdogIssue.updateMany({ where: { id: issueId, accountId, dismissedAt: null }, data: { dismissedAt: new Date() } });
  return updated.count > 0;
}

/** Open problems in one line each, for the morning brief. */
export async function openProblems(brandId: string): Promise<string[]> {
  const rows = await prisma.watchdogIssue.findMany({ where: { brandId, resolvedAt: null, dismissedAt: null }, orderBy: { firstSeenAt: 'desc' }, select: { kind: true, title: true, detail: true } });
  return rows.sort(byImportance).slice(0, 6).map((row) => `${row.title}. ${row.detail}`);
}
