import type { Platform } from '@baza/shared';
import { prisma } from '../prisma/client.js';
import { memoryBrief, parseBrandMemory } from './brand-memory.js';
import { askClaude, firstJsonObject, modelLadder } from '../common/ai/claude.js';
import { localParts } from '../schedule/time-zone.js';
import { cleanDraft, postEngagementTask, EngagementRefusedError } from './engagement-agent.js';
import { noteAgentRun } from './agent-run.js';
import { commentLessons, payoffRows, summarisePayoff } from './comment-lessons.js';

/**
 * The comment review agent, for Human Studio brands whose owner switched it
 * on (Brand.autoEngage). It does what the owner would otherwise do by hand in
 * "Talk with people":
 *
 *  1. Review. A second, stricter pass over every new draft from the
 *     engagement agent: post it (possibly with a small fix), or put it aside
 *     with a reason. Generic, salesy, off-niche or repetitive drafts are put
 *     aside, and so is anything on a video made for children.
 *  2. Post. Approved replies to comments on the brand's own posts go out
 *     within the hour, during waking hours. Approved comments on other
 *     channels' YouTube videos go out one at a time, only in the brand's best
 *     hours (the timing agent's YouTube profile), at most
 *     AUTO_OUTREACH_PER_DAY a day and AUTO_OUTREACH_GAP_MS apart, so the
 *     channel never looks like a bot.
 *
 * It never comments on other people's Instagram or Facebook posts: those
 * stay copy-and-post-by-hand (platform rules). Every post goes through
 * postEngagementTask, so the daily safety caps still apply.
 */

export const AUTO_OUTREACH_PER_DAY = 5;
const AUTO_OUTREACH_GAP_MS = 50 * 60_000;
const AUTO_REPLIES_PER_PASS = 4;
const REVIEW_BATCH = 12;
/** Comments on other channels' videos older than this are not worth posting any more. */
const OUTREACH_FRESH_MS = 7 * 86_400_000;
/** Without a timing profile: these local hours count as good hours. */
const FALLBACK_HOURS = [10, 11, 12, 13, 17, 18, 19, 20];
/** Replies wait for waking hours on the audience's clock. */
const REPLY_HOURS = { from: 8, to: 22 };

const REVIEW_PROMPT = `You review comments a small business is about to post on YouTube, Instagram and Facebook, before they go out. Nobody else checks them after you, so be strict.

Each item is either a REPLY (to someone who commented on the business's own post) or an OUTREACH comment (on another creator's video in the same niche).

Decide POST or SKIP for each.
POST only if all of these hold:
- It reads like a real person who watched it: specific to that comment or video, not generic praise.
- It is kind, calm and relevant to the business's niche. No arguments, politics, religion, health claims or anything rude.
- It does not sell: no links, prices, "check out our page", "DM us", discount codes or brand plugs. A reply on the business's own post may thank and answer, but must not invent prices, stock, delivery or facts it cannot know.
- It is not near-identical to another comment in this batch or to the recently posted ones listed.
- For OUTREACH: the video is clearly by another creator about the niche, and is not content made for children.
SKIP spam, bots, giveaways, off-topic or sensitive items, anything about children, and anything you are unsure about.
You may fix small problems (a clumsy phrase, too long, an emoji too many) and still POST: give the fixed text. Keep the same language as the original. Keep it short.

Reply with JSON only: {"reviews":[{"id":"...","decision":"POST"|"SKIP","text":"final text when POST","reason":"a few plain words"}]}`;

export interface Review {
  id: string;
  decision: 'POST' | 'SKIP';
  text: string;
  reason: string;
}

/** Reads the reviewer's answer; anything malformed or unknown is left out (and so stays unreviewed). */
export function parseReviews(raw: unknown, known: Map<string, number>): Review[] {
  const list = raw && typeof raw === 'object' ? (raw as { reviews?: unknown }).reviews : null;
  if (!Array.isArray(list)) return [];
  const out: Review[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Record<string, unknown>;
    const id = typeof item.id === 'string' ? item.id : null;
    if (!id || !known.has(id) || out.some((review) => review.id === id)) continue;
    const reason = typeof item.reason === 'string' ? item.reason.trim().slice(0, 200) : '';
    if (item.decision === 'POST') {
      const text = cleanDraft(typeof item.text === 'string' ? item.text : '', known.get(id) ?? 400);
      if (text.length >= 12) out.push({ id, decision: 'POST', text, reason });
      else out.push({ id, decision: 'SKIP', text: '', reason: 'The checked text came back empty.' });
    } else if (item.decision === 'SKIP') {
      out.push({ id, decision: 'SKIP', text: '', reason: reason || 'Not good enough to post.' });
    }
  }
  return out;
}

/** Whether `hour` on `weekday` is one of the brand's best hours by its timing grid (top 4 of that day, and at least 70% of the day's best). */
export function isGoodHour(grid: number[][] | null, weekday: number, hour: number): boolean {
  const day = grid?.[weekday];
  if (!day || day.length !== 24 || !day.some((score) => score > 0)) return FALLBACK_HOURS.includes(hour);
  const best = Math.max(...day);
  const top = [...day].sort((a, b) => b - a)[3] ?? 0;
  return day[hour] >= Math.max(top, best * 0.7);
}

