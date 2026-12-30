import { prisma } from '../../prisma/client.js';
import { AD_PLATFORMS, type AdPlatform } from '../platforms.js';
import { asObject, asStringArray, formatMoney } from '../util.js';
import { summarise, type MetricSummary } from '../remote-sync.js';
import { mayBeUsedBy, usedBy } from '../shared-accounts.js';
import { taughtLines } from '../panel.service.js';

/**
 * What the advertisement agents are allowed to know about one brand, as a
 * numbered list of facts read straight from the database. The agents
 * reason only from these facts (plus, for the research agents, pages they
 * find on the open web), and an account recommendation must name the facts
 * it rests on; one that names none, or names a fact that is not here, is
 * dropped. Anything we do not have is written as "N/A", never as zero.
 *
 * Customer data stays out: leads are counted by stage, never named.
 */

export interface Fact {
  id: string;
  text: string;
  /** The record the fact is about, shown next to the advice that cites it. */
  ref?: { type: 'brand' | 'account' | 'campaign' | 'budget' | 'source' | 'asset' | 'remote_campaign'; id: string };
}

/** Something the app can see is missing or wrong, without any AI. */
export interface Gap {
  title: string;
  body: string;
  priority: 'HIGH' | 'MEDIUM' | 'LOW';
  facts: string[];
}

export interface BrandFacts {
  brand: { id: string; accountId: string; name: string; niche: string; audience: string; enabledPlatforms: string[] };
  focus: string | null;
  /** What the owner taught on the ads panel, and how they answered its suggestions. */
  taught: string[];
  toneNotes: string | null;
  contentPillars: string[];
  competitorLinks: string[];
  facts: Fact[];
  /** The brand's picked advertising content, for campaign ideas to point at. */
  assets: Array<{ id: string; name: string; mediaType: string; sourceType: string }>;
  /** Ad accounts of the same business that no brand has claimed yet. */
  unassignedAccounts: Array<{ id: string; name: string; platform: string }>;
  gaps: Gap[];
  /** True when a sync brought in numbers from the last 14 days. */
  hasPerformance: boolean;
  /** Problems in the synced numbers, found by plain rules (no AI). */
  perfChecks: Gap[];
}

function parseJsonArray(text: string | null | undefined): string[] {
  try {
    return asStringArray(JSON.parse(text ?? '[]'));
  } catch {
    return [];
  }
}

function day(d: Date | null | undefined): string {
  return d ? d.toISOString().slice(0, 10) : 'never';
}

