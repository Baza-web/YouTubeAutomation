import type { Platform } from '@baza/shared';
import { prisma } from '../prisma/client.js';
import { memoryBrief, parseBrandMemory } from './brand-memory.js';
import { askClaude, firstJsonObject, modelLadder } from '../common/ai/claude.js';
import { SocialConnectionService } from '../integration/social-connection.service.js';
import { asRecord, listAt, openAccountSession, type AccountAccess, type Session } from '../schedule/account-stats.js';
import { noteAgentRun } from './agent-run.js';
import { commentLessons } from './comment-lessons.js';

/**
 * The engagement agent, for Human Studio brands: keeps the brand talking
 * with people, which is what platforms reward with more reach.
 *
 *  1. Replies. Every hour it reads the comments on the brand's own recent
 *     posts on YouTube, Instagram and Facebook and drafts a short, warm
 *     reply to each new one, in the commenter's language.
 *  2. Outreach. Once a day it finds recent YouTube videos by other channels
 *     in the brand's niche and drafts a genuine comment for each one.
 *
 * It only ever drafts. A draft is posted when the owner presses its button,
 * one at a time (postEngagementTask). YouTube outreach is capped at
 * OUTREACH_POSTS_PER_DAY a day. Comments on other people's Instagram and
 * Facebook posts are never posted by the app: automated comments there break
 * the platforms' rules and get accounts blocked, so the owner copies the
 * draft and posts it by hand (draftOutreachForLink makes one for any post
 * link the owner pastes).
 */

export type EngagementKind = 'REPLY' | 'OUTREACH';
export type EngagementStatus = 'DRAFT' | 'POSTING' | 'POSTED' | 'DONE_BY_HAND' | 'SKIPPED' | 'FAILED';

/** A comment on one of the brand's own posts, not yet answered. */
export interface FoundComment {
  platform: 'YOUTUBE' | 'INSTAGRAM' | 'FACEBOOK';
  /** The id to reply to. */
  targetId: string;
  author: string | null;
  text: string;
  postId: string;
  postTitle: string | null;
  url: string | null;
}

/** A related video by another channel. */
export interface FoundVideo {
  videoId: string;
  channelId: string;
  channelTitle: string | null;
  title: string;
  description: string;
}

export const REPLY_DRAFTS_PER_PASS = 12;
export const OUTREACH_DRAFTS_PER_DAY = 8;
/** YouTube outreach comments the app will post for one brand in 24 hours. */
export const OUTREACH_POSTS_PER_DAY = 10;
/** Replies the app will post for one brand in 24 hours — a guard against a runaway, far above normal use. */
const REPLY_POSTS_PER_DAY = 60;
const LOOK_BACK_DAYS = 21;
const POSTS_PER_PLATFORM = 8;
const OUTREACH_EVERY_MS = 20 * 3_600_000;
const MAX_REPLY_CHARS: Record<FoundComment['platform'], number> = { INSTAGRAM: 300, FACEBOOK: 500, YOUTUBE: 500 };

const socialConnectionService = new SocialConnectionService(process.env.COMPOSIO_API_KEY);

