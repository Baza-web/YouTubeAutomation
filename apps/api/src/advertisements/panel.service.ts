import { Prisma } from '@prisma/client';
import { prisma } from '../prisma/client.js';
import { AdAccessError, AdRuleError, assertCan, brandFor, can, visibleBrands, type AdActor } from './access.js';
import { audit } from './audit.js';
import { adsManagerUrl } from './launch.service.js';
import { AD_PLATFORMS, AD_PLATFORM_KEYS, type AdPlatform } from './platforms.js';
import { countsResults, runningAds, type RunningCampaignView } from './remote-sync.js';
import { asObject } from './util.js';

/**
 * The ads management panel: every brand and every ad platform on one page.
 * Which brands advertise, what works, what does not, what is being compared,
 * what to promote next, and what the agent would do about it.
 *
 * The agent only suggests. A person answers each suggestion, and the answers
 * and the brand's targeting notes are what it learns from. Agreeing changes
 * nothing on an ad platform and spends nothing: a new ad still goes through
 * the Ad Studio and its approval, and a change to a live ad is made by a
 * person on the platform.
 */

// ── How an ad is doing ───────────────────────────────────────────────────

export type AdState = 'WORKING' | 'STEADY' | 'NOT_WORKING' | 'TOO_EARLY' | 'PROBLEM' | 'OFF';

const STOPPED = ['WITH_ISSUES', 'DISAPPROVED', 'PENDING_BILLING_INFO'];
const ON = ['ACTIVE', 'IN_PROCESS', 'PENDING_REVIEW', 'PREAPPROVED'];
/** Below this many views in a week the numbers say nothing yet. */
const ENOUGH_VIEWS = 1000;

type Judged = Pick<RunningCampaignView, 'gone' | 'status' | 'effectiveStatus' | 'objective' | 'last7' | 'prev7' | 'ads'>;

/** A plain verdict with its reason. Rules of thumb, and without amounts, so anyone who may see the ad may see this. */
export function judgeCampaign(c: Judged): { state: AdState; reason: string } {
  const status = c.effectiveStatus ?? c.status ?? '';
  if (c.gone) return { state: 'OFF', reason: 'No longer on the platform.' };
  if (STOPPED.includes(status)) {
    return { state: 'PROBLEM', reason: status === 'PENDING_BILLING_INFO' ? 'Stopped: the ad account needs a payment method.' : 'The platform stopped it or found a problem.' };
  }
  if (!ON.includes(status)) return { state: 'OFF', reason: 'Switched off.' };
  const stopped = c.ads.filter((ad) => !ad.gone && STOPPED.includes(ad.effectiveStatus ?? ''));
  if (stopped.length > 0) return { state: 'PROBLEM', reason: `${stopped.length === 1 ? `The ad "${stopped[0]!.name}" was` : `${stopped.length} ads were`} stopped by the platform.` };
  if (status !== 'ACTIVE') return { state: 'TOO_EARLY', reason: 'Being checked by the platform before it starts.' };

  const { last7: now, prev7: before } = c;
  if ((now.impressions ?? 0) < ENOUGH_VIEWS) return { state: 'TOO_EARLY', reason: 'Fewer than 1,000 views this week, too few to judge.' };
  if (countsResults(c.objective) && now.impressions! >= 3 * ENOUGH_VIEWS && !now.results) {
    return { state: 'NOT_WORKING', reason: 'It is being seen, but no results were reported this week.' };
  }
  if ((now.results ?? 0) >= 3 && now.costPerResultCents !== null && before.costPerResultCents) {
    const ratio = now.costPerResultCents / before.costPerResultCents;
    if (ratio > 1.5) return { state: 'NOT_WORKING', reason: `Each result costs ${Math.round((ratio - 1) * 100)}% more than the week before.` };
    if (ratio <= 0.9) return { state: 'WORKING', reason: `Each result costs ${Math.round((1 - ratio) * 100)}% less than the week before.` };
    return { state: 'STEADY', reason: 'Results cost about the same as the week before.' };
  }
  if (now.ctr !== null && now.impressions! >= 2 * ENOUGH_VIEWS && now.ctr < 0.5) {
    return { state: 'NOT_WORKING', reason: `Only ${now.ctr.toFixed(2)}% of views led to a click.` };
  }
  return { state: 'STEADY', reason: now.results ? 'Getting results. It needs another week to compare.' : 'Running normally. It needs more results to judge.' };
}

