import type { Platform } from '@baza/shared';
import { loadGuideBrief } from './marketing-guide.js';
import { hasMaskedGap, loadVoiceBrief } from './owner-voice.js';
import { prisma } from '../prisma/client.js';
import { memoryBrief, parseBrandMemory } from './brand-memory.js';
import { askClaude, firstJsonObject, modelLadder } from '../common/ai/claude.js';
import { SocialConnectionService } from '../integration/social-connection.service.js';
import { asRecord, count, listAt, openAccountSession, type AccountAccess, type Session } from '../schedule/account-stats.js';
import { formatLocal, isValidTimeZone } from '../schedule/time-zone.js';
import { extractPreviewFrames } from '../render/drive-frame-extractor.js';
import { noteAgentRun } from './agent-run.js';
import { cleanLessonNotes, parsePerformanceNotes, performanceBrief, type PerformanceNotes } from './performance-learning.js';

/**
 * The reach agent, for Human Studio brands: gets each video in front of
 * people who do not follow the brand yet.
 *
 * Nothing can promise a video goes viral. What platforms reward when they
 * show a video to non-followers is known, though: an opening second that
 * stops the scroll, a caption with the words people search for, and videos
 * people share and save. So this agent does three things:
 *
 *  1. Reach check (before you approve). For every video waiting for
 *     approval it looks at the real opening frames and the caption, scores
 *     how likely it is to reach new people, and writes a stronger on-screen
 *     hook line, a search-friendly caption with a few niche hashtags, and
 *     short tips. Advice only — the caption changes only if the owner
 *     presses "Use this caption".
 *  2. Measure (after posting). Each Instagram post is read once, two days
 *     after it went out: accounts reached, views, shares, saves, average
 *     watch time, and the followers the account had. Reach above the
 *     follower count means the post travelled beyond followers. Instagram's
 *     own account numbers also say what share of the week's reach came from
 *     non-followers.
 *  3. Learn. Once two posts have been measured it compares them and writes
 *     down what reached new people and what did not. The caption writer
 *     reads that note before it captions the next clip, and the reach check
 *     uses it too.
 *
 * Per brand only. Read-only on every platform: it never posts, comments or
 * changes anything there.
 */

export interface ReachCheck {
  /** 1–10: how likely this video is to reach people who do not follow the brand. */
  score: number;
  /** What the first second shows and whether it stops the scroll. */
  opening: string;
  /** A short on-screen line for the first second (the owner adds it in the editor). */
  hookLine: string;
  /** A caption written for search and shares, with a few niche hashtags. */
  caption: string;
  searchWords: string[];
  tips: string[];
  /** Whether this one is a good Instagram trial reel (shown only to non-followers first). */
  trialReel: boolean;
  trialReason: string;
  /** How many real frames the check looked at (0 = caption only). */
  frames: number;
}

export type ReachNotes = PerformanceNotes;

/** Instagram's numbers for a post settle over the first couple of days. */
const MEASURE_AFTER_HOURS = 36;
const MEASURE_BEFORE_HOURS = 8 * 24;
const MIN_POSTS_TO_LEARN = 2;
/** Reach checks per brand per pass — each one downloads the video and asks Claude once. */
const CHECKS_PER_PASS = 2;
const MAX_VIDEO_BYTES = 150 * 1024 * 1024;
/** The account-wide non-follower share is read again at most this often. */
const SHARE_EVERY_MS = 12 * 3_600_000;

const socialConnectionService = new SocialConnectionService(process.env.COMPOSIO_API_KEY);

async function accessFor(brand: { id: string; slug: string }, platform: Platform): Promise<AccountAccess | null> {
  const apiKey = process.env.COMPOSIO_API_KEY;
  if (!apiKey || !socialConnectionService.isConfigured) return null;
  const connected = await socialConnectionService.getConnectedAccount(brand.id, platform).catch(() => null);
  if (!connected) return null;
  return { apiKey, userId: connected.userId ?? brand.slug, connectedAccountId: connected.composioConnectedAccountId, pageId: connected.pageId };
}

const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').slice(0, max) : '');
const lines = (value: unknown, max: number, chars = 200) =>
  Array.isArray(value) ? value.map((entry) => text(entry, chars)).filter(Boolean).slice(0, max) : [];