export async function accessFor(brand: { id: string; slug: string }, platform: Platform): Promise<AccountAccess | null> {
  const apiKey = process.env.COMPOSIO_API_KEY;
  if (!apiKey || !socialConnectionService.isConfigured) return null;
  const connected = await socialConnectionService.getConnectedAccount(brand.id, platform).catch(() => null);
  if (!connected) return null;
  return { apiKey, userId: connected.userId ?? brand.slug, connectedAccountId: connected.composioConnectedAccountId, pageId: connected.pageId };
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

// ---------------------------------------------------------------- reading comments

/** YouTube comment threads on one of our videos → the top-level comments nobody from the channel has answered. */
export function youtubeComments(data: unknown, videoId: string, postTitle: string | null): FoundComment[] {
  return listAt(data, 'items').flatMap((thread) => {
    const snippet = asRecord(thread.snippet);
    const owner = str(snippet?.channelId);
    const top = asRecord(snippet?.topLevelComment);
    const topSnippet = asRecord(top?.snippet);
    const id = str(top?.id);
    const text = str(topSnippet?.textOriginal) ?? str(topSnippet?.textDisplay);
    const authorChannel = str(asRecord(topSnippet?.authorChannelId)?.value);
    if (!id || !text) return [];
    if (owner && authorChannel === owner) return [];
    const replies = Array.isArray(asRecord(thread.replies)?.comments) ? (asRecord(thread.replies)!.comments as unknown[]) : [];
    const answered = replies.some((reply) => owner && str(asRecord(asRecord(asRecord(reply)?.snippet)?.authorChannelId)?.value) === owner);
    if (answered) return [];
    return [
      {
        platform: 'YOUTUBE' as const,
        targetId: id,
        author: str(topSnippet?.authorDisplayName),
        text,
        postId: videoId,
        postTitle,
        url: `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&lc=${encodeURIComponent(id)}`,
      },
    ];
  });
}

/** Instagram comments on one of our posts → the ones that are not ours and that we have not replied to. */
export function instagramComments(data: unknown, ownUsername: string | null, mediaId: string, postTitle: string | null, permalink: string | null): FoundComment[] {
  const own = ownUsername?.toLowerCase() ?? null;
  return listAt(data, 'data').flatMap((comment) => {
    const id = str(comment.id);
    const text = str(comment.text);
    const username = str(comment.username) ?? str(asRecord(comment.from)?.username);
    if (!id || !text || comment.parent_id) return [];
    if (own && username?.toLowerCase() === own) return [];
    const replies = listAt(comment.replies, 'data');
    if (own && replies.some((reply) => str(reply.username)?.toLowerCase() === own)) return [];
    return [{ platform: 'INSTAGRAM' as const, targetId: id, author: username, text, postId: mediaId, postTitle, url: permalink }];
  });
}

/** Facebook comments on one of our videos → the ones that are not from the Page and that the Page has not answered. */
export function facebookComments(data: unknown, pageId: string | null, postId: string, postTitle: string | null, url: string | null): FoundComment[] {
  return listAt(data, 'data').flatMap((comment) => {
    const id = str(comment.id);
    const text = str(comment.message);
    const from = asRecord(comment.from);
    if (!id || !text) return [];
    if (pageId && str(from?.id) === pageId) return [];
    const replies = listAt(comment.comments, 'data');
    if (pageId && replies.some((reply) => str(asRecord(reply.from)?.id) === pageId)) return [];
    return [{ platform: 'FACEBOOK' as const, targetId: id, author: str(from?.name), text, postId, postTitle, url }];
  });
}

/** YouTube search results → videos by other channels. */
export function youtubeSearchVideos(data: unknown, ownChannelId: string | null): FoundVideo[] {
  const seen = new Set<string>();
  return listAt(data, 'items').flatMap((item) => {
    const videoId = str(asRecord(item.id)?.videoId) ?? (typeof item.id === 'string' ? item.id : null);
    const snippet = asRecord(item.snippet);
    const channelId = str(snippet?.channelId);
    const title = str(snippet?.title);
    if (!videoId || !channelId || !title || seen.has(videoId)) return [];
    if (ownChannelId && channelId === ownChannelId) return [];
    seen.add(videoId);
    return [{ videoId, channelId, channelTitle: str(snippet?.channelTitle), title: decodeEntities(title), description: decodeEntities(str(snippet?.description) ?? '') }];
  });
}

function decodeEntities(text: string): string {
  return text
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

/** "High Sapphire , Ring , Pendant and Jewelry Only" → "sapphire ring pendant jewelry". */
export function searchWordsFrom(niche: string): string {
  const skip = new Set(['and', 'only', 'or', 'the', 'a', 'an', 'of', 'for', 'with', 'high', 'just', 'no', 'not', 'about', 'videos', 'clips']);
  const words = niche
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 1 && !skip.has(word));
  return [...new Set(words)].slice(0, 6).join(' ');
}

// ---------------------------------------------------------------- drafting

const REPLY_PROMPT = `You write replies to comments on a small business's own social media posts. The owner reads every reply before it is posted.

Rules:
- Sound like a real, warm person from the business. Short: one or two sentences. Use the commenter's language.
- Thank compliments in a specific way (mention what they liked when you can), answer questions only with facts given in the brand details. Never invent prices, stock, sizes, materials, delivery times, discounts or policies — when a question needs those, invite them to send a direct message.
- No links, no hashtags, at most one emoji, no copy-paste sounding lines, never the same reply twice.
- Mark spam, scams, abuse, or comments that only advertise something else as skip.

Answer with JSON only: {"replies":[{"id":"<id>","skip":false,"text":"<reply>"}]} — one entry per comment, same ids.`;

const OUTREACH_PROMPT = `You write comments that a small business will leave on other creators' videos in its niche, to be part of the community there. The owner reads every comment before it is posted.

Rules:
- React to what this particular video is about (its title and description) with something specific and genuine: what stands out, a thoughtful question, or a small useful insight from the business's craft. One or two sentences. Match the video's language.
- Never promote the business: no links, no "check out our page", no prices, no hashtags, no mentioning products for sale. The goal is a real conversation, not an advert.
- No flattery that could fit any video ("Great video!" alone is not enough). At most one emoji.
- Skip a video that is not really about the niche, is for children, or is about a sensitive topic.

Answer with JSON only: {"comments":[{"id":"<id>","skip":false,"text":"<comment>"}]} — one entry per video, same ids.`;

export interface Draft {
  id: string;
  skip: boolean;
  text: string;
}

/** Turns Claude's answer into safe drafts: no links, within the platform's length, ids we asked about only. */
export function parseDrafts(raw: unknown, listKey: 'replies' | 'comments', known: Map<string, number>): Draft[] {
  const record = asRecord(raw);
  const list = Array.isArray(record?.[listKey]) ? (record![listKey] as unknown[]) : [];
  const out: Draft[] = [];
  for (const entry of list) {
    const item = asRecord(entry);
    const id = str(item?.id);
    if (!id || !known.has(id) || out.some((draft) => draft.id === id)) continue;
    const limit = known.get(id)!;
    const text = cleanDraft(str(item?.text) ?? '', limit);
    const skip = item?.skip === true || !text;
    out.push({ id, skip, text: skip ? '' : text });
  }
  return out;
}

export function cleanDraft(text: string, limit: number): string {
  let cleaned = text
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/www\.\S+/gi, '')
    .replace(/#[\p{L}\p{N}_]+/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length > limit) {
    const cut = cleaned.slice(0, limit);
    const stop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
    cleaned = (stop > limit * 0.5 ? cut.slice(0, stop + 1) : cut.slice(0, cut.lastIndexOf(' ') > 0 ? cut.lastIndexOf(' ') : limit)).trim();
  }
  // All capitals reads as shouting, and Instagram refuses it.
  if (cleaned && cleaned === cleaned.toUpperCase() && /\p{L}/u.test(cleaned)) cleaned = cleaned.charAt(0) + cleaned.slice(1).toLowerCase();
  return cleaned;
}

