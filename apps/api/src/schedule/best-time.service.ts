import type { Audience, Platform } from '@baza/shared';
import { prisma } from '../prisma/client.js';
import { SocialConnectionService } from '../integration/social-connection.service.js';
import { logActivity } from '../activity/activity-log.service.js';
import { noteAgentRun } from '../agents/agent-run.js';
import { collectAccountStats, type AccountAccess } from './account-stats.js';
import { debateBestTimes, type Boost, type Confidence, type DebateOutput, type DebatePlatformInput, type Ruling } from './best-time-debate.js';
import { hasFridaySaturdayWeekend, isGrid, normalizeGrid, priorGrid, usesKidsCurve, type PriorContext } from './best-time-prior.js';
import { buildEvidence, evidenceKey, type AccountNumbers, type Evidence } from './evidence.js';
import { measureDuePosts, withMeasurements } from './result-tracker.js';
import { planSchedule, topHoursByWeekday, type PlanReason } from './schedule-planner.js';
import { formatLocal, isValidTimeZone, timeZoneLabel, WEEKDAY_NAMES } from './time-zone.js';

/**
 * The timing agent. It works around the clock (hourly pass, see
 * apps/web/app/api/cron/best-time) and does four things:
 *
 *  - measures: reads every video this app published about a day after it
 *    went out, so results are compared like with like (result-tracker.ts);
 *
 *  - researches (researchBrand): for each platform a brand posts to, sets
 *    published research against what the connected account's own numbers
 *    show, has the two argued out and ruled on (best-time-debate.ts), and
 *    stores the outcome as a BestTimeProfile — the scores, the two cases,
 *    the verdict and how sure it is;
 *
 *  - places (optimizeBrand, also run the moment a video is approved): moves
 *    a scheduled video that sits at a weak hour, or too close to another
 *    post, to a strong free hour — giving every strong hour a fair test
 *    rather than always using the same one, so the account's own numbers
 *    keep getting better;
 *
 *  - reviews (reviewBrand): when new numbers change the verdict, looks
 *    again at videos it placed earlier that are still some hours away.
 *
 * It only ever changes *when* an already-approved video goes out — never
 * whether it goes out, so the approval gate is untouched. A video marked
 * "keep exactly this time" is never moved.
 */

/** Platforms whose accounts can be read for their own numbers. */
const RESEARCHABLE: readonly Platform[] = ['YOUTUBE', 'INSTAGRAM', 'FACEBOOK'];
/** An account is read again once its last look is older than this. */
const RECHECK_AFTER_MS = 5 * 3_600_000;
/** A video this close to going out is left where it is when the verdict changes. */
const REVIEW_LEAD_MS = 3 * 3_600_000;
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
  /** When the agent last looked at the account. */
  checkedAt: Date | null;
  grid: number[][];
  topHours: Array<{ weekday: number; hours: number[] }>;
  /** The debate. Empty strings before the first research. */
  generalCase: string;
  accountCase: string;
  verdict: string;
  confidence: Confidence;
  /** 0..100 — how much of the decision comes from the account's own numbers. */
  accountShare: number;
  hoursTried: number;
  /** What each side alone would pick, for showing them next to each other. */
  generalTopHours: Array<{ weekday: number; hours: number[] }>;
  accountTopHours: Array<{ weekday: number; hours: number[] }> | null;
  judgedBy: string;
}

export interface ScheduleMove {
  contentItemId: string;
  platform: Platform;
  from: Date;
  to: Date;
  reason: PlanReason;
}

export interface TimingPass {
  brand: string;
  ok: boolean;
  researched: boolean;
  measured: number;
  moved: number;
  error?: string;
}

