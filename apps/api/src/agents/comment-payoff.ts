import type { Platform } from '@baza/shared';
import type { EngagementTask } from '@prisma/client';
import { prisma } from '../prisma/client.js';
import { asRecord, count, listAt, openAccountSession, type Session } from '../schedule/account-stats.js';
import { accessFor } from './engagement-agent.js';
import { noteAgentRun } from './agent-run.js';
import { GONE_AFTER_MISSES } from './comment-lessons.js';

/**
 * Comment payoff: goes back to every comment and reply the app posted and
 * reads what came of it — likes, answers from other people, whether the
 * video's own creator answered, whether the comment is still up, and whether
 * that person later commented on one of the brand's own posts. It only ever
 * reads. Comments the owner pasted by hand have no id, so they are not here.
 *
 * Each comment is read first 12 hours after posting, then once a day for two
 * weeks. The results feed the writer and the reviewer (comment-lessons.ts).
 */

const FIRST_LOOK_MS = 12 * 3_600_000;
const LOOK_EVERY_MS = 20 * 3_600_000;
const WATCH_DAYS = 14;
/** YouTube answers for 50 threads in one call; Instagram and Facebook need one call each. */
const YOUTUBE_BATCH = 50;
const ONE_BY_ONE_MAX = 15;

export interface Payoff {
  likes: number;
  replies: number;
  creator: boolean;
  replyAuthor: string | null;
  replyText: string | null;
}

/** 'missing': the platform answered, and the comment is not there. */
export type Look = Payoff | 'missing';

type Task = Pick<EngagementTask, 'kind' | 'postedId' | 'targetId' | 'channelId' | 'decidedAt'>;

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function time(value: unknown): number {
  const at = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isNaN(at) ? 0 : at;
}

interface Answer {
  author: string | null;
  authorId: string | null;
  text: string | null;
  at: number;
}

function payoffOf(likes: number, answers: Answer[], total: number, creatorId: string | null): Payoff {
  const latest = [...answers].sort((a, b) => b.at - a.at)[0];
  // The creator's own answer is the one worth showing.
  const fromCreator = creatorId ? answers.find((answer) => answer.authorId === creatorId) : undefined;
  const shown = fromCreator ?? latest;
  return { likes, replies: Math.max(total, answers.length), creator: !!fromCreator, replyAuthor: shown?.author ?? null, replyText: shown?.text?.slice(0, 300) ?? null };
}

/** The thread our comment lives in: our own comment for outreach, the person's comment for a reply. */
export function youtubeThreadId(task: Task): string | null {
  return task.kind === 'OUTREACH' ? task.postedId : task.targetId;
}

export function readYoutubeThread(thread: Record<string, unknown> | undefined, task: Task): Look {
  if (!thread) return 'missing';
  const snippet = asRecord(thread.snippet);
  const top = asRecord(asRecord(snippet?.topLevelComment)?.snippet);
  const list = asRecord(thread.replies)?.comments;
  const replies = (Array.isArray(list) ? list : []).flatMap((entry) => {
    const reply = asRecord(entry);
    const body = asRecord(reply?.snippet);
    if (!reply || !body) return [];
    return [
      {
        id: str(reply.id),
        likes: count(body.likeCount),
        author: str(body.authorDisplayName),
        authorId: str(asRecord(body.authorChannelId)?.value),
        text: str(body.textOriginal) ?? str(body.textDisplay),
        at: time(body.publishedAt),
      },
    ];
  });
  const total = count(snippet?.totalReplyCount);
  if (task.kind === 'OUTREACH') {
    const us = str(asRecord(top?.authorChannelId)?.value);
    const others = replies.filter((reply) => !us || reply.authorId !== us);
    // YouTube sends at most five replies; the rest only show up in the total.
    return payoffOf(count(top?.likeCount), others, total - (replies.length - others.length), task.channelId);
  }
  const ours = replies.find((reply) => reply.id === task.postedId);
  if (!ours) {
    // Not among the replies sent: only certain when YouTube sent all of them.
    return replies.length >= total ? 'missing' : payoffOf(0, [], 0, null);
  }
  const after = replies.filter((reply) => reply.id !== ours.id && reply.authorId !== ours.authorId && reply.at > ours.at);
  return payoffOf(ours.likes, after, after.length, null);
}