interface BrandInfo {
  name: string;
  niche: string;
  moodboard?: { toneNotes: string | null } | null;
  /** The brand's shared memory (brand-memory.ts), stored JSON. */
  memory?: string | null;
}

function brandLines(brand: BrandInfo): string {
  const tone = brand.moodboard?.toneNotes?.trim();
  return [
    `Business: ${brand.name}`,
    `What it is about: ${brand.niche}`,
    tone ? `Tone of voice: ${tone.slice(0, 600)}` : null,
    ...memoryBrief(parseBrandMemory(brand.memory)),
  ]
    .filter(Boolean)
    .join('\n');
}

async function draftReplies(brand: BrandInfo, comments: FoundComment[], lessons: string[] = []): Promise<Draft[]> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey || comments.length === 0) return [];
  const known = new Map(comments.map((comment) => [comment.targetId, MAX_REPLY_CHARS[comment.platform]]));
  const answer = await askClaude({
    apiKey,
    models: modelLadder('ENGAGE_AGENT_MODEL', 'claude-opus-5-5'),
    system: REPLY_PROMPT,
    content: [
      brandLines(brand),
      ...lessons,
      'Comments:',
      JSON.stringify(
        comments.map((comment) => ({ id: comment.targetId, platform: comment.platform, on: comment.postTitle?.slice(0, 120) ?? null, from: comment.author, comment: comment.text.slice(0, 600) })),
        null,
        1,
      ),
    ].join('\n'),
    maxTokens: 3000,
    effort: 'low',
    timeoutMs: 90_000,
    label: 'engage-replies',
  });
  return answer ? parseDrafts(firstJsonObject(answer.text), 'replies', known) : [];
}