export function parseReachCheck(stored: string | null | undefined): ReachCheck | null {
  if (!stored) return null;
  try {
    return cleanReachCheck(JSON.parse(stored) as Record<string, unknown>, null);
  } catch {
    return null;
  }
}

function cleanReachCheck(raw: Record<string, unknown>, frames: number | null): ReachCheck | null {
  const score = Math.round(Number(raw.score));
  const caption = typeof raw.caption === 'string' ? raw.caption.replace(/\r\n?/g, '\n').trim().slice(0, 2200) : '';
  if (!Number.isFinite(score) || !caption) return null;
  return {
    score: Math.min(10, Math.max(1, score)),
    opening: text(raw.opening, 300),
    hookLine: text(raw.hookLine, 60),
    caption,
    searchWords: lines(raw.searchWords, 8, 60),
    tips: lines(raw.tips, 4),
    trialReel: raw.trialReel === true,
    trialReason: text(raw.trialReason, 200),
    frames: frames ?? (Number.isInteger(raw.frames) ? Number(raw.frames) : 0),
  };
}

export const parseReachNotes = parsePerformanceNotes;

/** Lines for the caption writer and the reach check. */
export function reachBrief(notes: ReachNotes | null | undefined, nonFollowerShare?: number | null): string[] {
  const out = performanceBrief(notes).map((line) => line.replace("What this channel's posted videos have shown so far", 'What has reached new people on this brand so far'));
  if (typeof nonFollowerShare === 'number') out.unshift(`Last week ${Math.round(nonFollowerShare * 100)}% of this brand's Instagram reach came from people who do not follow it.`);
  return out;
}

export async function loadReachBrief(brandId: string): Promise<string[]> {
  const brand = await prisma.brand.findUnique({ where: { id: brandId }, select: { reachNotes: true, nonFollowerShare: true } });
  return reachBrief(parseReachNotes(brand?.reachNotes), brand?.nonFollowerShare);
}

// ---------------------------------------------------------------- measuring

function metricValue(insights: unknown, name: string): number | null {
  const entry = listAt(insights, 'data').find((row) => row.name === name);
  if (!entry) return null;
  const total = asRecord(entry.total_value)?.value;
  if (total !== undefined) return count(total);
  const first = Array.isArray(entry.values) ? asRecord(entry.values[0])?.value : undefined;
  return first === undefined ? null : count(first);
}

function findNumber(data: unknown, key: string, depth = 0): number | null {
  const record = asRecord(data);
  if (!record || depth > 3) return null;
  if (key in record) return count(record[key]);
  for (const inner of Object.values(record)) {
    const found = findNumber(inner, key, depth + 1);
    if (found !== null) return found;
  }
  return null;
}

/** Reads each Instagram post once, about two days after it went out. Returns how many were read. */
export async function measureInstagramPosts(brandId: string, session: Session, now = new Date()): Promise<number> {
  const due = await prisma.publishLog.findMany({
    where: {
      platform: 'INSTAGRAM',
      contentItem: { brandId },
      NOT: [{ placement: 'STORY' }, { externalId: { startsWith: 'unconfirmed-' } }],
      publishedAt: {
        gte: new Date(now.getTime() - MEASURE_BEFORE_HOURS * 3_600_000),
        lte: new Date(now.getTime() - MEASURE_AFTER_HOURS * 3_600_000),
      },
    },
    select: { externalId: true, publishedAt: true },
  });
  if (due.length === 0) return 0;
  const already = new Set(
    (await prisma.postMeasurement.findMany({ where: { platform: 'INSTAGRAM', externalId: { in: due.map((log) => log.externalId) } }, select: { externalId: true } })).map(
      (row) => row.externalId,
    ),
  );
  const pending = due.filter((log) => !already.has(log.externalId));
  if (pending.length === 0) return 0;

  const info = await session.execute('INSTAGRAM_GET_USER_INFO', { ig_user_id: 'me', fields: 'id,followers_count' }).catch(() => null);
  const followers = info ? findNumber(info.data, 'followers_count') : null;
  const listed = await session.execute('INSTAGRAM_GET_IG_USER_MEDIA', {
    ig_user_id: 'me',
    limit: 50,
    fields: 'id,media_product_type,timestamp,like_count,comments_count,insights.metric(reach,views,saved,shares,ig_reels_avg_watch_time)',
  });
  let measured = 0;
  for (const media of listAt(listed.data, 'data')) {
    const id = typeof media.id === 'string' ? media.id : null;
    const log = pending.find((entry) => entry.externalId === id);
    if (!id || !log) continue;
    const insights = media.insights;
    const saved = await prisma.postMeasurement
      .create({
        data: {
          brandId,
          platform: 'INSTAGRAM',
          externalId: id,
          publishedAt: log.publishedAt,
          views: Math.round(metricValue(insights, 'views') ?? 0),
          likes: Math.round(count(media.like_count)),
          comments: Math.round(count(media.comments_count)),
          reach: metricValue(insights, 'reach'),
          shares: metricValue(insights, 'shares'),
          saves: metricValue(insights, 'saved'),
          avgWatchMs: metricValue(insights, 'ig_reels_avg_watch_time'),
          followers,
          ageHours: (now.getTime() - log.publishedAt.getTime()) / 3_600_000,
          measuredAt: now,
        },
      })
      .catch(() => null);
    if (saved) measured += 1;
  }
  return measured;
}