export interface AdTest {
  ads: Array<{ remoteId: string; name: string; impressions: number; clicks: number; ctr: number }>;
  /** The ad ahead by more than chance would explain, if there is one. */
  winner: string | null;
}

/** Two or more ads running side by side in one campaign, compared on clicks per view (95% sure before one is called). */
export function compareAds(ads: RunningCampaignView['ads']): AdTest | null {
  const live = ads.filter((ad) => !ad.gone && ad.effectiveStatus === 'ACTIVE');
  if (live.length < 2) return null;
  const rows = live
    .map((ad) => {
      const impressions = ad.last7?.impressions ?? 0;
      const clicks = ad.last7?.clicks ?? 0;
      return { remoteId: ad.remoteId, name: ad.name, impressions, clicks, ctr: impressions ? (clicks / impressions) * 100 : 0 };
    })
    .sort((a, b) => b.ctr - a.ctr);
  const [first, ...rest] = rows;
  const beats = (other: (typeof rows)[number]) => {
    if (first!.impressions < ENOUGH_VIEWS || other.impressions < ENOUGH_VIEWS) return false;
    const pooled = (first!.clicks + other.clicks) / (first!.impressions + other.impressions);
    const spread = Math.sqrt(pooled * (1 - pooled) * (1 / first!.impressions + 1 / other.impressions));
    return spread > 0 && (first!.ctr - other.ctr) / 100 / spread >= 1.96;
  };
  return { ads: rows, winner: rest.every(beats) ? first!.remoteId : null };
}

// ── What the owner teaches the agent ─────────────────────────────────────

export const TARGETING_FIELDS = ['customers', 'areas', 'products', 'goal', 'avoid'] as const;
export type Targeting = Record<(typeof TARGETING_FIELDS)[number], string>;

export function parseTargeting(raw: unknown): Targeting {
  const stored = asObject(raw);
  return Object.fromEntries(TARGETING_FIELDS.map((key) => [key, typeof stored[key] === 'string' ? (stored[key] as string).trim().slice(0, 600) : ''])) as Targeting;
}

export async function saveTargeting(actor: AdActor, brandId: string, input: Partial<Targeting>): Promise<void> {
  if (actor.kind !== 'USER') throw new AdAccessError();
  const brand = await brandFor(actor, brandId, 'campaigns.edit');
  const targeting = parseTargeting(input);
  await prisma.adAgentBrand.upsert({
    where: { brandId },
    create: { brandId, accountId: brand.accountId, targeting, updatedBy: actor.id },
    update: { targeting, updatedBy: actor.id },
  });
  await audit(actor, 'agent.taught', { type: 'AdAgentBrand', id: brandId, brandId }, { filled: TARGETING_FIELDS.filter((key) => targeting[key]) });
}

const DAY = 86_400_000;

/** For the ad helpers' prompts: who to reach, and how the owner answered earlier suggestions. */
export async function taughtLines(brandId: string): Promise<string[]> {
  const [settings, answered] = await Promise.all([
    prisma.adAgentBrand.findUnique({ where: { brandId } }),
    prisma.adDecision.findMany({ where: { brandId, status: { in: ['AGREED', 'DECLINED'] } }, orderBy: { answeredAt: 'desc' }, take: 12 }),
  ]);
  const t = parseTargeting(settings?.targeting);
  return [
    t.customers && `Real customers, from the owner: ${t.customers}`,
    t.areas && `Where to advertise, from the owner: ${t.areas}`,
    t.products && `What to push, from the owner: ${t.products}`,
    t.goal && `What the owner wants from ads: ${t.goal}`,
    t.avoid && `Never do, from the owner: ${t.avoid}`,
    ...answered.map((d) => `The owner ${d.status === 'AGREED' ? 'agreed to' : 'said no to'}: ${d.title}${d.answer ? `. Reason: ${d.answer}` : ''}`),
  ].filter((line): line is string => !!line);
}

// ── What the agent suggests ──────────────────────────────────────────────