async function draftOutreach(brand: BrandInfo, videos: Array<{ id: string; title: string; description: string; by: string | null; platform: string }>, lessons: string[] = []): Promise<Draft[]> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey || videos.length === 0) return [];
  const known = new Map(videos.map((video) => [video.id, video.platform === 'INSTAGRAM' ? 300 : 400]));
  const answer = await askClaude({
    apiKey,
    models: modelLadder('ENGAGE_AGENT_MODEL', 'claude-opus-5-5'),
    system: OUTREACH_PROMPT,
    content: [
      brandLines(brand),
      ...lessons,
      'Videos:',
      JSON.stringify(
        videos.map((video) => ({ id: video.id, platform: video.platform, by: video.by, title: video.title.slice(0, 200), description: video.description.slice(0, 500) })),
        null,
        1,
      ),
    ].join('\n'),
    maxTokens: 3000,
    effort: 'low',
    timeoutMs: 90_000,
    label: 'engage-outreach',
  });
  return answer ? parseDrafts(firstJsonObject(answer.text), 'comments', known) : [];
}

// ---------------------------------------------------------------- the pass

interface OwnPost {
  platform: 'YOUTUBE' | 'INSTAGRAM' | 'FACEBOOK';
  externalId: string;
  url: string;
  title: string | null;
}

async function recentOwnPosts(brandId: string, now: Date): Promise<OwnPost[]> {
  const logs = await prisma.publishLog.findMany({
    where: {
      contentItem: { brandId },
      platform: { in: ['YOUTUBE', 'INSTAGRAM', 'FACEBOOK'] },
      publishedAt: { gte: new Date(now.getTime() - LOOK_BACK_DAYS * 86_400_000) },
      NOT: [{ externalId: { startsWith: 'unconfirmed-' } }, { placement: 'STORY' }],
    },
    orderBy: { publishedAt: 'desc' },
    select: { platform: true, externalId: true, url: true, contentItem: { select: { topic: true } } },
    take: 60,
  });
  const perPlatform = new Map<string, number>();
  const out: OwnPost[] = [];
  for (const log of logs) {
    const used = perPlatform.get(log.platform) ?? 0;
    if (used >= POSTS_PER_PLATFORM) continue;
    perPlatform.set(log.platform, used + 1);
    out.push({ platform: log.platform as OwnPost['platform'], externalId: log.externalId, url: log.url, title: log.contentItem.topic });
  }
  return out;
}

async function readComments(post: OwnPost, session: Session, extra: { igUsername: string | null; pageId: string | null }): Promise<FoundComment[]> {
  if (post.platform === 'YOUTUBE') {
    const answer = await session.execute('YOUTUBE_LIST_COMMENT_THREADS2', { part: 'snippet,replies', videoId: post.externalId, maxResults: 50, order: 'time', textFormat: 'plainText' });
    return youtubeComments(answer.data, post.externalId, post.title);
  }
  if (post.platform === 'INSTAGRAM') {
    const answer = await session.execute('INSTAGRAM_GET_IG_MEDIA_COMMENTS', { ig_media_id: post.externalId, limit: 50, fields: 'id,text,username,timestamp,parent_id,replies{username}' });
    return instagramComments(answer.data, extra.igUsername, post.externalId, post.title, post.url);
  }
  const answer = await session.execute('FACEBOOK_GET_COMMENTS', {
    object_id: post.externalId,
    ...(extra.pageId ? { page_id: extra.pageId } : {}),
    limit: 50,
    filter: 'toplevel',
    order: 'reverse_chronological',
    fields: 'id,message,created_time,from,comments{from}',
  });
  return facebookComments(answer.data, extra.pageId, post.externalId, post.title, post.url);
}

export async function youtubeOwnChannelId(session: Session): Promise<string | null> {
  const answer = await session.execute('YOUTUBE_LIST_CHANNEL_VIDEOS', { mine: true, maxResults: 1, part: 'snippet' }).catch(() => null);
  const first = answer ? listAt(answer.data, 'items')[0] : undefined;
  return str(asRecord(first?.snippet)?.channelId) ?? str(asRecord(first?.snippet)?.videoOwnerChannelId);
}

export interface EngagePass {
  brand: string;
  replies: number;
  outreach: number;
  error?: string;
}