/** Instagram's own split of the last week's reach into followers and non-followers. Null when it gives none. */
export async function readNonFollowerShare(session: Session, now = new Date()): Promise<number | null> {
  const until = Math.floor(now.getTime() / 1000);
  const answer = await session.execute('INSTAGRAM_GET_USER_INSIGHTS', {
    metric: ['reach'],
    period: 'day',
    metric_type: 'total_value',
    breakdown: 'follow_type',
    since: until - 7 * 86_400,
    until,
  });
  return nonFollowerShareFrom(answer.data);
}

export function nonFollowerShareFrom(data: unknown): number | null {
  const reach = listAt(data, 'data').find((entry) => entry.name === 'reach');
  const breakdowns = asRecord(reach?.total_value)?.breakdowns;
  const results = Array.isArray(breakdowns) ? asRecord(breakdowns[0])?.results : null;
  if (!Array.isArray(results)) return null;
  let followers = 0;
  let others = 0;
  for (const row of results) {
    const record = asRecord(row);
    const kind = Array.isArray(record?.dimension_values) ? String(record.dimension_values[0]).toUpperCase() : '';
    if (kind === 'FOLLOWER') followers += count(record?.value);
    else if (kind.includes('NON')) others += count(record?.value);
  }
  return followers + others > 0 ? others / (followers + others) : null;
}

// ---------------------------------------------------------------- learning

const NOTES_PROMPT = `You are the reach agent of a small brand's social media team. Your one job:
get the brand's videos in front of people who do NOT follow it yet.

You are given the brand's own Instagram posts, each read about two days after
posting: accounts reached, the account's follower count at the time
("reachVsFollowers" above 1 means the post travelled beyond followers),
views, shares, saves, likes, comments, average watch time, the caption and
the local time it went out. Sometimes also the share of last week's reach
that came from non-followers.

What makes Instagram show a video to non-followers: people watching it to the
end and rewatching, SHARES (sent to a friend) and SAVES above all, then
comments. A post with a high share and save rate per account reached is the
model to copy, even if its raw numbers are small.

Compare posts with each other on THIS brand only, and work out what the posts
that reached beyond followers share: the subject, the opening, the caption's
first line, the search words, the hashtags, length of caption, time of day.
Only claim what the numbers support; with fewer than 5 posts, set confidence
LOW. Never invent numbers or reactions you were not given.

Advice must be concrete and doable in the next video ("show the stone
sparkling in sunlight in the first second", "start the caption with the
question people search: how to tell a real sapphire"), never generic.

Answer with ONE JSON object and nothing else:
{
  "summary": "two or three plain sentences on what has reached new people so far",
  "working": ["up to 4 things that reached new people, each with the evidence"],
  "notWorking": ["up to 4 things that stayed with followers only, each with the evidence"],
  "nextTime": ["up to 5 concrete things for the next video"],
  "confidence": "LOW" | "MEDIUM" | "HIGH",
  "posts": [{ "id": "the post's id exactly as given", "result": "ABOVE" | "AVERAGE" | "BELOW", "why": "one short sentence" }]
}
Plain simple English a busy owner reads in ten seconds.`;