/** Kept for callers and tests that only want the scores: published research combined with an account's numbers. */
export function buildScores(platform: Platform, numbers: AccountNumbers, timeZone: string, now = new Date()) {
  const evidence = buildEvidence({ general: priorGrid(platform), numbers, timeZone, now });
  return { grid: evidence.final, source: evidence.account ? ('ACCOUNT' as const) : ('GENERAL' as const), postsAnalyzed: evidence.postsAnalyzed, evidence };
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

/** The ruling written straight from the numbers — used when no model answered, and for anything a model left blank. */
/** Plain words for where the starting point comes from (lower case, no full stop). */
function researchSource(platform: Platform, context: PriorContext): string {
  const name = PLATFORM_NAME[platform];
  const base = usesKidsCurve(platform, context)
    ? `published research on when families watch kids' videos on ${name} (young children watch with a parent: mornings, and most of all after nap time, before dinner)`
    : `published research on when people use ${name}`;
  return hasFridaySaturdayWeekend(context.timeZone) ? `${base}, moved onto this country's Friday and Saturday weekend` : base;
}

export function plainRuling(platform: Platform, evidence: Evidence, connected: boolean, timeZone: string, audience?: string): Omit<Ruling, 'boosts' | 'accountWeight'> & { confidence: Confidence } {
  const name = PLATFORM_NAME[platform];
  const source = researchSource(platform, { audience, timeZone });
  const generalCase = `Going by ${source}, the strongest times are ${strongestTimes(evidence.general)} (${timeZoneLabel(timeZone)} time).`;
  const share = Math.round(evidence.weight * 100);
  let accountCase: string;
  let verdict: string;
  let confidence: Confidence = 'LOW';
  if (!connected) {
    accountCase = `No ${name} account is connected for this brand, so it has no numbers of its own to argue with.`;
    verdict = `General research decides for now. Connect the ${name} account and the agent starts measuring this brand's own results.`;
  } else if (!evidence.account) {
    accountCase = `The account is connected but only ${evidence.postsAnalyzed} of its posts could be compared — too few to say which hours work better for it.`;
    verdict = 'General research decides for now. The agent is spreading new posts across the strong hours and measuring each one a day later, so the account builds its own answer.';
  } else {
    const basis = [
      evidence.postsAnalyzed ? `${evidence.postsAnalyzed} of its own posts${evidence.postsMeasured ? ` (${evidence.postsMeasured} measured a day after publishing)` : ''}` : '',
      evidence.hasFollowerActivity ? 'the hours its followers are online' : '',
    ].filter(Boolean);
    accountCase = `From ${joinWords(basis)}, this account's strongest times are ${strongestTimes(evidence.account)}.${evidence.hoursTried > 0 && evidence.hoursTried < 4 ? ` Its posts have only gone out in ${evidence.hoursTried} different hour${evidence.hoursTried === 1 ? '' : 's'} of the day, so the other hours are untested.` : ''}`;
    verdict =
      (evidence.agreement ?? 0) >= 0.6
        ? `The two agree on most of the strongest times, so the plan is solid. The account's own numbers count for ${share}% of the decision.`
        : `The two disagree on several times. The account's own numbers count for ${share}% of the decision — that share grows as more posts are measured across more hours.`;
    confidence = evidence.weight >= 0.6 ? 'HIGH' : evidence.weight >= 0.3 ? 'MEDIUM' : 'LOW';
  }
  const summary = `Strongest times on ${name} (${timeZoneLabel(timeZone)} time): ${strongestTimes(evidence.final)}. ${
    evidence.account ? `The account's own numbers make up ${share}% of this.` : 'This rests on general research until the account has enough numbers of its own.'
  }`;
  return { generalCase, accountCase, verdict, summary, confidence };
}

/** Posts that already went out within this many hours still count against the gap and the daily limit. */
function lookbackHours(brand: { minPostGapHours: number; maxPostsPerDay?: number }): number {
  return Math.max(brand.minPostGapHours, brand.maxPostsPerDay ? 24 : 0);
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

type BrandRow = NonNullable<Awaited<ReturnType<typeof prisma.brand.findUnique>>>;

const EMPTY_NUMBERS: AccountNumbers = { online: null, posts: [] };

export class BestTimeService {
  private async accessFor(brand: { id: string; slug: string }, platform: Platform): Promise<AccountAccess | null> {
    const apiKey = process.env.COMPOSIO_API_KEY;
    if (!apiKey || !socialConnectionService.isConfigured) return null;
    const connected = await socialConnectionService.getConnectedAccount(brand.id, platform).catch(() => null);
    if (!connected) return null;
    return { apiKey, userId: connected.userId ?? brand.slug, connectedAccountId: connected.composioConnectedAccountId, pageId: connected.pageId };
  }

  /** Rebuilds the profiles of one brand. Reads the brand's connected accounts; changes nothing on any platform. */
  async researchBrand(brandId: string, now = new Date()): Promise<BestTimeView[]> {
    const brand = await prisma.brand.findUnique({ where: { id: brandId } });
    if (!brand) throw new Error(`No brand ${brandId}`);
    const { changed } = await this.research(brand, now);
    if (changed.length > 0) await this.reviewBrand(brand.id, changed, now);
    return this.viewsForBrand(brand);
  }

  private async research(brand: BrandRow, now: Date): Promise<{ changed: Platform[]; read: string[] }> {
    const timeZone = zoneOf(brand);
    const platforms = enabledPlatforms(brand).filter((platform) => RESEARCHABLE.includes(platform));
    const stored = await prisma.bestTimeProfile.findMany({ where: { brandId: brand.id } });

    const gathered = await Promise.all(
      platforms.map(async (platform) => {
        const access = await this.accessFor(brand, platform);
        let numbers = access ? await withTimeout(collectAccountStats(platform, access, timeZone, now), 30_000, EMPTY_NUMBERS) : EMPTY_NUMBERS;
        if (platform === 'YOUTUBE') numbers = { ...numbers, posts: await withMeasurements(brand.id, platform, numbers.posts).catch(() => numbers.posts) };
        const prior = priorGrid(platform, { audience: brand.audience, timeZone });
        // Scored first against the bare research, so the fingerprint does not depend on an earlier ruling.
        const first = buildEvidence({ general: prior, numbers, timeZone, now });
        const key = evidenceKey({ context: [brand.niche, brand.audience, timeZone, platform, access ? 'connected' : 'not'].join('|'), evidence: first });
        const profile = stored.find((row) => row.platform === platform) ?? null;
        const settled = !!profile && profile.timeZone === timeZone && profile.evidenceKey === key && !!profile.verdict;
        return { platform, connected: !!access, numbers, prior, first, key, profile, settled };
      }),
    );

    // Only accounts whose evidence changed are argued again.
    const open = gathered.filter((entry) => !entry.settled);
    const debateInput: DebatePlatformInput[] = open.map((entry) => ({
      platform: entry.platform,
      connected: entry.connected,
      generalTop: topHoursByWeekday(entry.first.general, 3, brand.minPostGapHours),
      accountTop: entry.first.account ? topHoursByWeekday(entry.first.account, 3, brand.minPostGapHours) : null,
      postsAnalyzed: entry.first.postsAnalyzed,
      postsMeasured: entry.first.postsMeasured,
      tried: entry.first.tried,
      hasFollowerActivity: entry.first.hasFollowerActivity,
      notes: entry.first.notes,
      agreement: entry.first.agreement,
      band: entry.first.band,
      naturalWeight: entry.first.weight,
    }));
    const undecided: DebateOutput = { rulings: {}, judgedBy: '' };
    const debate: DebateOutput =
      open.length > 0
        ? await debateBestTimes({ brandName: brand.name, niche: brand.niche, audience: brand.audience as Audience, timeZone, platforms: debateInput }).catch((err) => {
            console.error('[best-time] debate failed', brand.slug, err);
            return undecided;
          })
        : undecided;

    const changed: Platform[] = [];
    const read: string[] = [];
    for (const entry of gathered) {
      const { platform, profile } = entry;
      const ruling: Ruling | undefined = debate.rulings[platform];
      const boosts: Boost[] = entry.settled ? safeBoosts(profile!.boosts) : (ruling?.boosts ?? []);
      const general = boosts.length ? applyBoosts(entry.prior, boosts) : entry.prior;
      const chosenWeight = entry.settled ? profile!.accountWeight : (ruling?.accountWeight ?? undefined);
      const evidence = buildEvidence({ general, numbers: entry.numbers, timeZone, now, weight: chosenWeight });
      const plain = plainRuling(platform, evidence, entry.connected, timeZone, brand.audience);
      // A verdict cannot be surer than its evidence: with no account side it is never "high".
      let confidence: Confidence = entry.settled ? (profile!.confidence as Confidence) : (ruling?.confidence ?? plain.confidence);
      if (!evidence.account && confidence === 'HIGH') confidence = 'MEDIUM';

      const grid = JSON.stringify(evidence.final);
      const gridChanged = !profile || profile.grid !== grid || profile.timeZone !== timeZone;
      if (gridChanged) changed.push(platform);
      const used = [
        researchSource(platform, { audience: brand.audience, timeZone }),
        ...(evidence.postsAnalyzed ? [`how ${evidence.postsAnalyzed} of this account's own posts did`] : []),
        ...(evidence.hasFollowerActivity ? ["the hours this account's followers are online"] : []),
      ];
      const data = {
        grid,
        timeZone,
        source: evidence.account ? 'ACCOUNT' : 'GENERAL',
        basis: `Based on ${joinWords(used)}.`,
        summary: (entry.settled ? profile!.summary : ruling?.summary) || plain.summary,
        postsAnalyzed: evidence.postsAnalyzed,
        researchedAt: gridChanged || !entry.settled ? now : profile!.researchedAt,
        checkedAt: now,
        generalCase: (entry.settled ? profile!.generalCase : ruling?.generalCase) || plain.generalCase,
        accountCase: (entry.settled ? profile!.accountCase : ruling?.accountCase) || plain.accountCase,
        verdict: (entry.settled ? profile!.verdict : ruling?.verdict) || plain.verdict,
        confidence,
        accountWeight: evidence.weight,
        generalGrid: JSON.stringify(evidence.general),
        accountGrid: evidence.account ? JSON.stringify(evidence.account) : null,
        boosts: JSON.stringify(boosts),
        tried: JSON.stringify(evidence.tried),
        hoursTried: evidence.tried.filter((count) => count > 0).length,
        // Left blank when no model ruled, so the next pass asks again.
        evidenceKey: entry.settled || ruling ? entry.key : '',
        judgedBy: entry.settled ? profile!.judgedBy : ruling ? debate.judgedBy : '',
      };
      await prisma.bestTimeProfile.upsert({
        where: { brandId_platform: { brandId: brand.id, platform } },
        create: { brandId: brand.id, platform, ...data },
        update: data,
      });
      read.push(
        entry.connected
          ? `${PLATFORM_NAME[platform]}: ${evidence.postsAnalyzed} posts compared${evidence.postsMeasured ? `, ${evidence.postsMeasured} measured a day after publishing` : ''}${evidence.hasFollowerActivity ? ', follower hours read' : ''}`
          : `${PLATFORM_NAME[platform]}: not connected — general research only`,
      );
    }
    return { changed, read };
  }

  /**
   * One round-the-clock pass over every brand with the agent on: measure
   * what was published a day ago, read again any account not looked at for
   * a few hours, and place or re-place scheduled videos. Brands looked at
   * longest ago go first; whatever the time budget does not reach is first
   * in line on the next pass.
   */
  async runPass(budgetMs: number, now = new Date()): Promise<TimingPass[]> {
    const deadline = Date.now() + budgetMs;
    const brands = await prisma.brand.findMany({ where: { timingAgent: true }, include: { bestTimeProfiles: { select: { checkedAt: true } } } });
    const lastLook = (brand: (typeof brands)[number]) =>
      brand.bestTimeProfiles.length ? Math.min(...brand.bestTimeProfiles.map((profile) => profile.checkedAt.getTime())) : 0;
    brands.sort((a, b) => lastLook(a) - lastLook(b));

    const results: TimingPass[] = [];
    // A few at a time: each brand waits on its accounts and, when its
    // evidence changed, on the ruling — neither uses this machine.
    for (let index = 0; index < brands.length; index += 3) {
      if (Date.now() > deadline) break;
      const batch = brands.slice(index, index + 3);
      results.push(...(await Promise.all(batch.map((brand) => this.passBrand(brand, lastLook(brand), now)))));
    }
    return results;
  }

  private async passBrand(brand: BrandRow, lastLook: number, now: Date): Promise<TimingPass> {
    const result: TimingPass = { brand: brand.slug, ok: true, researched: false, measured: 0, moved: 0 };
    const said: string[] = [];
    try {
      if (enabledPlatforms(brand).includes('YOUTUBE')) {
        const access = await this.accessFor(brand, 'YOUTUBE');
        if (access) result.measured = await withTimeout(measureDuePosts(brand.id, access, now), 25_000, 0);
        if (result.measured) said.push(`Measured ${result.measured} video${result.measured === 1 ? '' : 's'} a day after publishing.`);
      }
      if (now.getTime() - lastLook >= RECHECK_AFTER_MS || result.measured > 0) {
        const { changed, read } = await this.research(brand, now);
        result.researched = true;
        said.push(`Read ${read.join('; ')}.`);
        if (changed.length > 0) {
          said.push(`New best times for ${joinWords(changed.map((platform) => PLATFORM_NAME[platform]))}.`);
          result.moved += (await this.reviewBrand(brand.id, changed, now)).length;
        } else {
          said.push('Best times unchanged.');
        }
      }
      result.moved += (await this.optimizeBrand(brand.id, now)).length;
      if (result.moved) said.push(`Moved ${result.moved} scheduled video${result.moved === 1 ? '' : 's'} to a better time.`);
    } catch (err) {
      result.ok = false;
      result.error = err instanceof Error ? err.message : String(err);
      said.push('This pass hit a problem and will be tried again on the next one.');
      console.error('[best-time] pass failed', brand.slug, err);
    }
    await noteAgentRun(brand.id, 'TIMING', said.length ? said.join(' ') : 'Checked the schedule — nothing needed moving.', now);
    return result;
  }

  /** What the agent currently believes, per platform the brand posts to — stored research, or the starting point before any has run. */
  async viewsForBrand(brand: { id: string; enabledPlatforms: string; audienceTimeZone: string; minPostGapHours: number; audience?: string }): Promise<BestTimeView[]> {
    const timeZone = zoneOf(brand);
    const context: PriorContext = { audience: brand.audience, timeZone };
    const stored = await prisma.bestTimeProfile.findMany({ where: { brandId: brand.id } });
    const top = (grid: number[][]) => topHoursByWeekday(grid, 3, brand.minPostGapHours);
    return enabledPlatforms(brand).map((platform) => {
      const profile = stored.find((row) => row.platform === platform && row.timeZone === timeZone);
      const grid = profile ? safeGrid(profile.grid) : null;
      if (profile && grid) {
        const generalGrid = (profile.generalGrid && safeGrid(profile.generalGrid)) || priorGrid(platform, context);
        const accountGrid = profile.accountGrid ? safeGrid(profile.accountGrid) : null;
        return {
          platform,
          source: profile.source === 'ACCOUNT' ? 'ACCOUNT' : 'GENERAL',
          basis: profile.basis,
          summary: profile.summary,
          postsAnalyzed: profile.postsAnalyzed,
          researchedAt: profile.researchedAt,
          checkedAt: profile.checkedAt,
          grid,
          topHours: top(grid),
          generalCase: profile.generalCase,
          accountCase: profile.accountCase,
          verdict: profile.verdict,
          confidence: profile.confidence === 'HIGH' || profile.confidence === 'MEDIUM' ? profile.confidence : 'LOW',
          accountShare: Math.round(profile.accountWeight * 100),
          hoursTried: profile.hoursTried,
          generalTopHours: top(generalGrid),
          accountTopHours: accountGrid ? top(accountGrid) : null,
          judgedBy: profile.judgedBy,
        };
      }
      const prior = priorGrid(platform, context);
      return {
        platform,
        source: 'GENERAL',
        basis: `Based on ${researchSource(platform, context)}.`,
        summary: `Strongest times on ${PLATFORM_NAME[platform]} (${timeZoneLabel(timeZone)} time): ${strongestTimes(prior)}. The agent has not read this account yet — it does so within the hour.`,
        postsAnalyzed: 0,
        researchedAt: null,
        checkedAt: null,
        grid: prior,
        topHours: top(prior),
        generalCase: '',
        accountCase: '',
        verdict: '',
        confidence: 'LOW',
        accountShare: 0,
        hoursTried: 0,
        generalTopHours: top(prior),
        accountTopHours: null,
        judgedBy: '',
      };
    });
  }

  private async profileFor(brandId: string, platform: Platform, timeZone: string, audience?: string): Promise<{ grid: number[][]; tried: number[] | undefined }> {
    const profile = await prisma.bestTimeProfile.findUnique({ where: { brandId_platform: { brandId, platform } } });
    const usable = profile && profile.timeZone === timeZone ? safeGrid(profile.grid) : null;
    return { grid: usable || priorGrid(platform, { audience, timeZone }), tried: usable ? safeTried(profile!.tried) : undefined };
  }

  /** Times on one account that will not move, as the planner needs them. */
  /** `gapHours`: how far back posts that already went out still count — the gap, or a whole day when there is a daily limit. */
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
   * a video is placed once, and looked at again only if the verdict for
   * its account later changes (reviewBrand).
   */
  async optimizeBrand(brandId: string, now = new Date()): Promise<ScheduleMove[]> {
    const brand = await prisma.brand.findUnique({
      where: { id: brandId },
      select: { id: true, timingAgent: true, audienceTimeZone: true, minPostGapHours: true, maxPostsPerDay: true, audience: true },
    });
    if (!brand?.timingAgent) return [];
    const waiting = await prisma.contentItem.findMany({
      where: { brandId, status: 'APPROVED', scheduledFor: { gt: now }, scheduleLocked: false, scheduleOptimizedAt: null },
      select: { id: true, platform: true, scheduledFor: true, requestedFor: true },
    });
    return this.place(brand, waiting, now, false);
  }

  /**
   * After the verdict for an account changed: looks again at videos placed
   * earlier that are still some hours away. A video whose hour is still
   * strong stays exactly where it is — only one now sitting at a weak hour
   * moves.
   */
  async reviewBrand(brandId: string, platforms: Platform[], now = new Date()): Promise<ScheduleMove[]> {
    const brand = await prisma.brand.findUnique({
      where: { id: brandId },
      select: { id: true, timingAgent: true, audienceTimeZone: true, minPostGapHours: true, maxPostsPerDay: true, audience: true },
    });
    if (!brand?.timingAgent || platforms.length === 0) return [];
    const placed = await prisma.contentItem.findMany({
      where: {
        brandId,
        platform: { in: platforms },
        status: 'APPROVED',
        scheduledFor: { gt: new Date(now.getTime() + REVIEW_LEAD_MS) },
        scheduleLocked: false,
        scheduleOptimizedAt: { not: null },
      },
      select: { id: true, platform: true, scheduledFor: true, requestedFor: true },
    });
    return this.place(brand, placed, now, true);
  }

  private async place(
    brand: { id: string; audienceTimeZone: string; minPostGapHours: number; maxPostsPerDay?: number; audience?: string },
    waiting: Array<{ id: string; platform: string; scheduledFor: Date | null; requestedFor: Date | null }>,
    now: Date,
    review: boolean,
  ): Promise<ScheduleMove[]> {
    const timeZone = zoneOf(brand);
    const moves: ScheduleMove[] = [];
    for (const platform of [...new Set(waiting.map((item) => item.platform as Platform))]) {
      const mine = waiting.filter((item) => item.platform === platform);
      const items = mine.map((item) => ({ id: item.id, scheduledFor: item.scheduledFor! }));
      const { grid, tried } = await this.profileFor(brand.id, platform, timeZone, brand.audience);
      const plan = planSchedule({
        now,
        timeZone,
        grid,
        tried,
        minGapHours: brand.minPostGapHours,
        maxPerDay: brand.maxPostsPerDay ?? 0,
        taken: await this.takenTimes(brand.id, platform, lookbackHours(brand), now, items.map((item) => item.id)),
        items,
      });
      for (const result of plan) {
        const original = mine.find((item) => item.id === result.id)?.requestedFor ?? null;
        // Only if it is still approved and still at the time that was planned from —
        // a publish, a withdrawal or a re-approval in the meantime wins.
        const updated = await prisma.contentItem.updateMany({
          where: { id: result.id, status: 'APPROVED', scheduledFor: result.from, scheduleLocked: false },
          data: review
            ? { scheduledFor: result.to, scheduleOptimizedAt: now, ...(result.moved && !original ? { requestedFor: result.from } : {}) }
            : { scheduledFor: result.to, requestedFor: result.moved ? result.from : null, scheduleOptimizedAt: now },
        });
        if (updated.count === 0 || !result.moved) continue;
        moves.push({ contentItemId: result.id, platform, from: result.from, to: result.to, reason: result.reason });
        await logActivity(
          result.id,
          'Timing Agent',
          review ? 'Moved again — this account has new numbers' : 'Moved to a better time',
          `${formatLocal(result.from, timeZone)} → ${formatLocal(result.to, timeZone)} (${timeZoneLabel(timeZone)} time) · ${
            result.reason === 'SPACING'
              ? `kept ${brand.minPostGapHours} hours away from this account's other posts`
              : review
                ? 'the earlier time is no longer one of the strong hours for this account'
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
    brand: { id: string; audienceTimeZone: string; minPostGapHours: number; maxPostsPerDay?: number; audience?: string },
    platforms: Platform[],
    now = new Date(),
  ): Promise<Partial<Record<Platform, Date>>> {
    const timeZone = zoneOf(brand);
    const suggestions: Partial<Record<Platform, Date>> = {};
    for (const platform of platforms) {
      const { grid, tried } = await this.profileFor(brand.id, platform, timeZone, brand.audience);
      const [plan] = planSchedule({
        now,
        timeZone,
        grid,
        tried,
        minGapHours: brand.minPostGapHours,
        maxPerDay: brand.maxPostsPerDay ?? 0,
        taken: await this.takenTimes(brand.id, platform, lookbackHours(brand), now, []),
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

function safeTried(json: string): number[] | undefined {
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) && parsed.length === 24 && parsed.every((count) => typeof count === 'number' && Number.isFinite(count)) ? (parsed as number[]) : undefined;
  } catch {
    return undefined;
  }
}

function safeBoosts(json: string): Boost[] {
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? (parsed as Boost[]) : [];
  } catch {
    return [];
  }
}

export const bestTimeService = new BestTimeService();