export async function engagePassForBrand(brandId: string, now = new Date()): Promise<EngagePass> {
  const brand = await prisma.brand.findUnique({
    where: { id: brandId },
    select: { id: true, slug: true, name: true, niche: true, memory: true, moodboard: { select: { toneNotes: true } }, contentMode: true, enabledPlatforms: true, outreachSearchedAt: true },
  });
  const pass: EngagePass = { brand: brand?.slug ?? brandId, replies: 0, outreach: 0 };
  if (!brand || brand.contentMode !== 'DRIVE_LIBRARY') return pass;
  const said: string[] = [];
  try {
    const platforms = (JSON.parse(brand.enabledPlatforms) as Platform[]).filter((platform): platform is OwnPost['platform'] =>
      ['YOUTUBE', 'INSTAGRAM', 'FACEBOOK'].includes(platform),
    );
    const sessions = new Map<OwnPost['platform'], { session: Session; pageId: string | null }>();
    const missing: string[] = [];
    for (const platform of platforms) {
      const access = await accessFor(brand, platform);
      const session = access ? await openAccountSession(platform, access).catch(() => null) : null;
      if (session) sessions.set(platform, { session, pageId: access?.pageId ?? null });
      else missing.push(platform === 'YOUTUBE' ? 'YouTube' : platform === 'INSTAGRAM' ? 'Instagram' : 'Facebook');
    }

    // 1. Replies to comments on our own posts.
    let igUsername: string | null = null;
    const ig = sessions.get('INSTAGRAM');
    if (ig) {
      const info = await ig.session.execute('INSTAGRAM_GET_USER_INFO', { ig_user_id: 'me', fields: 'id,username' }).catch(() => null);
      igUsername = str(asRecord(info?.data)?.username);
    }
    const found: FoundComment[] = [];
    for (const post of await recentOwnPosts(brand.id, now)) {
      if (found.length >= REPLY_DRAFTS_PER_PASS * 2) break;
      const entry = sessions.get(post.platform);
      if (!entry) continue;
      const comments = await readComments(post, entry.session, { igUsername, pageId: entry.pageId }).catch((err) => {
        console.error('[engage] reading comments failed', brand.slug, post.platform, err);
        return [] as FoundComment[];
      });
      found.push(...comments);
    }
    const already = new Set(
      (
        await prisma.engagementTask.findMany({
          where: { brandId: brand.id, kind: 'REPLY', targetId: { in: found.map((comment) => comment.targetId) } },
          select: { platform: true, targetId: true },
        })
      ).map((task) => `${task.platform}:${task.targetId}`),
    );
    const fresh = found.filter((comment) => !already.has(`${comment.platform}:${comment.targetId}`)).slice(0, REPLY_DRAFTS_PER_PASS);
    if (fresh.length) {
      const drafts = new Map((await draftReplies(brand, fresh, await commentLessons(brand.id, now))).map((draft) => [draft.id, draft]));
      for (const comment of fresh) {
        const draft = drafts.get(comment.targetId);
        if (!draft) continue;
        const created = await prisma.engagementTask
          .create({
            data: {
              brandId: brand.id,
              kind: 'REPLY',
              platform: comment.platform,
              targetId: comment.targetId,
              targetUrl: comment.url,
              targetAuthor: comment.author,
              targetText: comment.text.slice(0, 2000),
              postId: comment.postId,
              postTitle: comment.postTitle,
              draft: draft.text,
              status: draft.skip ? 'SKIPPED' : 'DRAFT',
              error: draft.skip ? 'Looks like spam or not worth answering.' : null,
              createdAt: now,
            },
          })
          .catch(() => null);
        if (created && !draft.skip) pass.replies += 1;
      }
      if (pass.replies) said.push(`Drafted ${pass.replies} repl${pass.replies === 1 ? 'y' : 'ies'} to new comments on your posts — they wait for you below.`);
    }

    // 2. Once a day: related YouTube videos by other channels.
    const yt = sessions.get('YOUTUBE');
    const searchWords = searchWordsFrom(brand.niche);
    if (yt && searchWords && (!brand.outreachSearchedAt || now.getTime() - brand.outreachSearchedAt.getTime() >= OUTREACH_EVERY_MS)) {
      await prisma.brand.update({ where: { id: brand.id }, data: { outreachSearchedAt: now } });
      const ownChannelId = await youtubeOwnChannelId(yt.session);
      const answer = await yt.session.execute('YOUTUBE_SEARCH_YOU_TUBE', {
        q: searchWords,
        type: 'video',
        part: 'snippet',
        order: 'relevance',
        maxResults: 20,
        publishedAfter: new Date(now.getTime() - 14 * 86_400_000).toISOString(),
      });
      const videos = youtubeSearchVideos(answer.data, ownChannelId);
      const seen = new Set(
        (
          await prisma.engagementTask.findMany({ where: { brandId: brand.id, kind: 'OUTREACH', platform: 'YOUTUBE', targetId: { in: videos.map((video) => video.videoId) } }, select: { targetId: true } })
        ).map((task) => task.targetId),
      );
      const pick = videos.filter((video) => !seen.has(video.videoId)).slice(0, OUTREACH_DRAFTS_PER_DAY);
      const drafts = new Map(
        (await draftOutreach(brand, pick.map((video) => ({ id: video.videoId, title: video.title, description: video.description, by: video.channelTitle, platform: 'YOUTUBE' })), await commentLessons(brand.id, now))).map((draft) => [draft.id, draft]),
      );
      for (const video of pick) {
        const draft = drafts.get(video.videoId);
        if (!draft || draft.skip) continue;
        const created = await prisma.engagementTask
          .create({
            data: {
              brandId: brand.id,
              kind: 'OUTREACH',
              platform: 'YOUTUBE',
              targetId: video.videoId,
              targetUrl: `https://www.youtube.com/watch?v=${encodeURIComponent(video.videoId)}`,
              targetAuthor: video.channelTitle,
              targetText: video.title.slice(0, 500),
              channelId: video.channelId,
              draft: draft.text,
              createdAt: now,
            },
          })
          .catch(() => null);
        if (created) pass.outreach += 1;
      }
      said.push(
        pass.outreach
          ? `Found ${pass.outreach} new YouTube video${pass.outreach === 1 ? '' : 's'} about "${searchWords}" by other channels and drafted a comment for each.`
          : `Looked for new YouTube videos about "${searchWords}" by other channels; nothing new worth commenting on today.`,
      );
    }

    if (missing.length) said.push(`${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not connected for this brand, so it cannot read comments there.`);
    if (said.length === 0) said.push('No new comments on your posts since the last look.');
  } catch (err) {
    pass.error = err instanceof Error ? err.message : String(err);
    said.push('This pass hit a problem and will be tried again on the next one.');
    console.error('[engage] pass failed', brand.slug, err);
  }
  await noteAgentRun(brand.id, 'ENGAGE', said.join(' '), now);
  return pass;
}