/** Instagram and Facebook: the replies under the person's comment, ours among them. */
export function readReplies(replies: Array<Record<string, unknown>>, task: Task): Look {
  const shaped = replies.map((reply) => {
    const from = asRecord(reply.from);
    return {
      id: str(reply.id),
      likes: count(reply.like_count),
      author: str(reply.username) ?? str(from?.username) ?? str(from?.name),
      authorId: str(reply.username) ?? str(from?.id),
      text: str(reply.text) ?? str(reply.message),
      at: time(reply.timestamp ?? reply.created_time),
    };
  });
  const ours = shaped.find((reply) => reply.id === task.postedId);
  if (!ours) return 'missing';
  const after = shaped.filter((reply) => reply.id !== ours.id && reply.at > ours.at && (!ours.authorId || reply.authorId !== ours.authorId));
  return payoffOf(ours.likes, after, after.length, null);
}

function completed(answer: { resultType?: string; data?: unknown }, key: string): boolean {
  if (answer.resultType && answer.resultType !== 'completed') return false;
  // An empty list is an answer; no list at all is not.
  const data = asRecord(answer.data);
  return !!data && (Array.isArray(data[key]) || Object.values(data).some((inner) => Array.isArray(asRecord(inner)?.[key])));
}

/** Looks up a set of tasks on one platform. A task left out of the answer could not be read this time. */
export async function lookUp(platform: string, session: Pick<Session, 'execute'>, tasks: Array<Task & { id: string }>, pageId: string | null): Promise<Map<string, Look>> {
  const out = new Map<string, Look>();
  if (platform === 'YOUTUBE') {
    for (let index = 0; index < tasks.length; index += YOUTUBE_BATCH) {
      const batch = tasks.slice(index, index + YOUTUBE_BATCH);
      const ids = [...new Set(batch.map(youtubeThreadId).filter((id): id is string => !!id))];
      const answer = await session.execute('YOUTUBE_LIST_COMMENT_THREADS2', { part: 'snippet,replies', id: ids.join(','), textFormat: 'plainText' });
      if (!completed(answer, 'items')) continue;
      const threads = new Map(listAt(answer.data, 'items').map((thread) => [str(thread.id), thread]));
      for (const task of batch) out.set(task.id, readYoutubeThread(threads.get(youtubeThreadId(task)), task));
    }
    return out;
  }
  for (const task of tasks.slice(0, ONE_BY_ONE_MAX)) {
    const answer =
      platform === 'INSTAGRAM'
        ? await session.execute('INSTAGRAM_GET_IG_COMMENT_REPLIES', { ig_comment_id: task.targetId, limit: 100, fields: 'id,text,username,timestamp,like_count' })
        : await session.execute('FACEBOOK_GET_COMMENTS', { object_id: task.targetId, limit: 100, fields: 'id,message,created_time,from,like_count', ...(pageId ? { page_id: pageId } : {}) });
    if (completed(answer, 'data')) out.set(task.id, readReplies(listAt(answer.data, 'data'), task));
  }
  return out;
}

export async function storeLook(taskId: string, look: Look, now = new Date()): Promise<void> {
  if (look === 'missing') {
    await prisma.engagementTask.update({ where: { id: taskId }, data: { payoffMisses: { increment: 1 }, payoffCheckedAt: now } });
    return;
  }
  await prisma.engagementTask.update({
    where: { id: taskId },
    data: {
      payoffLikes: look.likes,
      payoffReplies: look.replies,
      payoffCreator: look.creator,
      ...(look.replyText ? { payoffReplyAuthor: look.replyAuthor, payoffReplyText: look.replyText } : {}),
      payoffMisses: 0,
      payoffCheckedAt: now,
    },
  });
}

/**
 * Marks the people who came back: we answered them (or they answered our
 * comment elsewhere), and afterwards they commented on another of the
 * brand's own posts.
 */
