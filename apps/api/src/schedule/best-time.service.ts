import type { Audience, Platform } from '@baza/shared';
import { prisma } from '../prisma/client.js';
import { SocialConnectionService } from '../integration/social-connection.service.js';
import { logActivity } from '../activity/activity-log.service.js';
import { collectAccountStats, type AccountStats } from './account-stats.js';
import { analyseBestTimes, type AnalystOutput, type AnalystPlatformInput, type Boost } from './best-time-analyst.js';
import { isGrid, normalizeGrid, priorGrid } from './best-time-prior.js';
import { planSchedule, topHoursByWeekday, type PlanReason } from './schedule-planner.js';
import { formatLocal, isValidTimeZone, localParts, timeZoneLabel, WEEKDAY_NAMES } from './time-zone.js';

/**
 * The timing agent. Two jobs:
 *
 *  - research (researchBrand, run daily and on "Research now"): work out,
 *    for each platform a brand posts to, how good every hour of the week
 *    is on its audience's clock — from published research, from what the
 *    connected account itself reports, and from an AI pass that knows what
 *    the brand is — and store that as a BestTimeProfile.
 *
 *  - re-timing (optimizeBrand, run right after an approval and by the
 *    publish cron): move a scheduled video that sits at a weak hour, or
 *    too close to another post, to a strong free hour. It only ever
 *    changes *when* an already-approved video goes out — never whether it
 *    goes out, so the approval gate is untouched. A video marked "keep
 *    exactly this time" is never moved, and each video is placed once.
 */

/** Platforms whose accounts can be read for their own numbers. */
const RESEARCHABLE: readonly Platform[] = ['YOUTUBE', 'INSTAGRAM', 'FACEBOOK'];
/** Fewer own posts than this say nothing reliable about hours. */
const MIN_POSTS_TO_LEARN = 8;
/** How strongly one hour's own-post average is pulled toward "ordinary" — higher means slower to believe a few posts. */
const SHRINK = 4;
// Its own instance rather than bootstrap.ts's, which would import this file back.
const socialConnectionService = new SocialConnectionService(process.env.COMPOSIO_API_KEY);
const PLATFORM_NAME: Record<Platform, string> = { YOUTUBE: 'YouTube', INSTAGRAM: 'Instagram', FACEBOOK: 'Facebook', TIKTOK: 'TikTok' };

export interface BestTimeView {
  platform: Platform;
  source: 'GENERAL' | 'ACCOUNT';
  basis: string;
  summary: string;
  postsAnalyzed: number;
  /** Null when this is the built-in starting point and no research has run yet. */
  researchedAt: Date | null;
  grid: number[][];
  topHours: Array<{ weekday: number; hours: number[] }>;
}

export interface ScheduleMove {
  contentItemId: string;
  platform: Platform;
  from: Date;
  to: Date;
  reason: PlanReason;
}

interface Scores {
  grid: number[][];
  source: 'GENERAL' | 'ACCOUNT';
  basis: string;
  postsAnalyzed: number;
  ownPostNotes: string[];
  hasFollowerActivity: boolean;
}

/** Published research, bent by whatever the account's own numbers say. Pure — no network, no database. */
export function buildScores(platform: Platform, stats: AccountStats, timeZone: string, now = new Date()): Scores {
  let grid = priorGrid(platform);
  const used: string[] = ['published research on when people use ' + PLATFORM_NAME[platform]];
  const ownPostNotes: string[] = [];
  let source: Scores['source'] = 'GENERAL';

  const yearAgo = now.getTime() - 365 * 86_400_000;
  const posts = stats.posts.filter((post) => post.at.getTime() >= yearAgo && post.at.getTime() <= now.getTime());
  const mean = posts.reduce((sum, post) => sum + post.engagement, 0) / Math.max(1, posts.length);
  let postsAnalyzed = 0;
  if (posts.length >= MIN_POSTS_TO_LEARN && mean > 0) {
    const sum = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
    const weight = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
    const exact = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
    for (const post of posts) {
      const local = localParts(post.at, timeZone);
      const ratio = Math.min(4, post.engagement / mean);
      exact[local.weekday]![local.hour]! += 1;
      // A post says most about its own hour and a little about the hours beside it.
      for (const [shift, share] of [[0, 1], [-1, 0.5], [1, 0.5]] as const) {
        const hour = local.hour + shift;
        if (hour < 0 || hour > 23) continue;
        sum[local.weekday]![hour]! += ratio * share;
        weight[local.weekday]![hour]! += share;
      }
    }
    const factor = sum.map((row, weekday) => row.map((value, hour) => (value + SHRINK) / (weight[weekday]![hour]! + SHRINK)));
    grid = grid.map((row, weekday) => row.map((value, hour) => value * factor[weekday]![hour]!));
    for (let weekday = 0; weekday < 7; weekday += 1) {
      for (let hour = 0; hour < 24; hour += 1) {
        const n = exact[weekday]![hour]!;
        const f = factor[weekday]![hour]!;
        if (n >= 2 && (f >= 1.25 || f <= 0.8)) {
          ownPostNotes.push(`${n} posts around ${WEEKDAY_NAMES[weekday]} ${hour}:00 did ${f >= 1.25 ? 'better' : 'worse'} than this account's usual`);
        }
      }
    }
    postsAnalyzed = posts.length;
    source = 'ACCOUNT';
    used.push(`how ${posts.length} of this account's own posts did`);
  }

  const hasFollowerActivity = !!stats.online && isGrid(stats.online) && Math.max(...stats.online.flat()) > 0;
  if (hasFollowerActivity) {
    const peak = Math.max(...stats.online!.flat());
    grid = grid.map((row, weekday) => row.map((value, hour) => value * (0.35 + 0.65 * (stats.online![weekday]![hour]! / peak))));
    source = 'ACCOUNT';
    used.push("the hours this account's followers are online");
  }

  return {
    grid: normalizeGrid(grid),
    source,
    basis: `Based on ${joinWords(used)}.`,
    postsAnalyzed,
    ownPostNotes: ownPostNotes.slice(0, 12),
    hasFollowerActivity,
  };
}