export async function brandFacts(brandId: string): Promise<BrandFacts> {
  const brand = await prisma.brand.findUniqueOrThrow({ where: { id: brandId }, include: { moodboard: true } });
  const [settings, accounts, unassigned, campaigns, budgets, spend, leadsByStage, sources, assets, creatives] = await Promise.all([
    prisma.adAgentBrand.findUnique({ where: { brandId } }),
    prisma.adAccount
      .findMany({ where: { accountId: brand.accountId, removedAt: null, ...mayBeUsedBy([brandId]) }, orderBy: { createdAt: 'asc' } })
      .then((rows) => rows.filter((a) => usedBy(a, [brandId]))),
    prisma.adAccount.findMany({ where: { accountId: brand.accountId, brandId: null, removedAt: null }, orderBy: { createdAt: 'asc' } }),
    prisma.adCampaign.findMany({ where: { brandId, archivedAt: null }, orderBy: { createdAt: 'desc' }, take: 20 }),
    prisma.adBudget.findMany({ where: { brandId }, orderBy: { period: 'desc' }, take: 6 }),
    prisma.adSpendRecord.groupBy({ by: ['currency'], where: { brandId }, _sum: { amountCents: true }, _count: true }),
    prisma.adLead.groupBy({ by: ['stage'], where: { brandId, duplicateOfId: null }, _count: true }),
    prisma.adContentSource.findMany({ where: { brandId, removedAt: null } }),
    prisma.adAssetRef.findMany({ where: { brandId }, orderBy: { createdAt: 'desc' }, take: 40 }),
    prisma.adCreative.count({ where: { brandId, status: { not: 'ARCHIVED' } } }),
  ]);

  const enabledPlatforms = parseJsonArray(brand.enabledPlatforms);
  const facts: Fact[] = [];
  const gaps: Gap[] = [];
  const add = (text: string, ref?: Fact['ref']): string => {
    const id = `F${facts.length + 1}`;
    facts.push({ id, text, ref });
    return id;
  };

  const brandFact = add(
    `Brand "${brand.name}". Niche: ${brand.niche || 'N/A'}. Audience: ${brand.audience === 'MADE_FOR_KIDS' ? 'made for kids (child-directed)' : 'general'}. Posts to: ${enabledPlatforms.join(', ') || 'N/A'}. Facebook Page linked for posting: ${brand.facebookPageName ?? (brand.facebookPageId ? brand.facebookPageId : 'none')}.`,
    { type: 'brand', id: brand.id },
  );

  const unassignedFacts: string[] = [];
  for (const a of unassigned) {
    unassignedFacts.push(add(`Unassigned ad account in the same business: "${a.name}" (${a.platform}). No brand has claimed it yet.`, { type: 'account', id: a.id }));
  }
  if (accounts.length === 0) {
    const f = add('This brand has no ad account assigned.', { type: 'brand', id: brand.id });
    gaps.push({
      title: 'Give this brand an ad account',
      body: unassigned.length
        ? `Ads cannot be prepared for this brand until an ad account is assigned to it. ${unassigned.length} account(s) in this business have no brand yet (${unassigned.map((a) => a.name).join(', ')}); if one of them belongs to this brand, assign it under Ad accounts > Edit.`
        : 'Ads cannot be prepared for this brand until an ad account is added and assigned to it under Ad accounts.',
      priority: 'HIGH',
      facts: [f, ...unassignedFacts],
    });
  }
  for (const a of accounts) {
    const spec = AD_PLATFORMS[a.platform as AdPlatform];
    const f = add(
      `Ad account "${a.name}" on ${spec?.label ?? a.platform}, currency ${a.currency}, status ${a.status}${a.isPrimary ? ', primary' : ''}. Facebook Page id: ${a.pageId ?? 'not set'}. Access last checked: ${day(a.lastVerifiedAt)}. Performance data synced: ${a.lastSyncAt ? day(a.lastSyncAt) : 'never (no numbers available, N/A)'}. Note: ${a.statusNote ?? 'none'}.`,
      { type: 'account', id: a.id },
    );
    if (!a.lastVerifiedAt) {
      gaps.push({ title: `Check access for "${a.name}"`, body: 'The app has never confirmed it can read this ad account. Press "Check access" on Ad accounts once the Meta connection is set up.', priority: 'MEDIUM', facts: [f] });
    }
    if (a.platform === 'META' && !a.pageId) {
      gaps.push({ title: `Set the Facebook Page for "${a.name}"`, body: 'Meta ads run under a Facebook Page. Without one set here, no ad from this account can be prepared.', priority: 'HIGH', facts: [f] });
    }
    if (!['CONFIGURED', 'VERIFIED', 'ACTIVE'].includes(a.status)) {
      gaps.push({ title: `"${a.name}" needs attention`, body: `Its status is ${a.status}${a.statusNote ? `: ${a.statusNote}` : ''}.`, priority: 'HIGH', facts: [f] });
    }
  }

  const perf = await performanceFacts(brandId, accounts.map((a) => a.id), add);

  if (campaigns.length === 0) add('No campaigns exist for this brand yet.', { type: 'brand', id: brand.id });
  for (const c of campaigns) {
    const issues = Array.isArray(c.validationIssues) ? (c.validationIssues as Array<{ message?: string }>).map((i) => i.message).filter(Boolean) : [];
    const aud = asObject(c.audience);
    const cf = add(
      `Campaign "${c.name}": ${c.platform} ${c.objective}, status ${c.status}, daily ${formatMoney(c.dailyBudgetCents, c.currency)}, total ${formatMoney(c.totalBudgetCents, c.currency)}, countries ${asStringArray(aud.countries).join(', ') || 'N/A'}, ages ${aud.ageMin ?? '?'}-${aud.ageMax ?? '?'}, creative ${c.creativeId ? 'chosen' : 'none'}, tracking ${Object.keys(asObject(c.tracking)).length ? 'set' : 'not set'}.${issues.length ? ` Open issues: ${issues.join('; ')}.` : ''}`,
      { type: 'campaign', id: c.id },
    );
    if (issues.length && ['DRAFT', 'VALIDATION_REQUIRED'].includes(c.status)) {
      gaps.push({ title: `Finish the campaign "${c.name}"`, body: `It cannot go for approval yet: ${issues.join('; ')}.`, priority: 'MEDIUM', facts: [cf] });
    }
  }

  if (budgets.length === 0) {
    const f = add('No advertising budget is set for this brand.', { type: 'brand', id: brand.id });
    if (accounts.length) gaps.push({ title: 'Set a monthly ad budget', body: 'No budget is set, so no campaign for this brand can be approved. Set one under Budgets; it then waits for a person to approve it.', priority: 'MEDIUM', facts: [f] });
  }
  for (const b of budgets) {
    add(
      `Budget ${b.period}${b.platform ? ` (${b.platform})` : ''}: planned ${formatMoney(b.plannedCents, b.currency)}, approved ${formatMoney(b.approvedCents, b.currency)}, waiting for approval ${formatMoney(b.requestedCents, b.currency)}.`,
      { type: 'budget', id: b.id },
    );
  }

  if (spend.length === 0) add('Recorded ad spend: N/A (nothing recorded yet).', { type: 'brand', id: brand.id });
  for (const s of spend) add(`Recorded ad spend so far: ${formatMoney(s._sum.amountCents ?? 0, s.currency)} over ${s._count} records.`, { type: 'brand', id: brand.id });

  const leadTotal = leadsByStage.reduce((n, l) => n + l._count, 0);
  add(
    leadTotal ? `Leads recorded: ${leadTotal} (${leadsByStage.map((l) => `${l.stage.toLowerCase()} ${l._count}`).join(', ')}).` : 'Leads recorded: N/A (none yet).',
    { type: 'brand', id: brand.id },
  );

  const noSource = sources.length === 0 ? add('No Google Drive folder is set as an advertising content source.', { type: 'brand', id: brand.id }) : null;
  for (const s of sources) add(`Content source: Drive folder "${s.name}"${s.category ? ` (${s.category})` : ''}, status ${s.status}.`, { type: 'source', id: s.id });
  const images = assets.filter((a) => a.mediaType === 'IMAGE').length;
  const videos = assets.filter((a) => a.mediaType === 'VIDEO').length;
  const assetFact = add(`Picked advertising content: ${assets.length} items (${images} images, ${videos} videos). Creatives prepared: ${creatives}.`, { type: 'brand', id: brand.id });

  if (noSource && assets.length === 0) {
    gaps.push({ title: 'Pick content to advertise', body: 'There is no Drive folder or picked post to build ads from. Add a Drive folder or check a post under Content library.', priority: 'LOW', facts: [noSource, assetFact] });
  }
  void brandFact;

  return {
    brand: { id: brand.id, accountId: brand.accountId, name: brand.name, niche: brand.niche, audience: brand.audience, enabledPlatforms },
    focus: settings?.focus ?? null,
    taught: await taughtLines(brandId),
    toneNotes: brand.moodboard?.toneNotes ?? null,
    contentPillars: parseJsonArray(brand.moodboard?.contentPillars),
    competitorLinks: parseJsonArray(brand.moodboard?.competitorLinks),
    facts,
    assets: assets.map((a) => ({ id: a.id, name: a.name, mediaType: a.mediaType, sourceType: a.sourceType })),
    unassignedAccounts: unassigned.map((a) => ({ id: a.id, name: a.name, platform: a.platform })),
    gaps,
    hasPerformance: perf.hasData,
    perfChecks: perf.checks,
  };
}