function parseGrid(text: string | null | undefined): number[][] | null {
  if (!text) return null;
  try {
    const grid = JSON.parse(text);
    return Array.isArray(grid) && grid.length === 7 ? (grid as number[][]) : null;
  } catch {
    return null;
  }
}

async function review(
  brand: { name: string; niche: string; memory?: string | null },
  items: Array<{ id: string; kind: string; platform: string; targetText: string; targetAuthor: string | null; postTitle: string | null; draft: string }>,
  recentlyPosted: string[],
  lessons: string[],
): Promise<Review[]> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey || items.length === 0) return [];
  const known = new Map(items.map((item) => [item.id, item.platform === 'INSTAGRAM' ? 300 : item.kind === 'REPLY' ? 500 : 400]));
  const answer = await askClaude({
    apiKey,
    models: modelLadder('ENGAGE_REVIEW_MODEL', 'claude-opus-5-5'),
    system: REVIEW_PROMPT,
    content: [
      `Business: ${brand.name}`,
      `Niche: ${brand.niche}`,
      ...memoryBrief(parseBrandMemory(brand.memory)),
      ...lessons,
      recentlyPosted.length ? `Recently posted by this business (do not repeat):\n${recentlyPosted.map((text) => `- ${text.slice(0, 200)}`).join('\n')}` : null,
      'Items:',
      JSON.stringify(
        items.map((item) => ({
          id: item.id,
          kind: item.kind,
          platform: item.platform,
          on: item.kind === 'REPLY' ? item.postTitle?.slice(0, 120) ?? null : null,
          [item.kind === 'REPLY' ? 'their_comment' : 'video_title']: item.targetText.slice(0, 500),
          by: item.targetAuthor,
          draft: item.draft,
        })),
        null,
        1,
      ),
    ]
      .filter(Boolean)
      .join('\n'),
    maxTokens: 4000,
    effort: 'medium',
    timeoutMs: 120_000,
    label: 'engage-review',
  });
  return answer ? parseReviews(firstJsonObject(answer.text), known) : [];
}

export interface ReviewPass {
  brand: string;
  reviewed: number;
  skipped: number;
  posted: number;
  note: string;
}

/** One hourly round for one brand: review new drafts, then post what is due. Does nothing unless the owner switched it on. */
export async function reviewAndPostForBrand(brandId: string, now = new Date()): Promise<ReviewPass> {
  const brand = await prisma.brand.findUniqueOrThrow({
    where: { id: brandId },
    select: { id: true, slug: true, name: true, niche: true, memory: true, autoEngage: true, audienceTimeZone: true, contentMode: true },
  });
  const pass: ReviewPass = { brand: brand.slug, reviewed: 0, skipped: 0, posted: 0, note: '' };
  if (!brand.autoEngage || brand.contentMode !== 'DRIVE_LIBRARY') return { ...pass, note: 'off' };

  // Old comments on other channels' videos are put aside without asking anyone.
  const stale = await prisma.engagementTask.updateMany({
    where: { brandId, kind: 'OUTREACH', status: 'DRAFT', createdAt: { lt: new Date(now.getTime() - OUTREACH_FRESH_MS) } },
    data: { status: 'SKIPPED', decidedAt: now, reviewedAt: now, reviewVerdict: 'SKIP', reviewNote: 'The video is more than a week old now.' },
  });
  pass.skipped += stale.count;

  // 1. Review what is new. Only drafts the app itself can post: replies, and YouTube outreach.
  const fresh = await prisma.engagementTask.findMany({
    where: {
      brandId,
      status: 'DRAFT',
      reviewedAt: null,
      OR: [{ kind: 'REPLY' }, { kind: 'OUTREACH', platform: 'YOUTUBE', channelId: { not: null } }],
    },
    orderBy: { createdAt: 'asc' },
    take: REVIEW_BATCH,
  });
  if (fresh.length > 0) {
    const recent = await prisma.engagementTask.findMany({
      where: { brandId, status: 'POSTED' },
      orderBy: { decidedAt: 'desc' },
      take: 10,
      select: { draft: true },
    });
    const reviews = await review(brand, fresh, recent.map((row) => row.draft), await commentLessons(brandId, now)).catch((err) => {
      console.error('[comment-review] review failed', brand.slug, err);
      return [] as Review[];
    });
    for (const verdict of reviews) {
      if (verdict.decision === 'POST') {
        await prisma.engagementTask.updateMany({
          where: { id: verdict.id, brandId, status: 'DRAFT' },
          data: { draft: verdict.text, reviewedAt: now, reviewVerdict: 'POST', reviewNote: verdict.reason || null },
        });
      } else {
        const done = await prisma.engagementTask.updateMany({
          where: { id: verdict.id, brandId, status: 'DRAFT' },
          data: { status: 'SKIPPED', decidedAt: now, reviewedAt: now, reviewVerdict: 'SKIP', reviewNote: verdict.reason },
        });
        pass.skipped += done.count;
      }
      pass.reviewed += 1;
    }
  }

  // 2. Post what is due.
  const timeZone = brand.audienceTimeZone || 'UTC';
  const { weekday, hour } = localParts(now, timeZone);

  if (hour >= REPLY_HOURS.from && hour < REPLY_HOURS.to) {
    const replies = await prisma.engagementTask.findMany({
      where: { brandId, kind: 'REPLY', status: 'DRAFT', reviewVerdict: 'POST' },
      orderBy: { createdAt: 'asc' },
      take: AUTO_REPLIES_PER_PASS,
    });
    for (const task of replies) {
      if (await postOne(brandId, task.id, task.draft, now)) pass.posted += 1;
    }
  }

  const profile = await prisma.bestTimeProfile.findFirst({ where: { brandId, platform: 'YOUTUBE' as Platform } });
  const grid = profile && profile.timeZone === timeZone ? parseGrid(profile.grid) : null;
  let paused = false;
  if (isGoodHour(grid, weekday, hour)) {
    const since = new Date(now.getTime() - 86_400_000);
    const byAgentToday = await prisma.engagementTask.count({
      where: { brandId, kind: 'OUTREACH', status: 'POSTED', postedBy: 'AGENT', decidedAt: { gte: since } },
    });
    const last = await prisma.engagementTask.findFirst({
      where: { brandId, kind: 'OUTREACH', status: 'POSTED' },
      orderBy: { decidedAt: 'desc' },
      select: { decidedAt: true },
    });
    const spaced = !last?.decidedAt || now.getTime() - last.decidedAt.getTime() >= AUTO_OUTREACH_GAP_MS;
    // Half of them being removed means channels or YouTube see them as spam: stop, and say so.
    paused = summarisePayoff(await payoffRows(brandId, now), now).outreachPaused;
    if (byAgentToday < AUTO_OUTREACH_PER_DAY && spaced && !paused) {
      const next = await nextOutreach(brandId, now);
      if (next && (await postOne(brandId, next.id, next.draft, now))) pass.posted += 1;
    }
  }

  const parts: string[] = [];
  if (pass.reviewed) parts.push(`Reviewed ${pass.reviewed} draft${pass.reviewed === 1 ? '' : 's'} (${pass.skipped} put aside).`);
  if (pass.posted) parts.push(`Posted ${pass.posted} in a good hour.`);
  if (paused) parts.push('Comments on other channels are paused: half or more of the recent ones were removed.');
  pass.note = parts.join(' ');
  if (pass.note) await noteAgentRun(brandId, 'ENGAGE', `Review agent: ${pass.note}`, now).catch(() => undefined);
  return pass;
}