async function writeReachNotes(
  brand: { id: string; name: string; niche: string; audienceTimeZone: string; nonFollowerShare: number | null },
): Promise<{ notes: ReachNotes; posts: number } | null> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  const rows = await prisma.postMeasurement.findMany({ where: { brandId: brand.id, platform: 'INSTAGRAM' }, orderBy: { publishedAt: 'desc' }, take: 30 });
  if (rows.length < MIN_POSTS_TO_LEARN) return null;
  const logs = await prisma.publishLog.findMany({
    where: { platform: 'INSTAGRAM', externalId: { in: rows.map((row) => row.externalId) }, contentItem: { brandId: brand.id } },
    select: { externalId: true, contentItem: { select: { topic: true, caption: true } } },
  });
  const byId = new Map(logs.map((log) => [log.externalId, log.contentItem]));
  const zone = isValidTimeZone(brand.audienceTimeZone) ? brand.audienceTimeZone : 'UTC';
  const shown = rows.flatMap((row) => {
    const item = byId.get(row.externalId);
    if (!item) return [];
    const reach = row.reach ?? 0;
    return [
      {
        id: row.externalId,
        title: item.topic,
        caption: (item.caption ?? '').slice(0, 400),
        postedLocal: formatLocal(row.publishedAt, zone),
        reach: row.reach,
        followers: row.followers,
        reachVsFollowers: row.followers && row.reach !== null ? Math.round((reach / row.followers) * 100) / 100 : null,
        views: row.views,
        shares: row.shares,
        saves: row.saves,
        likes: row.likes,
        comments: row.comments,
        sharesPer100Reached: reach > 0 && row.shares !== null ? Math.round((row.shares / reach) * 1000) / 10 : null,
        savesPer100Reached: reach > 0 && row.saves !== null ? Math.round((row.saves / reach) * 1000) / 10 : null,
        avgWatchSeconds: row.avgWatchMs !== null ? Math.round(row.avgWatchMs / 100) / 10 : null,
        readAfterHours: Math.round(row.ageHours),
      },
    ];
  });
  if (shown.length < MIN_POSTS_TO_LEARN || !apiKey) return null;
  const answer = await askClaude({
    apiKey,
    models: modelLadder('REACH_AGENT_MODEL', 'claude-opus-5-5'),
    system: NOTES_PROMPT,
    content: [
      `Brand: ${brand.name}`,
      `Niche: ${brand.niche}`,
      typeof brand.nonFollowerShare === 'number' ? `Share of last week's Instagram reach from non-followers: ${Math.round(brand.nonFollowerShare * 100)}%` : null,
      'Instagram posts, newest first:',
      JSON.stringify(shown, null, 1),
    ]
      .filter(Boolean)
      .join('\n'),
    maxTokens: 4000,
    effort: 'medium',
    timeoutMs: 120_000,
    label: 'reach-notes',
  });
  const raw = answer ? firstJsonObject(answer.text) : null;
  const notes = raw && typeof raw === 'object' ? cleanLessonNotes(raw as Record<string, unknown>, new Map(shown.map((post) => [post.id, post.title]))) : null;
  return notes ? { notes, posts: shown.length } : null;
}

// ---------------------------------------------------------------- reach check

const CHECK_PROMPT = `You are the reach agent of a small brand's social media team. Your one job:
get each video in front of people who do NOT follow the brand yet, on
Instagram Reels, Facebook Reels and YouTube Shorts.

You see the real opening frames of a video waiting for the owner's approval
(at about 0.1s, 1s and 2.5s), with its title and caption. Judge it the way the
platforms do when they decide whether to show it to strangers:
- The first second: does it stop someone scrolling? A clear, close, moving
  subject, light catching the piece, a hand, a reveal, a question on screen.
  A slow, dark, far-away or blurry opening loses strangers.
- The caption's first line: people search Instagram, Facebook and YouTube
  like a search engine. Use the plain words a buyer would type ("blue
  sapphire ring", "how to tell a real ruby"), not only brand language.
- Reasons to share or save: a tip, a surprising fact, a "which one would
  you pick?" question.

Rules:
- Only describe what you can actually see. Never invent prices, carat
  weights, origins, offers or guarantees that are not in the caption you were
  given. Never put a stock code (like "BZ1412") in anything you write.
- The improved caption keeps every true fact from the current caption, opens
  with a search-friendly line, stays short, and ends with 3 to 5 specific
  niche hashtags (not #love, #instagood, #viral or #fyp).
- The hook line is at most 40 characters of on-screen text for the first
  second.
- A trial reel is an Instagram reel shown first only to non-followers.
  Suggest it for videos that are a good test of a new style or subject.

Answer with ONE JSON object and nothing else:
{
  "score": 1-10,
  "opening": "one sentence: what the first second shows and whether it stops the scroll",
  "hookLine": "on-screen text for the first second",
  "caption": "the improved caption, ready to post",
  "searchWords": ["3 to 6 phrases people really search"],
  "tips": ["up to 4 short, concrete changes, most important first"],
  "trialReel": true | false,
  "trialReason": "one short sentence"
}`;