export type DecisionKind = 'FIX' | 'PAUSE' | 'REFRESH' | 'RAISE_BUDGET' | 'PICK_WINNER' | 'PROMOTE';
interface Suggestion {
  platform: AdPlatform | null;
  kind: DecisionKind;
  subjectKey: string;
  title: string;
  why: string;
  /** Where a person does it. */
  href: string;
}

const SYSTEM = (accountId: string): AdActor => ({ accountId, id: 'system:ads-panel', kind: 'SYSTEM', role: 'SUPER_ADMIN', brandIds: 'ALL' });

function suggestFor(c: RunningCampaignView, externalAccountId: string): Suggestion | null {
  const base = { platform: c.platform as AdPlatform, subjectKey: c.id, href: c.platform === 'META' ? adsManagerUrl(externalAccountId, c.remoteId) : '/advertisements/panel' };
  const { state, reason } = judgeCampaign(c);
  if (state === 'OFF') return null;
  if (state === 'PROBLEM') return { ...base, kind: 'FIX', title: `Fix "${c.name}"`, why: reason };
  if (state === 'NOT_WORKING') {
    return c.last7.results
      ? { ...base, kind: 'REFRESH', title: `Give "${c.name}" a new photo or video`, why: reason }
      : { ...base, kind: 'PAUSE', title: `Pause "${c.name}"`, why: `${reason} Check that results are being counted before you pause it.` };
  }
  const test = compareAds(c.ads);
  if (test?.winner) {
    const best = test.ads[0]!;
    return { ...base, kind: 'PICK_WINNER', title: `Keep "${best.name}" and stop the ad${test.ads.length > 2 ? 's' : ''} it beats`, why: `In "${c.name}", ${best.ctr.toFixed(2)}% of views on it led to a click. The next best got ${test.ads[1]!.ctr.toFixed(2)}%.` };
  }
  if (state === 'WORKING') return { ...base, kind: 'RAISE_BUDGET', title: `Give "${c.name}" about 20% more budget`, why: `${reason} A small rise keeps the results steady.` };
  return null;
}

/** The brand's own post that did best against its usual, from the last 45 days. */
async function postToPromote(brandId: string, now: Date): Promise<Suggestion | null> {
  const rows = await prisma.postMeasurement.findMany({ where: { brandId, publishedAt: { gte: new Date(now.getTime() - 45 * DAY) } }, orderBy: { publishedAt: 'desc' }, take: 300 });
  const newest = [...new Map([...rows].sort((a, b) => a.ageHours - b.ageHours).map((row) => [`${row.platform}|${row.externalId}`, row])).values()];
  let best: { row: (typeof rows)[number]; times: number } | null = null;
  for (const platform of new Set(newest.map((row) => row.platform))) {
    const mine = newest.filter((row) => row.platform === platform);
    if (mine.length < 5) continue;
    const sorted = mine.map((row) => row.views).sort((a, b) => a - b);
    const usual = Math.max(1, sorted[Math.floor(sorted.length / 2)]!);
    for (const row of mine) {
      const times = row.views / usual;
      if (row.views >= 200 && times >= 2 && (!best || times > best.times)) best = { row, times };
    }
  }
  if (!best) return null;
  const log = await prisma.publishLog.findFirst({
    where: { platform: best.row.platform, externalId: best.row.externalId, contentItem: { brandId } },
    select: { contentItem: { select: { id: true, topic: true } } },
  });
  if (!log) return null;
  const where = best.row.platform.charAt(0) + best.row.platform.slice(1).toLowerCase();
  return {
    platform: null,
    kind: 'PROMOTE',
    subjectKey: log.contentItem.id,
    title: `Promote "${log.contentItem.topic}"`,
    why: `It got ${best.row.views.toLocaleString('en-US')} views on ${where.replace('tube', 'Tube')}, ${best.times.toFixed(1)} times what this brand's posts usually get.`,
    href: `/advertisements/studio?brand=${encodeURIComponent(brandId)}#step-content`,
  };
}