export async function markReturned(brandId: string, now = new Date()): Promise<number> {
  const posted = await prisma.engagementTask.findMany({
    where: { brandId, status: 'POSTED', payoffReturned: false, decidedAt: { gte: new Date(now.getTime() - 30 * 86_400_000) } },
    select: { id: true, kind: true, platform: true, targetId: true, postId: true, targetAuthor: true, payoffReplyAuthor: true, decidedAt: true },
  });
  let marked = 0;
  for (const task of posted) {
    const who = task.kind === 'REPLY' ? task.targetAuthor : task.payoffReplyAuthor;
    if (!who || !task.decidedAt) continue;
    const back = await prisma.engagementTask.findFirst({
      where: {
        brandId,
        kind: 'REPLY',
        platform: task.platform,
        targetAuthor: who,
        targetId: { not: task.targetId },
        createdAt: { gt: task.decidedAt },
        // A second comment under the same post is the same visit.
        ...(task.kind === 'REPLY' && task.postId ? { postId: { not: task.postId } } : {}),
      },
      select: { id: true },
    });
    if (!back) continue;
    await prisma.engagementTask.update({ where: { id: task.id }, data: { payoffReturned: true } });
    marked += 1;
  }
  return marked;
}

export interface PayoffPass {
  brand: string;
  looked: number;
  answered: number;
  gone: number;
  unread: number;
}

export async function payoffPassForBrand(brandId: string, now = new Date()): Promise<PayoffPass> {
  const brand = await prisma.brand.findUniqueOrThrow({ where: { id: brandId }, select: { id: true, slug: true } });
  const due = await prisma.engagementTask.findMany({
    where: {
      brandId,
      status: 'POSTED',
      postedId: { not: null },
      decidedAt: { gte: new Date(now.getTime() - WATCH_DAYS * 86_400_000), lte: new Date(now.getTime() - FIRST_LOOK_MS) },
      OR: [{ payoffCheckedAt: null }, { payoffCheckedAt: { lte: new Date(now.getTime() - LOOK_EVERY_MS) } }],
    },
    orderBy: [{ payoffCheckedAt: { sort: 'asc', nulls: 'first' } }, { decidedAt: 'desc' }],
    take: 100,
  });
  const pass: PayoffPass = { brand: brand.slug, looked: 0, answered: 0, gone: 0, unread: 0 };
  for (const platform of new Set(due.map((task) => task.platform))) {
    const tasks = due.filter((task) => task.platform === platform);
    const access = await accessFor(brand, platform as Platform);
    const session = access ? await openAccountSession(platform as Platform, access).catch(() => null) : null;
    const looks = session
      ? await lookUp(platform, session, tasks, access?.pageId ?? null).catch((err) => {
          console.error('[comment-payoff] look failed', brand.slug, platform, err);
          return new Map<string, Look>();
        })
      : new Map<string, Look>();
    for (const task of tasks) {
      const look = looks.get(task.id);
      if (!look) {
        pass.unread += 1;
        continue;
      }
      await storeLook(task.id, look, now);
      pass.looked += 1;
      if (look === 'missing') pass.gone += task.payoffMisses + 1 >= GONE_AFTER_MISSES ? 1 : 0;
      else if (look.replies > 0) pass.answered += 1;
    }
  }
  const returned = await markReturned(brandId, now);
  if (pass.looked) {
    const parts = [`Looked back at ${pass.looked} posted comment${pass.looked === 1 ? '' : 's'}: ${pass.answered} got an answer`];
    if (pass.gone) parts.push(`${pass.gone} no longer there`);
    if (returned) parts.push(`${returned} ${returned === 1 ? 'person' : 'people'} came back to your posts`);
    await noteAgentRun(brandId, 'ENGAGE', `${parts.join(', ')}.`, now);
  }
  return pass;
}

/** The hourly cron: every brand with comments due for a look. */
export async function runPayoffPass(budgetMs: number, now = new Date()): Promise<PayoffPass[]> {
  const deadline = Date.now() + budgetMs;
  const brands = await prisma.engagementTask.findMany({
    where: { status: 'POSTED', postedId: { not: null }, decidedAt: { gte: new Date(now.getTime() - WATCH_DAYS * 86_400_000) } },
    distinct: ['brandId'],
    select: { brandId: true },
  });
  const results: PayoffPass[] = [];
  for (let index = 0; index < brands.length; index += 3) {
    if (Date.now() > deadline) break;
    const batch = await Promise.all(
      brands.slice(index, index + 3).map(({ brandId }) =>
        payoffPassForBrand(brandId, now).catch((err) => {
          console.error('[comment-payoff] pass failed', brandId, err);
          return null;
        }),
      ),
    );
    results.push(...batch.filter((pass): pass is PayoffPass => !!pass));
  }
  return results;
}