export function applyBoosts(grid: number[][], boosts: Boost[]): number[][] {
  const next = grid.map((row) => [...row]);
  for (const boost of boosts) {
    for (const weekday of boost.weekdays) {
      for (const hour of boost.hours) next[weekday]![hour]! *= boost.factor;
    }
  }
  return normalizeGrid(next);
}

function joinWords(words: string[]): string {
  if (words.length <= 1) return words[0] ?? '';
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

/** The three strongest times of the week, on different days where possible — for the plain summary. */
function strongestTimes(grid: number[][]): string {
  const ranked = grid
    .flatMap((row, weekday) => row.map((score, hour) => ({ weekday, hour, score })))
    .sort((a, b) => b.score - a.score);
  const picked: typeof ranked = [];
  for (const slot of ranked) {
    if (picked.length >= 3) break;
    if (picked.every((other) => other.weekday !== slot.weekday)) picked.push(slot);
  }
  return picked.map((slot) => `${WEEKDAY_NAMES[slot.weekday]} ${String(slot.hour).padStart(2, '0')}:00`).join(', ');
}

function plainSummary(platform: Platform, scores: Pick<Scores, 'grid' | 'source'>, timeZone: string): string {
  const lead = `Strongest times on ${PLATFORM_NAME[platform]} (${timeZoneLabel(timeZone)} time): ${strongestTimes(scores.grid)}.`;
  return scores.source === 'ACCOUNT'
    ? `${lead} This uses the account's own numbers.`
    : `${lead} This rests on published research only — the account has not given enough numbers of its own yet.`;
}

function zoneOf(brand: { audienceTimeZone: string }): string {
  return isValidTimeZone(brand.audienceTimeZone) ? brand.audienceTimeZone : 'UTC';
}

function enabledPlatforms(brand: { enabledPlatforms: string }): Platform[] {
  try {
    const parsed = JSON.parse(brand.enabledPlatforms) as Platform[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function withTimeout<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([work.catch(() => fallback), new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms))]);
}

export class BestTimeService {
  /** Rebuilds the profiles of one brand. Reads the brand's connected accounts; changes nothing on any platform. */
  async researchBrand(brandId: string, now = new Date()): Promise<BestTimeView[]> {
    const brand = await prisma.brand.findUnique({ where: { id: brandId } });
    if (!brand) throw new Error(`No brand ${brandId}`);
    const timeZone = zoneOf(brand);
    const platforms = enabledPlatforms(brand).filter((platform) => RESEARCHABLE.includes(platform));

    const scored = await Promise.all(
      platforms.map(async (platform) => {
        let stats: AccountStats = { online: null, posts: [] };
        const apiKey = process.env.COMPOSIO_API_KEY;
        if (apiKey && socialConnectionService.isConfigured) {
          const connected = await socialConnectionService.getConnectedAccount(brand.id, platform).catch(() => null);
          if (connected) {
            stats = await withTimeout(
              collectAccountStats(
                platform,
                { apiKey, userId: connected.userId ?? brand.slug, connectedAccountId: connected.composioConnectedAccountId, pageId: connected.pageId },
                timeZone,
                now,
              ),
              30_000,
              stats,
            );
          }
        }
        return { platform, scores: buildScores(platform, stats, timeZone, now) };
      }),
    );

    const analystInput: AnalystPlatformInput[] = scored.map(({ platform, scores }) => ({
      platform,
      topHours: topHoursByWeekday(scores.grid, 3, brand.minPostGapHours),
      postsAnalyzed: scores.postsAnalyzed,
      ownPostNotes: scores.ownPostNotes,
      hasFollowerActivity: scores.hasFollowerActivity,
    }));
    const analysis: AnalystOutput = await analyseBestTimes({
      brandName: brand.name,
      niche: brand.niche,
      audience: brand.audience as Audience,
      timeZone,
      platforms: analystInput,
    }).catch((err) => {
      console.error('[best-time] analyst failed', brand.slug, err);
      return {} as AnalystOutput;
    });

    for (const { platform, scores } of scored) {
      const advice = analysis[platform];
      const grid = advice?.boosts.length ? applyBoosts(scores.grid, advice.boosts) : scores.grid;
      const summary = advice?.summary || plainSummary(platform, { grid, source: scores.source }, timeZone);
      const data = {
        grid: JSON.stringify(grid),
        timeZone,
        source: scores.source,
        basis: advice ? `${scores.basis} Then adjusted by the AI analyst for what this brand is and who it is for.` : scores.basis,
        summary,
        postsAnalyzed: scores.postsAnalyzed,
        researchedAt: now,
      };
      await prisma.bestTimeProfile.upsert({
        where: { brandId_platform: { brandId: brand.id, platform } },
        create: { brandId: brand.id, platform, ...data },
        update: data,
      });
    }
    return this.viewsForBrand(brand);
  }

  /** Research for every brand with the agent on, oldest research first, until the time budget runs out. */
  async researchAll(budgetMs: number, now = new Date()): Promise<Array<{ brand: string; ok: boolean; error?: string }>> {
    const deadline = Date.now() + budgetMs;
    const brands = await prisma.brand.findMany({
      where: { timingAgent: true },
      include: { bestTimeProfiles: { select: { researchedAt: true } } },
    });
    const lastRun = (brand: (typeof brands)[number]) => Math.min(...brand.bestTimeProfiles.map((profile) => profile.researchedAt.getTime()), brand.bestTimeProfiles.length ? Infinity : 0);
    brands.sort((a, b) => lastRun(a) - lastRun(b));
    const results: Array<{ brand: string; ok: boolean; error?: string }> = [];
    for (const brand of brands) {
      if (Date.now() > deadline) break;
      try {
        await this.researchBrand(brand.id, now);
        results.push({ brand: brand.slug, ok: true });
      } catch (err) {
        results.push({ brand: brand.slug, ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    }
    return results;
  }

  /** What the agent currently believes, per platform the brand posts to — stored research, or the starting point before any has run. */
  async viewsForBrand(brand: { id: string; enabledPlatforms: string; audienceTimeZone: string; minPostGapHours: number }): Promise<BestTimeView[]> {
    const timeZone = zoneOf(brand);
    const stored = await prisma.bestTimeProfile.findMany({ where: { brandId: brand.id } });
    return enabledPlatforms(brand).map((platform) => {
      const profile = stored.find((row) => row.platform === platform && row.timeZone === timeZone);
      const grid = profile ? safeGrid(profile.grid) : null;
      if (profile && grid) {
        return {
          platform,
          source: profile.source === 'ACCOUNT' ? 'ACCOUNT' : 'GENERAL',
          basis: profile.basis,
          summary: profile.summary,
          postsAnalyzed: profile.postsAnalyzed,
          researchedAt: profile.researchedAt,
          grid,
          topHours: topHoursByWeekday(grid, 3, brand.minPostGapHours),
        };
      }
      const prior = priorGrid(platform);
      return {
        platform,
        source: 'GENERAL',
        basis: `Based on published research on when people use ${PLATFORM_NAME[platform]}.`,
        summary: plainSummary(platform, { grid: prior, source: 'GENERAL' }, timeZone),
        postsAnalyzed: 0,
        researchedAt: null,
        grid: prior,
        topHours: topHoursByWeekday(prior, 3, brand.minPostGapHours),
      };
    });
  }

  private async gridFor(brandId: string, platform: Platform, timeZone: string): Promise<number[][]> {
    const profile = await prisma.bestTimeProfile.findUnique({ where: { brandId_platform: { brandId, platform } } });
    return (profile && profile.timeZone === timeZone && safeGrid(profile.grid)) || priorGrid(platform);
  }

  /** Times on one account that will not move, as the planner needs them. */
  private async takenTimes(brandId: string, platform: Platform, gapHours: number, now: Date, exceptIds: string[]): Promise<Date[]> {
    const [scheduled, recent] = await Promise.all([
      prisma.contentItem.findMany({
        where: { brandId, platform, status: 'APPROVED', scheduledFor: { not: null }, id: { notIn: exceptIds } },
        select: { scheduledFor: true },
      }),
      prisma.publishLog.findMany({
        where: { platform, publishedAt: { gte: new Date(now.getTime() - gapHours * 3_600_000) }, contentItem: { brandId } },
        select: { publishedAt: true },
      }),
    ]);
    return [...scheduled.map((item) => item.scheduledFor!), ...recent.map((log) => log.publishedAt)];
  }

  /**
   * Places every scheduled video of this brand the agent has not looked at
   * yet. Does nothing when the brand's agent is off. Safe to call often:
   * a video is placed once and then counts as fixed.
   */
  async optimizeBrand(brandId: string, now = new Date()): Promise<ScheduleMove[]> {
    const brand = await prisma.brand.findUnique({
      where: { id: brandId },
      select: { id: true, timingAgent: true, audienceTimeZone: true, minPostGapHours: true },
    });
    if (!brand?.timingAgent) return [];
    const timeZone = zoneOf(brand);

    const waiting = await prisma.contentItem.findMany({
      where: { brandId, status: 'APPROVED', scheduledFor: { gt: now }, scheduleLocked: false, scheduleOptimizedAt: null },
      select: { id: true, platform: true, scheduledFor: true },
    });
    const moves: ScheduleMove[] = [];
    for (const platform of [...new Set(waiting.map((item) => item.platform as Platform))]) {
      const items = waiting.filter((item) => item.platform === platform).map((item) => ({ id: item.id, scheduledFor: item.scheduledFor! }));
      const plan = planSchedule({
        now,
        timeZone,
        grid: await this.gridFor(brandId, platform, timeZone),
        minGapHours: brand.minPostGapHours,
        taken: await this.takenTimes(brandId, platform, brand.minPostGapHours, now, items.map((item) => item.id)),
        items,
      });
      for (const result of plan) {
        // Only if it is still approved and still at the time that was planned from —
        // a publish, a withdrawal or a re-approval in the meantime wins.
        const updated = await prisma.contentItem.updateMany({
          where: { id: result.id, status: 'APPROVED', scheduledFor: result.from, scheduleOptimizedAt: null },
          data: { scheduledFor: result.to, requestedFor: result.moved ? result.from : null, scheduleOptimizedAt: now },
        });
        if (updated.count === 0 || !result.moved) continue;
        moves.push({ contentItemId: result.id, platform, from: result.from, to: result.to, reason: result.reason });
        await logActivity(
          result.id,
          'Timing Agent',
          'Moved to a better time',
          `${formatLocal(result.from, timeZone)} → ${formatLocal(result.to, timeZone)} (${timeZoneLabel(timeZone)} time) · ${
            result.reason === 'SPACING'
              ? `kept ${brand.minPostGapHours} hours away from this account's other posts`
              : 'the time picked is a weak hour for this account'
          }`,
        );
      }
    }
    return moves;
  }

  /** optimizeBrand for every brand that has something waiting — the publish cron's safety net. */
  async optimizeAll(now = new Date()): Promise<ScheduleMove[]> {
    const waiting = await prisma.contentItem.findMany({
      where: { status: 'APPROVED', scheduledFor: { gt: now }, scheduleLocked: false, scheduleOptimizedAt: null, brand: { timingAgent: true } },
      select: { brandId: true },
      distinct: ['brandId'],
    });
    const moves: ScheduleMove[] = [];
    for (const { brandId } of waiting) {
      try {
        moves.push(...(await this.optimizeBrand(brandId, now)));
      } catch (err) {
        console.error('[best-time] optimize failed', brandId, err);
      }
    }
    return moves;
  }

  /** The next strong, free time on each platform — what the approval form is prefilled with. */
  async suggestTimes(
    brand: { id: string; audienceTimeZone: string; minPostGapHours: number },
    platforms: Platform[],
    now = new Date(),
  ): Promise<Partial<Record<Platform, Date>>> {
    const timeZone = zoneOf(brand);
    const suggestions: Partial<Record<Platform, Date>> = {};
    for (const platform of platforms) {
      const [plan] = planSchedule({
        now,
        timeZone,
        grid: await this.gridFor(brand.id, platform, timeZone),
        minGapHours: brand.minPostGapHours,
        taken: await this.takenTimes(brand.id, platform, brand.minPostGapHours, now, []),
        items: [{ id: 'next', scheduledFor: now }],
        leadMinutes: 30,
        alwaysPick: true,
      });
      if (plan) suggestions[platform] = plan.to;
    }
    return suggestions;
  }
}

function safeGrid(json: string): number[][] | null {
  try {
    const parsed: unknown = JSON.parse(json);
    return isGrid(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export const bestTimeService = new BestTimeService();