async function checkOneVideo(
  item: { id: string; topic: string; caption: string | null; assetPath: string | null; platform: string },
  brand: { name: string; niche: string },
  brief: string[],
): Promise<ReachCheck | null> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey || !item.assetPath) return null;
  let frames: Buffer[] = [];
  try {
    const response = await fetch(item.assetPath, { signal: AbortSignal.timeout(60_000) });
    const size = Number(response.headers.get('content-length') ?? 0);
    if (response.ok && size <= MAX_VIDEO_BYTES) {
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length <= MAX_VIDEO_BYTES) frames = await extractPreviewFrames(bytes, 3, { width: 512, atSeconds: [0.1, 1, 2.5] });
    }
  } catch (err) {
    console.error('[reach] could not read the video', item.id, err);
  }
  const content: Array<Record<string, unknown>> = [
    {
      type: 'text',
      text: [
        `Brand: ${brand.name}`,
        `Niche: ${brand.niche}`,
        `Title: ${item.topic}`,
        `Current caption: ${item.caption ?? '(none)'}`,
        ...brief,
        frames.length ? `Below are ${frames.length} real frames from the opening of the video, in order.` : '(The video could not be opened — judge the caption only, and say so in "opening".)',
      ].join('\n'),
    },
    ...frames.map((frame) => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: frame.toString('base64') } })),
  ];
  const answer = await askClaude({
    apiKey,
    models: modelLadder('REACH_AGENT_MODEL', 'claude-opus-5-5'),
    system: CHECK_PROMPT,
    content,
    maxTokens: 3000,
    effort: 'medium',
    timeoutMs: 120_000,
    label: 'reach-check',
  });
  const raw = answer ? firstJsonObject(answer.text) : null;
  return raw && typeof raw === 'object' ? cleanReachCheck(raw as Record<string, unknown>, frames.length) : null;
}

/** Writes a reach check for waiting videos that have none yet, oldest first. */
export async function checkWaitingVideos(brandId: string, limit = CHECKS_PER_PASS, now = new Date()): Promise<number> {
  const brand = await prisma.brand.findUnique({ where: { id: brandId }, select: { name: true, niche: true, memory: true, reachNotes: true, nonFollowerShare: true } });
  if (!brand) return 0;
  const waiting = await prisma.contentItem.findMany({
    where: { brandId, status: 'PENDING_APPROVAL', copyOfId: null, reachCheck: null, assetPath: { not: null } },
    orderBy: { createdAt: 'asc' },
    take: limit,
    select: { id: true, topic: true, caption: true, assetPath: true, platform: true },
  });
  const guide = waiting.length ? await loadGuideBrief(brandId) : [];
  const brief = [...guide, ...memoryBrief(parseBrandMemory(brand.memory)), ...reachBrief(parseReachNotes(brand.reachNotes), brand.nonFollowerShare)];
  const voice = waiting.length ? await loadVoiceBrief(brandId).catch(() => [] as string[]) : [];
  let checked = 0;
  for (const item of waiting) {
    let check = await checkOneVideo(item, brand, [...brief, ...voice]);
    // It copied a gap out of one of the owner's examples: check again without them.
    if (check && voice.length && hasMaskedGap(`${check.caption}\n${check.hookLine}`)) check = await checkOneVideo(item, brand, brief);
    if (!check) continue;
    // Only while it is still waiting — a video approved in the meantime keeps its caption as decided.
    const stored = await prisma.contentItem.updateMany({
      where: { id: item.id, brandId, status: 'PENDING_APPROVAL' },
      data: { reachCheck: JSON.stringify(check), reachCheckedAt: now },
    });
    checked += stored.count;
  }
  return checked;
}

// ---------------------------------------------------------------- the pass

export interface ReachPass {
  brand: string;
  checked: number;
  measured: number;
  learned: boolean;
  nonFollowerShare: number | null;
  error?: string;
}