/** Refreshes one business's suggestions. One that no longer holds is closed; an answered one stays quiet for 30 days. */
export async function refreshDecisions(accountId: string, now = new Date()): Promise<number> {
  const running = await runningAds(SYSTEM(accountId), { now, platforms: AD_PLATFORM_KEYS, checkLogins: false });
  const brands = await prisma.brand.findMany({ where: { accountId }, select: { id: true, audience: true } });
  const past = await prisma.adDecision.findMany({ where: { accountId, createdAt: { gte: new Date(now.getTime() - 180 * DAY) } } });
  let open = 0;
  for (const brand of brands) {
    const found = (running.find((view) => view.brandId === brand.id)?.accounts ?? []).flatMap((account) =>
      account.campaigns.filter((c) => !c.unsorted).map((c) => suggestFor(c, account.externalAccountId)).filter((s): s is Suggestion => s !== null),
    );
    // Children's channels are not advertised on the agent's own idea.
    if (brand.audience !== 'MADE_FOR_KIDS') {
      const post = await postToPromote(brand.id, now);
      if (post) found.push(post);
    }
    const mine = past.filter((d) => d.brandId === brand.id);
    const keep: string[] = [];
    for (const s of found) {
      const same = mine.filter((d) => d.kind === s.kind && d.subjectKey === s.subjectKey);
      if (same.some((d) => d.answeredAt && now.getTime() - d.answeredAt.getTime() < 30 * DAY)) continue;
      // Learned: a kind of advice this brand's owner keeps refusing is not offered again for a while. A stopped ad always is.
      const answers = mine.filter((d) => d.kind === s.kind && d.answeredAt && now.getTime() - d.answeredAt.getTime() < 60 * DAY);
      if (s.kind !== 'FIX' && answers.length >= 3 && answers.every((d) => d.status === 'DECLINED')) continue;
      const waiting = same.find((d) => d.status === 'SUGGESTED');
      const data = { platform: s.platform, title: s.title, why: s.why, details: { href: s.href }, lastSeenAt: now };
      const row = waiting
        ? await prisma.adDecision.update({ where: { id: waiting.id }, data })
        : await prisma.adDecision.create({ data: { accountId, brandId: brand.id, kind: s.kind, subjectKey: s.subjectKey, createdAt: now, ...data } });
      keep.push(row.id);
    }
    await prisma.adDecision.updateMany({ where: { brandId: brand.id, status: 'SUGGESTED', id: { notIn: keep } }, data: { status: 'EXPIRED' } });
    open += keep.length;
  }
  return open;
}

/** Hourly, after the sync. */
export async function runDecisionPass(budgetMs = 40_000): Promise<Array<{ accountId: string; open: number | null }>> {
  const started = Date.now();
  const accounts = await prisma.account.findMany({ select: { id: true } });
  const results: Array<{ accountId: string; open: number | null }> = [];
  for (const { id } of accounts) {
    if (Date.now() - started > budgetMs) break;
    const open = await refreshDecisions(id).catch((err) => {
      console.error('[ads-panel]', id, err);
      return null;
    });
    results.push({ accountId: id, open });
  }
  return results;
}

/** A person's yes or no. Recorded and learned from; nothing changes on any ad platform. */
export async function answerDecision(actor: AdActor, id: string, agree: boolean, reason = ''): Promise<void> {
  if (actor.kind !== 'USER') throw new AdAccessError();
  const row = await prisma.adDecision.findUnique({ where: { id } });
  if (!row) throw new AdAccessError();
  await brandFor(actor, row.brandId, 'campaigns.approve');
  const status = agree ? 'AGREED' : 'DECLINED';
  const done = await prisma.adDecision.updateMany({
    where: { id, status: 'SUGGESTED' },
    data: { status, answer: reason.trim().slice(0, 300) || null, answeredBy: actor.id, answeredAt: new Date() },
  });
  if (done.count === 0) throw new AdRuleError('This suggestion was already answered, or it no longer applies.');
  await audit(actor, 'decision.answered', { type: 'AdDecision', id, brandId: row.brandId }, { kind: row.kind, status } as Prisma.InputJsonObject);
}

// ── The page ─────────────────────────────────────────────────────────────

export interface PanelAd extends RunningCampaignView {
  brandId: string;
  brandName: string;
  adAccountName: string;
  state: AdState;
  reason: string;
  test: AdTest | null;
}