/** The hourly pass over every Human Studio brand, within a time budget. */
export async function runEngagePass(budgetMs: number, now = new Date()): Promise<EngagePass[]> {
  const deadline = Date.now() + budgetMs;
  const brands = await prisma.brand.findMany({ where: { contentMode: 'DRIVE_LIBRARY' }, orderBy: { createdAt: 'asc' }, select: { id: true } });
  const results: EngagePass[] = [];
  for (let index = 0; index < brands.length; index += 2) {
    if (Date.now() > deadline) break;
    results.push(...(await Promise.all(brands.slice(index, index + 2).map((brand) => engagePassForBrand(brand.id, now)))));
  }
  return results;
}

// ---------------------------------------------------------------- the owner's buttons

export class EngagementRefusedError extends Error {}

/** Why a platform refused a comment, in plain words, with its own words kept when we don't know them. */
export function refusalReason(platform: string, answer: { resultType?: string; error?: unknown; data?: unknown }): string {
  const social = platform === 'YOUTUBE' ? 'YouTube' : platform === 'INSTAGRAM' ? 'Instagram' : 'Facebook';
  const raw = JSON.stringify([answer.error ?? null, answer.data ?? null]);
  if (/commentsDisabled|disabled comments|comments are (turned off|disabled)/i.test(raw)) return 'Comments are turned off on that video.';
  if (/insufficientPermissions|insufficient authentication scopes|ACCESS_TOKEN_SCOPE_INSUFFICIENT/i.test(raw)) return `${social} has not given the app permission to comment. Reconnect it under Setup.`;
  if (/quotaExceeded|rateLimitExceeded|too many requests/i.test(raw)) return `${social}'s daily limit was reached.`;
  if (/videoNotFound|commentNotFound|parentCommentNotFound|does not exist/i.test(raw)) return 'That post or comment is no longer there.';
  if (/processingFailure|ineligibleAccount/i.test(raw)) return `${social} does not let this account comment there.`;
  const words = raw.match(/\\*"message\\*":\s*\\*"([^"\\]{4,200})/)?.[1] ?? (typeof answer.error === 'string' ? answer.error : null);
  return words ? `${social} said: ${words.replace(/\s+/g, ' ').slice(0, 200)}` : `${social} did not accept it and gave no reason.`;
}