/**
 * The newest approved outreach draft whose video no other brand of the same
 * business has already commented on. Two of the owner's brands under one
 * video reads as spam, so such drafts are put aside instead.
 */
async function nextOutreach(brandId: string, now: Date) {
  const brand = await prisma.brand.findUnique({ where: { id: brandId }, select: { accountId: true } });
  const candidates = await prisma.engagementTask.findMany({
    where: { brandId, kind: 'OUTREACH', platform: 'YOUTUBE', status: 'DRAFT', reviewVerdict: 'POST' },
    orderBy: { createdAt: 'desc' },
    take: 10,
  });
  for (const task of candidates) {
    const taken = brand?.accountId
      ? await prisma.engagementTask.findFirst({
          where: {
            brandId: { not: brandId },
            brand: { accountId: brand.accountId },
            platform: 'YOUTUBE',
            targetId: task.targetId,
            status: { in: ['POSTED', 'DONE_BY_HAND'] },
          },
          select: { id: true },
        })
      : null;
    if (!taken) return task;
    await prisma.engagementTask.update({
      where: { id: task.id },
      data: { status: 'SKIPPED', decidedAt: now, reviewVerdict: 'SKIP', reviewNote: 'Another of your brands already commented on this video.' },
    });
  }
  return null;
}

async function postOne(brandId: string, taskId: string, text: string, now: Date): Promise<boolean> {
  try {
    const result = await postEngagementTask(brandId, taskId, text, now, 'AGENT');
    return result.status === 'POSTED';
  } catch (err) {
    // A daily cap reached is not an error: the draft simply waits.
    if (!(err instanceof EngagementRefusedError)) console.error('[comment-review] post failed', brandId, err);
    return false;
  }
}

/** The hourly cron: every Human Studio brand with the switch on. */
export async function runReviewPass(budgetMs: number, now = new Date()): Promise<ReviewPass[]> {
  const started = Date.now();
  const brands = await prisma.brand.findMany({ where: { autoEngage: true, contentMode: 'DRIVE_LIBRARY' }, select: { id: true } });
  const results: ReviewPass[] = [];
  for (let index = 0; index < brands.length; index += 2) {
    if (Date.now() - started > budgetMs) break;
    results.push(...(await Promise.all(brands.slice(index, index + 2).map((brand) => reviewAndPostForBrand(brand.id, now)))));
  }
  return results;
}