/** Everything on the panel this person may see. A brand or platform from the address is only a filter. */
export async function adsPanel(actor: AdActor, opts: { brandId?: string | null; platform?: AdPlatform | null; now?: Date } = {}) {
  assertCan(actor, 'view');
  const now = opts.now ?? new Date();
  const brands = opts.brandId ? [await brandFor(actor, opts.brandId)] : await visibleBrands(actor);
  const brandId = { in: brands.map((b) => b.id) };
  const platforms = opts.platform ? [opts.platform] : AD_PLATFORM_KEYS;
  const [running, decisions, answers, settings, prepared] = await Promise.all([
    runningAds(actor, { brandId: opts.brandId, now, platforms, checkLogins: true, judge: judgeCampaign }),
    prisma.adDecision.findMany({ where: { brandId, OR: [{ status: 'SUGGESTED' }, { status: { in: ['AGREED', 'DECLINED'] }, answeredAt: { gte: new Date(now.getTime() - 30 * DAY) } }] }, orderBy: { createdAt: 'desc' }, take: 200 }),
    prisma.adDecision.groupBy({ by: ['brandId'], where: { brandId, status: { in: ['AGREED', 'DECLINED'] } }, _count: true }),
    prisma.adAgentBrand.findMany({ where: { brandId } }),
    prisma.adCampaign.findMany({
      where: { brandId, platform: { in: platforms }, archivedAt: null, remoteCampaignId: null, status: { in: ['DRAFT', 'VALIDATION_REQUIRED', 'PENDING_APPROVAL', 'APPROVED'] } },
      orderBy: { updatedAt: 'desc' },
      select: { id: true, brandId: true, name: true, platform: true, status: true },
      take: 50,
    }),
  ]);
  const nameOf = new Map(brands.map((b) => [b.id, b.name]));
  const inPlatform = <T extends { platform: string | null }>(rows: T[]) => (opts.platform ? rows.filter((row) => row.platform === opts.platform || row.platform === null) : rows);
  const ads: PanelAd[] = running.flatMap((view) =>
    view.accounts.flatMap((account) =>
      account.campaigns.map((c) => ({ ...c, ...c.verdict!, test: c.verdict!.state === 'OFF' ? null : compareAds(c.ads), brandId: view.brandId, brandName: view.brandName, adAccountName: account.name })),
    ),
  );
  const isOn = (ad: PanelAd) => ad.state !== 'OFF';
  const spend = new Map<string, number>();
  for (const ad of ads) if (ad.last7.spendCents !== null) spend.set(ad.currency, (spend.get(ad.currency) ?? 0) + ad.last7.spendCents);
  const shown = inPlatform(decisions).map((d) => ({ ...d, brandName: nameOf.get(d.brandId) ?? '', href: String(asObject(d.details).href ?? '') }));

  return {
    showMoney: can(actor, 'budgets.view'),
    canAnswer: actor.kind === 'USER' && can(actor, 'campaigns.approve'),
    canTeach: actor.kind === 'USER' && can(actor, 'campaigns.edit'),
    ads,
    prepared: prepared.map((c) => ({ ...c, brandName: nameOf.get(c.brandId) ?? '' })),
    spend: [...spend].map(([currency, cents]) => ({ currency, cents })),
    waiting: shown.filter((d) => d.status === 'SUGGESTED'),
    answered: shown.filter((d) => d.status !== 'SUGGESTED').sort((a, b) => (b.answeredAt?.getTime() ?? 0) - (a.answeredAt?.getTime() ?? 0)).slice(0, 10),
    brands: running.map((view) => {
      const mine = ads.filter((ad) => ad.brandId === view.brandId);
      const taught = parseTargeting(settings.find((s) => s.brandId === view.brandId)?.targeting);
      return {
        id: view.brandId,
        name: view.brandName,
        facebook: view.loginConnected,
        platforms: AD_PLATFORM_KEYS.filter((key) => view.accounts.some((a) => a.platform === key)).map((key) => AD_PLATFORMS[key].label),
        synced: view.accounts.some((a) => a.lastSyncAt !== null),
        running: mine.filter(isOn).length,
        working: mine.filter((ad) => ad.state === 'WORKING').length,
        notWorking: mine.filter((ad) => ad.state === 'NOT_WORKING' || ad.state === 'PROBLEM').length,
        off: mine.filter((ad) => !isOn(ad)).length,
        taught,
        taughtCount: TARGETING_FIELDS.filter((key) => taught[key]).length,
        answers: answers.find((row) => row.brandId === view.brandId)?._count ?? 0,
      };
    }),
  };
}
export type AdsPanelView = Awaited<ReturnType<typeof adsPanel>>;