/**
 * Posts one draft, because the owner pressed its button. The text is what
 * the owner left in the box (they may have edited it). Only YouTube replies
 * and comments, and replies on the brand's own Instagram and Facebook posts,
 * are posted by the app.
 */
export async function postEngagementTask(
  brandId: string,
  taskId: string,
  text: string,
  now = new Date(),
  by: 'OWNER' | 'AGENT' = 'OWNER',
): Promise<{ status: EngagementStatus; message: string }> {
  const task = await prisma.engagementTask.findFirst({ where: { id: taskId, brandId } });
  if (!task) throw new EngagementRefusedError('That draft is not part of this brand.');
  if (task.kind === 'OUTREACH' && (task.platform !== 'YOUTUBE' || !task.channelId)) {
    throw new EngagementRefusedError('This comment is posted by hand: copy the text and open the post.');
  }
  const limit = task.kind === 'REPLY' ? MAX_REPLY_CHARS[task.platform as FoundComment['platform']] ?? 300 : 400;
  const message = cleanDraft(text || task.draft, limit);
  if (!message) throw new EngagementRefusedError('The comment is empty.');

  const since = new Date(now.getTime() - 86_400_000);
  const postedToday = await prisma.engagementTask.count({ where: { brandId, kind: task.kind, status: 'POSTED', decidedAt: { gte: since }, ...(task.kind === 'OUTREACH' ? { platform: 'YOUTUBE' } : {}) } });
  const cap = task.kind === 'OUTREACH' ? OUTREACH_POSTS_PER_DAY : REPLY_POSTS_PER_DAY;
  if (postedToday >= cap) {
    throw new EngagementRefusedError(
      task.kind === 'OUTREACH'
        ? `${OUTREACH_POSTS_PER_DAY} comments on other channels have gone out in the last 24 hours — the safe daily limit. This one can go tomorrow.`
        : 'A lot of replies have gone out in the last 24 hours; the rest can go tomorrow.',
    );
  }

  // Claim it, so a double press cannot post twice.
  const claimed = await prisma.engagementTask.updateMany({ where: { id: task.id, brandId, status: { in: ['DRAFT', 'FAILED'] } }, data: { status: 'POSTING', draft: message } });
  if (claimed.count === 0) throw new EngagementRefusedError('This one has already been posted or put aside.');

  const brand = await prisma.brand.findUniqueOrThrow({ where: { id: brandId }, select: { id: true, slug: true } });
  try {
    const access = await accessFor(brand, task.platform as Platform);
    const session = access ? await openAccountSession(task.platform as Platform, access) : null;
    if (!session) throw new Error(`${task.platform} is not connected for this brand.`);
    let answer: { resultType?: string; error?: unknown; data?: unknown };
    if (task.platform === 'YOUTUBE' && task.kind === 'REPLY') {
      answer = await session.execute('YOUTUBE_CREATE_COMMENT_REPLY', { parentId: task.targetId, textOriginal: message });
    } else if (task.platform === 'YOUTUBE') {
      if (!task.channelId) throw new Error('The channel of that video is unknown.');
      answer = await session.execute('YOUTUBE_POST_COMMENT', { videoId: task.targetId, channelId: task.channelId, textOriginal: message });
    } else if (task.platform === 'INSTAGRAM') {
      answer = await session.execute('INSTAGRAM_POST_IG_COMMENT_REPLIES', { ig_comment_id: task.targetId, message });
    } else {
      answer = await session.execute('FACEBOOK_CREATE_COMMENT', { object_id: task.targetId, message, ...(access?.pageId ? { page_id: access.pageId } : {}) });
    }
    if (answer.resultType && answer.resultType !== 'completed') throw new Error(refusalReason(task.platform, answer));
    const data = asRecord(answer.data);
    const postedId = str(data?.id) ?? str(asRecord(data?.data)?.id) ?? str(asRecord(data?.response_data)?.id);
    await prisma.engagementTask.update({ where: { id: task.id }, data: { status: 'POSTED', postedId, error: null, decidedAt: now, postedBy: by } });
    return { status: 'POSTED', message: task.kind === 'REPLY' ? 'Reply posted.' : 'Comment posted.' };
  } catch (err) {
    const reason = (err instanceof Error ? err.message : String(err)).slice(0, 300);
    await prisma.engagementTask.update({ where: { id: task.id }, data: { status: 'FAILED', error: reason, decidedAt: now } });
    return { status: 'FAILED', message: `Could not post it: ${reason}` };
  }
}

