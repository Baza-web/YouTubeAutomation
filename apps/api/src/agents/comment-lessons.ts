import { loadGuideBrief } from './marketing-guide.js';
import type { EngagementTask } from '@prisma/client';
import { prisma } from '../prisma/client.js';

/**
 * What the brand's posted comments brought back, as numbers for the page and
 * as lessons for the agents that write and review the next ones. Reads only
 * what comment-payoff.ts stored; asks no platform.
 */

/** Two looks in a row that did not find a comment: it was removed, or is being held back. */
export const GONE_AFTER_MISSES = 2;
const DAYS = 30;
/** A comment needs this long to collect answers before it counts as "nobody answered". */
const SETTLED_MS = 48 * 3_600_000;
/** Fewer comments than this in a group says nothing about the group. */
const MIN_GROUP = 6;
/** Outreach pauses when at least this many settled comments exist and half or more are gone. */
const PAUSE_MIN = 6;
const PAUSE_SHARE = 0.5;

export type PayoffRow = Pick<
  EngagementTask,
  | 'kind' | 'platform' | 'draft' | 'decidedAt'
  | 'payoffLikes' | 'payoffReplies' | 'payoffCreator' | 'payoffReturned' | 'payoffMisses' | 'payoffCheckedAt'
>;

export function isGone(row: Pick<PayoffRow, 'payoffMisses'>): boolean {
  return row.payoffMisses >= GONE_AFTER_MISSES;
}

export function payoffScore(row: PayoffRow): number {
  if (isGone(row)) return -1;
  return (
    (row.payoffReturned ? 4 : 0) +
    (row.payoffCreator ? 3 : 0) +
    Math.min(row.payoffReplies ?? 0, 3) * 2 +
    Math.min(row.payoffLikes ?? 0, 3)
  );
}

export interface PayoffSummary {
  checked: number;
  answered: number;
  byCreator: number;
  likes: number;
  returned: number;
  gone: number;
  /** Share answered, for comments that ask a question and ones that do not. Null until there are enough of both. */
  questions: { asked: number; askedAnswered: number; stated: number; statedAnswered: number } | null;
  /** Too many comments on other channels are being removed: automatic ones wait. */
  outreachPaused: boolean;
}

export function asksQuestion(text: string): boolean {
  return /[?？؟]/.test(text);
}

export function summarisePayoff(rows: PayoffRow[], now = new Date()): PayoffSummary {
  const checked = rows.filter((row) => row.payoffCheckedAt);
  const live = checked.filter((row) => !isGone(row));
  const answered = (row: PayoffRow) => (row.payoffReplies ?? 0) > 0;
  const settled = checked.filter((row) => row.kind === 'OUTREACH' && row.decidedAt && now.getTime() - row.decidedAt.getTime() >= SETTLED_MS);
  const asked = settled.filter((row) => !isGone(row) && asksQuestion(row.draft));
  const stated = settled.filter((row) => !isGone(row) && !asksQuestion(row.draft));
  const goneSettled = settled.filter(isGone).length;
  return {
    checked: checked.length,
    answered: live.filter(answered).length,
    byCreator: live.filter((row) => row.payoffCreator).length,
    likes: live.reduce((sum, row) => sum + (row.payoffLikes ?? 0), 0),
    returned: checked.filter((row) => row.payoffReturned).length,
    gone: checked.filter(isGone).length,
    questions:
      asked.length >= MIN_GROUP && stated.length >= MIN_GROUP
        ? { asked: asked.length, askedAnswered: asked.filter(answered).length, stated: stated.length, statedAnswered: stated.filter(answered).length }
        : null,
    outreachPaused: settled.length >= PAUSE_MIN && goneSettled / settled.length >= PAUSE_SHARE,
  };
}

/** The lines the writing and reviewing agents get. Empty until there is something real to learn from. */
export function lessonLines(rows: PayoffRow[], now = new Date()): string[] {
  const settled = rows.filter((row) => row.payoffCheckedAt && row.decidedAt && now.getTime() - row.decidedAt.getTime() >= SETTLED_MS);
  if (settled.length < MIN_GROUP) return [];
  const quote = (row: PayoffRow) => `- "${row.draft.replace(/\s+/g, ' ').slice(0, 220)}"`;
  const best = settled.filter((row) => payoffScore(row) > 0).sort((a, b) => payoffScore(b) - payoffScore(a)).slice(0, 5);
  const ignored = settled.filter((row) => payoffScore(row) === 0).slice(0, 4);
  const gone = settled.filter(isGone).slice(0, 4);
  if (best.length === 0 && gone.length === 0) return [];
  const { questions } = summarisePayoff(rows, now);
  return [
    `RESULTS OF THIS BUSINESS'S EARLIER COMMENTS (${settled.length} measured). Learn the approach from them; never reuse their wording:`,
    best.length ? `People answered or liked these:\n${best.map(quote).join('\n')}` : null,
    best.length && ignored.length ? `Nobody reacted to these:\n${ignored.map(quote).join('\n')}` : null,
    gone.length ? `These were removed or hidden; stay well away from anything like them:\n${gone.map(quote).join('\n')}` : null,
    questions
      ? `Comments that ask a question were answered ${questions.askedAnswered} of ${questions.asked} times; ones that do not, ${questions.statedAnswered} of ${questions.stated} times.`
      : null,
  ].filter((line): line is string => !!line);
}

export async function payoffRows(brandId: string, now = new Date()) {
  return prisma.engagementTask.findMany({
    where: { brandId, status: 'POSTED', payoffCheckedAt: { not: null }, decidedAt: { gte: new Date(now.getTime() - DAYS * 86_400_000) } },
    orderBy: { decidedAt: 'desc' },
    take: 300,
  });
}

export async function commentLessons(brandId: string, now = new Date()): Promise<string[]> {
  const [guide, rows] = await Promise.all([loadGuideBrief(brandId), payoffRows(brandId, now).catch(() => [])]);
  return [...guide, ...lessonLines(rows, now)];
}

/** For the brand page: the totals, and the comments that brought the most back. */
export async function commentPayoff(brandId: string, now = new Date()) {
  const rows = await payoffRows(brandId, now);
  const best = rows.filter((row) => payoffScore(row) > 0).sort((a, b) => payoffScore(b) - payoffScore(a)).slice(0, 5);
  return { summary: summarisePayoff(rows, now), best };
}