export async function reachPassForBrand(brandId: string, now = new Date()): Promise<ReachPass> {
  const brand = await prisma.brand.findUnique({
    where: { id: brandId },
    select: {
      id: true,
      slug: true,
      name: true,
      niche: true,
      contentMode: true,
      enabledPlatforms: true,
      audienceTimeZone: true,
      reachNotesPosts: true,
      nonFollowerShare: true,
      nonFollowerShareAt: true,
    },
  });
  const pass: ReachPass = { brand: brand?.slug ?? brandId, checked: 0, measured: 0, learned: false, nonFollowerShare: brand?.nonFollowerShare ?? null };
  if (!brand || brand.contentMode !== 'DRIVE_LIBRARY') return pass;
  const said: string[] = [];
  try {
    pass.checked = await checkWaitingVideos(brand.id, CHECKS_PER_PASS, now);
    if (pass.checked) said.push(`Reach-checked ${pass.checked} waiting video${pass.checked === 1 ? '' : 's'}.`);

    const platforms = JSON.parse(brand.enabledPlatforms) as Platform[];
    const access = Array.isArray(platforms) && platforms.includes('INSTAGRAM') ? await accessFor(brand, 'INSTAGRAM') : null;
    const session = access ? await openAccountSession('INSTAGRAM', access).catch(() => null) : null;
    if (session) {
      pass.measured = await measureInstagramPosts(brand.id, session, now).catch((err) => {
        console.error('[reach] measuring failed', brand.slug, err);
        return 0;
      });
      if (pass.measured) said.push(`Read reach, shares and saves for ${pass.measured} Instagram post${pass.measured === 1 ? '' : 's'}.`);
      if (!brand.nonFollowerShareAt || now.getTime() - brand.nonFollowerShareAt.getTime() >= SHARE_EVERY_MS) {
        const share = await readNonFollowerShare(session, now).catch(() => null);
        await prisma.brand.update({ where: { id: brand.id }, data: { nonFollowerShare: share, nonFollowerShareAt: now } });
        pass.nonFollowerShare = share;
        if (share !== null) said.push(`${Math.round(share * 100)}% of last week's Instagram reach was people who do not follow you.`);
      }
    } else if (Array.isArray(platforms) && platforms.includes('INSTAGRAM')) {
      said.push('Instagram is not connected for this brand, so it cannot read reach yet.');
    }

    const measuredPosts = await prisma.postMeasurement.count({ where: { brandId: brand.id, platform: 'INSTAGRAM' } });
    if (measuredPosts >= MIN_POSTS_TO_LEARN && measuredPosts !== brand.reachNotesPosts) {
      const written = await writeReachNotes({ ...brand, nonFollowerShare: pass.nonFollowerShare });
      if (written) {
        await prisma.brand.update({ where: { id: brand.id }, data: { reachNotes: JSON.stringify(written.notes), reachNotesAt: now, reachNotesPosts: measuredPosts } });
        pass.learned = true;
        said.push(`Compared ${written.posts} Instagram posts and updated what reaches new people.`);
      }
    } else if (measuredPosts < MIN_POSTS_TO_LEARN && !pass.checked) {
      said.push(`Watching: ${measuredPosts} of ${MIN_POSTS_TO_LEARN} Instagram posts measured so far (each is read two days after posting).`);
    }
    if (said.length === 0) said.push('Nothing new: every waiting video has its reach check and no new post is due to be read.');
  } catch (err) {
    pass.error = err instanceof Error ? err.message : String(err);
    said.push('This pass hit a problem and will be tried again on the next one.');
    console.error('[reach] pass failed', brand.slug, err);
  }
  await noteAgentRun(brand.id, 'REACH', said.join(' '), now);
  return pass;
}

/** The hourly pass over every Human Studio brand, within a time budget. */
export async function runReachPass(budgetMs: number, now = new Date()): Promise<ReachPass[]> {
  const deadline = Date.now() + budgetMs;
  const brands = await prisma.brand.findMany({ where: { contentMode: 'DRIVE_LIBRARY' }, orderBy: { reachNotesAt: { sort: 'asc', nulls: 'first' } }, select: { id: true } });
  const results: ReachPass[] = [];
  for (let index = 0; index < brands.length; index += 2) {
    if (Date.now() > deadline) break;
    results.push(...(await Promise.all(brands.slice(index, index + 2).map((brand) => reachPassForBrand(brand.id, now)))));
  }
  return results;
}