export function factsText(f: BrandFacts): string {
  return f.facts.map((fact) => `${fact.id}. ${fact.text}`).join('\n');
}

// ── Synced numbers (read from Meta by remote-sync.ts) ─────────────────────

const pct = (v: number | null) => (v === null ? 'N/A' : `${v.toFixed(2)}%`);
const num = (v: number | null) => (v === null ? 'N/A' : v.toLocaleString('en-US'));
const freq = (v: number | null) => (v === null ? 'N/A' : v.toFixed(1));

function windowText(label: string, m: MetricSummary, currency: string): string {
  if (m.daysWithData === 0) return `${label}: no numbers (N/A)`;
  return `${label}: spend ${formatMoney(m.spendCents, currency)}, impressions ${num(m.impressions)}, highest daily reach ${num(m.reach)}, clicks ${num(m.clicks)}, CTR ${pct(m.ctr)}, CPC ${formatMoney(m.cpcCents, currency)}, CPM ${formatMoney(m.cpmCents, currency)}, highest daily frequency ${freq(m.frequency)}, results ${m.results === null ? 'N/A' : `${m.results} ${m.resultLabel}`}, cost per result ${formatMoney(m.costPerResultCents, currency)}`;
}

/**
 * Turns the synced campaigns into facts, and runs plain checks on them. The
 * thresholds are rules of thumb, said as such in the advice.
 */