/** The owner put a draft aside (Skip), or says they posted it by hand. Nothing is sent anywhere. */
export async function settleEngagementTask(brandId: string, taskId: string, outcome: 'SKIPPED' | 'DONE_BY_HAND', now = new Date()): Promise<boolean> {
  const updated = await prisma.engagementTask.updateMany({
    where: { id: taskId, brandId, status: { in: ['DRAFT', 'FAILED'] } },
    data: { status: outcome, decidedAt: now },
  });
  return updated.count > 0;
}

/** Recognises the post a pasted Instagram / Facebook / YouTube link points at. */
export function parsePostLink(link: string): { platform: 'INSTAGRAM' | 'FACEBOOK' | 'YOUTUBE'; id: string; url: string } | null {
  let url: URL;
  try {
    url = new URL(link.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const host = url.hostname.replace(/^www\.|^m\./, '');
  const clean = `https://${url.hostname}${url.pathname}${host === 'youtube.com' && url.searchParams.get('v') ? `?v=${url.searchParams.get('v')}` : ''}`;
  if (host === 'instagram.com') {
    const match = url.pathname.match(/^\/(?:[\w.]+\/)?(?:p|reel|reels|tv)\/([\w-]+)/);
    return match ? { platform: 'INSTAGRAM', id: match[1]!, url: clean } : null;
  }
  if (host === 'facebook.com' || host === 'fb.watch') {
    const path = url.pathname.replace(/\/+$/, '');
    return path.length > 1 ? { platform: 'FACEBOOK', id: `${path}${url.searchParams.get('v') ? `?v=${url.searchParams.get('v')}` : ''}`.slice(0, 200), url: clean } : null;
  }
  if (host === 'youtube.com' || host === 'youtu.be') {
    const id = host === 'youtu.be' ? url.pathname.slice(1).split('/')[0] : url.searchParams.get('v') ?? url.pathname.match(/^\/shorts\/([\w-]+)/)?.[1];
    return id ? { platform: 'YOUTUBE', id, url: clean } : null;
  }
  return null;
}

/**
 * Drafts a comment for a post the owner found and pasted (any Instagram,
 * Facebook or YouTube link). The app cannot open other people's Instagram or
 * Facebook posts, so the owner says in a few words what the post shows.
 * The draft waits in the list; Instagram and Facebook ones are posted by hand.
 */
export async function draftOutreachForLink(brandId: string, link: string, about: string, now = new Date()): Promise<{ ok: boolean; message: string }> {
  const parsed = parsePostLink(link);
  if (!parsed) return { ok: false, message: 'That does not look like an Instagram, Facebook or YouTube post link.' };
  const what = about.trim().slice(0, 500);
  if (what.length < 3) return { ok: false, message: 'Say in a few words what the post shows, so the comment fits it.' };
  const brand = await prisma.brand.findUnique({ where: { id: brandId }, select: { name: true, niche: true, memory: true, moodboard: { select: { toneNotes: true } } } });
  if (!brand) return { ok: false, message: 'Brand not found.' };
  const drafts = await draftOutreach(brand, [{ id: parsed.id, title: what, description: '', by: null, platform: parsed.platform }], await commentLessons(brandId, now));
  const draft = drafts[0];
  if (!draft || draft.skip) return { ok: false, message: 'The agent did not think a comment fits that post. Try describing it differently.' };
  await prisma.engagementTask.upsert({
    where: { brandId_platform_kind_targetId: { brandId, platform: parsed.platform, kind: 'OUTREACH', targetId: parsed.id } },
    create: { brandId, kind: 'OUTREACH', platform: parsed.platform, targetId: parsed.id, targetUrl: parsed.url, targetText: what, draft: draft.text, createdAt: now },
    update: { targetText: what, draft: draft.text, status: 'DRAFT', error: null, createdAt: now, decidedAt: null },
  });
  return { ok: true, message: 'Comment drafted — it is at the top of the list.' };
}