export async function performanceFacts(
  brandId: string,
  adAccountIds: string[],
  add: (text: string, ref?: Fact['ref']) => string,
  now = new Date(),
): Promise<{ hasData: boolean; checks: Gap[] }> {
  const checks: Gap[] = [];
  if (adAccountIds.length === 0) return { hasData: false, checks };
  const today = new Date(`${now.toISOString().slice(0, 10)}T00:00:00.000Z`).getTime();
  const since = new Date(today - 13 * 86_400_000);
  const [campaigns, daily, badAds] = await Promise.all([
    prisma.adRemoteCampaign.findMany({ where: { brandId, adAccountId: { in: adAccountIds }, goneAt: null, unsorted: false } }),
    prisma.adRemoteDaily.findMany({ where: { brandId, adAccountId: { in: adAccountIds }, day: { gte: since } } }),
    prisma.adRemoteAd.findMany({ where: { brandId, adAccountId: { in: adAccountIds }, goneAt: null, effectiveStatus: { in: ['WITH_ISSUES', 'DISAPPROVED'] } }, take: 20 }),
  ]);
  if (campaigns.length === 0) return { hasData: false, checks };
  const daysAgo = (d: Date) => Math.round((today - d.getTime()) / 86_400_000);
  let hasData = daily.length > 0;

  // Most recent spenders first, at most 12 campaigns, so the facts stay short.
  const scored = campaigns
    .map((c) => {
      const rows = daily.filter((d) => d.adAccountId === c.adAccountId && d.remoteCampaignId === c.remoteId);
      return {
        c,
        last7: summarise(rows.filter((d) => daysAgo(d.day) < 7), c.objective),
        prev7: summarise(rows.filter((d) => daysAgo(d.day) >= 7), c.objective),
      };
    })
    .filter((x) => x.c.effectiveStatus === 'ACTIVE' || x.last7.daysWithData > 0 || x.prev7.daysWithData > 0)
    .sort((a, b) => (b.last7.spendCents ?? -1) - (a.last7.spendCents ?? -1))
    .slice(0, 12);

  for (const { c, last7, prev7 } of scored) {
    const ref = { type: 'remote_campaign' as const, id: c.id };
    const id = add(
      `Live campaign on Meta "${c.name}" (objective ${c.objective ?? 'N/A'}, status ${c.effectiveStatus ?? c.status ?? 'N/A'}, daily budget ${formatMoney(c.dailyBudgetCents, c.currency)}, lifetime budget ${formatMoney(c.lifetimeBudgetCents, c.currency)}). ${windowText('Last 7 days', last7, c.currency)}. ${windowText('7 days before that', prev7, c.currency)}.`,
      ref,
    );
    const name = `"${c.name}"`;
    if (last7.frequency !== null && last7.frequency >= 3.5) {
      checks.push({
        title: `People are seeing ${name} a lot`,
        body: `The same people saw it up to ${last7.frequency.toFixed(1)} times a day in the last week. Above about 3 to 4, results often drop: try fresh images or video, or a wider audience. A rule of thumb, not a certainty.`,
        priority: last7.frequency >= 5 ? 'HIGH' : 'MEDIUM',
        facts: [id],
      });
    }
    if (last7.ctr !== null && prev7.ctr !== null && (last7.impressions ?? 0) >= 1000 && (prev7.impressions ?? 0) >= 1000 && last7.ctr < prev7.ctr * 0.7) {
      checks.push({
        title: `Fewer people are clicking ${name}`,
        body: `Click-through fell from ${pct(prev7.ctr)} to ${pct(last7.ctr)} week on week. Fresh creative or a new opening line usually helps; check whether the offer changed too.`,
        priority: 'MEDIUM',
        facts: [id],
      });
    }
    const expectsResults = c.objective && c.objective !== 'OUTCOME_AWARENESS';
    if (expectsResults && (last7.spendCents ?? 0) >= 2000 && !last7.results) {
      checks.push({
        title: `${name} spent money with no results reported`,
        body: `It spent ${formatMoney(last7.spendCents, c.currency)} in the last 7 days and Meta reported no ${c.objective === 'OUTCOME_SALES' ? 'purchases' : c.objective === 'OUTCOME_LEADS' ? 'leads' : 'results'} for it. Check the tracking (pixel or lead form) first, then the audience and offer. Pausing or changing it is for a person to decide in Meta Ads Manager.`,
        priority: 'HIGH',
        facts: [id],
      });
    }
    if (last7.costPerResultCents !== null && prev7.costPerResultCents !== null && last7.costPerResultCents > prev7.costPerResultCents * 1.5 && (last7.results ?? 0) >= 3) {
      checks.push({
        title: `Each result of ${name} costs more`,
        body: `Cost per result went from ${formatMoney(prev7.costPerResultCents, c.currency)} to ${formatMoney(last7.costPerResultCents, c.currency)} week on week. Look at which ads in it do worst and give the better ones the room.`,
        priority: 'MEDIUM',
        facts: [id],
      });
    }
    if (last7.ctr !== null && (last7.impressions ?? 0) >= 2000 && last7.ctr < 0.5) {
      checks.push({
        title: `${name} gets few clicks`,
        body: `Only ${pct(last7.ctr)} of people who saw it clicked in the last week. For most shops under about 0.5% means the image or the first line is not stopping people; test another hook.`,
        priority: 'LOW',
        facts: [id],
      });
    }
    const started = c.startTime ? daysAgo(c.startTime) : null;
    if (c.effectiveStatus === 'ACTIVE' && last7.daysWithData === 0 && hasData && (started === null || started > 7)) {
      checks.push({
        title: `${name} is on but did not run this week`,
        body: 'Meta lists it as active, but it reported no numbers for the last 7 days. Check its ad sets and ads in Meta Ads Manager: they may be paused, in review, or out of budget or schedule.',
        priority: 'MEDIUM',
        facts: [id],
      });
    }
  }
  for (const ad of badAds) {
    const id = add(`Ad on Meta "${ad.name}" has status ${ad.effectiveStatus}.`, { type: 'remote_campaign', id: campaigns.find((c) => c.adAccountId === ad.adAccountId && c.remoteId === ad.remoteCampaignId)?.id ?? ad.id });
    checks.push({
      title: `Ad "${ad.name}" ${ad.effectiveStatus === 'DISAPPROVED' ? 'was rejected by Meta' : 'has a problem on Meta'}`,
      body: 'It is not showing as it should. Open it in Meta Ads Manager to see the reason Meta gives, and fix or replace it there.',
      priority: 'HIGH',
      facts: [id],
    });
    hasData = true;
  }
  return { hasData, checks };
}
