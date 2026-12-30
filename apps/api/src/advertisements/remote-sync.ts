import { Composio } from '@composio/core';
import { Prisma } from '@prisma/client';
import { prisma } from '../prisma/client.js';
import { SocialConnectionService } from '../integration/social-connection.service.js';
import { AdAccessError, AdRuleError, assertCan, brandFor, can, visibleBrands, type AdActor } from './access.js';
import { audit } from './audit.js';
import { metaLoginGateway } from './meta-login.js';
import { mayBeUsedBy, sortCampaigns, usedBy } from './shared-accounts.js';
import type { AdState } from './panel.service.js';

/**
 * What is really running on Meta, mirrored into this app (read-only).
 *
 * Every campaign and ad on a brand's linked Meta ad accounts is listed here,
 * whether it was made in Meta Ads Manager or started as a draft in this app,
 * together with each campaign's daily numbers for the last 30 days. It is
 * read through the brand's own Facebook login, whose tool list only allows
 * reading (see EXECUTABLE_TOOLS in the connection service), so a sync can
 * never pause, edit, create or spend anything.
 *
 * Numbers Meta did not give are stored as null and shown as N/A, never as 0.
 * These rows are a reporting mirror: they are refreshed on every sync and
 * never written into the financial records (AdSpendRecord).
 */

export const SYNC_DAYS = 30;
const MAX_CAMPAIGN_PAGES = 10;
const MAX_INSIGHT_PAGES = 20;

export interface RemoteCampaign {
  remoteId: string;
  name: string;
  objective: string | null;
  status: string | null;
  effectiveStatus: string | null;
  /** Minor units, as Meta sends budgets. */
  dailyBudgetCents: number | null;
  lifetimeBudgetCents: number | null;
  budgetRemainingCents: number | null;
  startTime: Date | null;
  stopTime: Date | null;
  createdTime: Date | null;
}

export interface RemoteAd {
  remoteId: string;
  name: string;
  campaignId: string | null;
  adsetId: string | null;
  status: string | null;
  effectiveStatus: string | null;
}

export interface RemoteDaily {
  campaignId: string;
  /** YYYY-MM-DD */
  day: string;
  impressions: number | null;
  reach: number | null;
  clicks: number | null;
  spendCents: number | null;
  frequency: number | null;
  actions: Array<{ action_type: string; value: number }>;
}

/** One ad's totals over the last 7 days, for comparing ads side by side. */
export interface RemoteAdTotals {
  adId: string;
  impressions: number | null;
  clicks: number | null;
  spendCents: number | null;
  actions: Array<{ action_type: string; value: number }>;
}

export interface AdSyncGateway {
  isConfigured(): boolean;
  listCampaigns(brand: { id: string; slug: string }, externalAccountId: string): Promise<RemoteCampaign[]>;
  listAds(brand: { id: string; slug: string }, externalAccountId: string): Promise<RemoteAd[]>;
  dailyInsights(brand: { id: string; slug: string }, externalAccountId: string, since: string, until: string): Promise<RemoteDaily[]>;
  /** Optional: without it, ads are listed but not compared. */
  adTotals?(brand: { id: string; slug: string }, externalAccountId: string, since: string, until: string): Promise<RemoteAdTotals[]>;
}

// ── Parsing Meta's answers ────────────────────────────────────────────────

function rows(data: unknown): unknown[] {
  const root = (data ?? {}) as Record<string, unknown>;
  const nested = root.response_data as Record<string, unknown> | undefined;
  const found = [root.data, nested?.data, root.campaigns, root.ads, root];
  return found.find((c): c is unknown[] => Array.isArray(c)) ?? [];
}

function nextCursor(data: unknown): string | null {
  const root = (data ?? {}) as Record<string, unknown>;
  const paging = (root.paging ?? (root.response_data as Record<string, unknown> | undefined)?.paging) as Record<string, unknown> | undefined;
  const cursors = paging?.cursors as Record<string, unknown> | undefined;
  return paging?.next && typeof cursors?.after === 'string' ? cursors.after : null;
}

const str = (v: unknown, max = 200): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const idOf = (v: unknown): string | null => {
  const s = typeof v === 'number' ? String(v) : typeof v === 'string' ? v.trim() : '';
  return /^\d{3,30}$/.test(s) ? s : null;
};

/** A whole number Meta sent as a string or number; anything else is null. */
export function countOf(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
}

function floatOf(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** Meta's spend is in major units ("12.34"); kept in cents like the rest of the app. */
export function spendToCents(v: unknown): number | null {
  const n = floatOf(v);
  return n === null ? null : Math.round(n * 100);
}

function dateOf(v: unknown): Date | null {
  if (typeof v !== 'string' || !v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function parseCampaigns(data: unknown): RemoteCampaign[] {
  const out: RemoteCampaign[] = [];
  const seen = new Set<string>();
  for (const raw of rows(data)) {
    const e = (raw ?? {}) as Record<string, unknown>;
    const id = idOf(e.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({
      remoteId: id,
      name: str(e.name) ?? `Campaign ${id}`,
      objective: str(e.objective, 60),
      status: str(e.status, 40),
      effectiveStatus: str(e.effective_status, 40),
      dailyBudgetCents: countOf(e.daily_budget),
      lifetimeBudgetCents: countOf(e.lifetime_budget),
      budgetRemainingCents: countOf(e.budget_remaining),
      startTime: dateOf(e.start_time),
      stopTime: dateOf(e.stop_time),
      createdTime: dateOf(e.created_time),
    });
  }
  return out;
}

export function parseAds(data: unknown): RemoteAd[] {
  const out: RemoteAd[] = [];
  const seen = new Set<string>();
  for (const raw of rows(data)) {
    const e = (raw ?? {}) as Record<string, unknown>;
    const id = idOf(e.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({
      remoteId: id,
      name: str(e.name) ?? `Ad ${id}`,
      campaignId: idOf(e.campaign_id),
      adsetId: idOf(e.adset_id),
      status: str(e.status, 40),
      effectiveStatus: str(e.effective_status, 40),
    });
  }
  return out;
}

function actionsOf(v: unknown): RemoteDaily['actions'] {
  if (!Array.isArray(v)) return [];
  return (v as Array<Record<string, unknown>>)
    .map((a) => ({ action_type: str(a?.action_type, 80) ?? '', value: floatOf(a?.value) ?? NaN }))
    .filter((a) => a.action_type && Number.isFinite(a.value));
}

export function parseAdTotals(data: unknown): RemoteAdTotals[] {
  return rows(data).flatMap((raw) => {
    const e = (raw ?? {}) as Record<string, unknown>;
    const adId = idOf(e.ad_id);
    return adId ? [{ adId, impressions: countOf(e.impressions), clicks: countOf(e.clicks), spendCents: spendToCents(e.spend), actions: actionsOf(e.actions) }] : [];
  });
}

export function parseDailyInsights(data: unknown): RemoteDaily[] {
  const out: RemoteDaily[] = [];
  for (const raw of rows(data)) {
    const e = (raw ?? {}) as Record<string, unknown>;
    const campaignId = idOf(e.campaign_id);
    const day = typeof e.date_start === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(e.date_start) ? e.date_start : null;
    if (!campaignId || !day) continue;
    const actions = actionsOf(e.actions);
    out.push({
      campaignId,
      day,
      impressions: countOf(e.impressions),
      reach: countOf(e.reach),
      clicks: countOf(e.clicks),
      spendCents: spendToCents(e.spend),
      frequency: floatOf(e.frequency),
      actions,
    });
  }
  return out;
}

// ── The real gateway (the brand's own Facebook login, read-only tools) ───

class ComposioAdSyncGateway implements AdSyncGateway {
  private readonly connections = new SocialConnectionService(process.env.COMPOSIO_API_KEY);
  private readonly composio = process.env.COMPOSIO_API_KEY ? new Composio({ apiKey: process.env.COMPOSIO_API_KEY }) : null;
  private toolsChecked = false;

  isConfigured(): boolean {
    return this.composio !== null;
  }

  private async session(brand: { id: string; slug: string }) {
    if (!this.composio) throw new AdRuleError('Connections are not set up on this server.');
    const connected = await this.connections.getConnectedAccount(brand.id, 'META_ADS');
    if (!connected) throw new AdRuleError('This brand has not connected Facebook for ads yet.');
    if (!this.toolsChecked) {
      // A login made before the reading tools were allowed keeps the older
      // list until this is refreshed (still reading tools only).
      await this.connections.refreshToolAccess('META_ADS').catch(() => undefined);
      this.toolsChecked = true;
    }
    return this.composio.create(brand.slug, { toolkits: ['metaads'], connectedAccounts: { metaads: connected.composioConnectedAccountId } });
  }

  private async call(brand: { id: string; slug: string }, tool: string, args: Record<string, unknown>): Promise<unknown> {
    const session = await this.session(brand);
    const result = await session.execute(tool, args);
    if (result.resultType !== 'completed') throw new AdRuleError('Facebook did not answer. The next sync tries again.');
    const data = result.data as Record<string, unknown> | undefined;
    if (data && (data.error || data.successful === false)) throw new AdRuleError('Facebook refused the request for this ad account.');
    return data;
  }

  async listCampaigns(brand: { id: string; slug: string }, externalAccountId: string): Promise<RemoteCampaign[]> {
    const all: RemoteCampaign[] = [];
    let after: string | null = null;
    for (let page = 0; page < MAX_CAMPAIGN_PAGES; page++) {
      const data = await this.call(brand, 'METAADS_LIST_CAMPAIGNS', {
        ad_account_id: externalAccountId,
        fields: 'id,name,objective,status,effective_status,daily_budget,lifetime_budget,budget_remaining,start_time,stop_time,created_time',
        limit: 100,
        ...(after ? { after } : {}),
      });
      all.push(...parseCampaigns(data));
      after = nextCursor(data);
      if (!after) break;
    }
    return all;
  }

  async listAds(brand: { id: string; slug: string }, externalAccountId: string): Promise<RemoteAd[]> {
    const data = await this.call(brand, 'METAADS_LIST_ADS', {
      ad_account_id: externalAccountId,
      fields: 'id,name,campaign_id,adset_id,status,effective_status',
      limit: 100,
    });
    return parseAds(data);
  }

  async dailyInsights(brand: { id: string; slug: string }, externalAccountId: string, since: string, until: string): Promise<RemoteDaily[]> {
    const all: RemoteDaily[] = [];
    let after: string | null = null;
    for (let page = 0; page < MAX_INSIGHT_PAGES; page++) {
      const data = await this.call(brand, 'METAADS_GET_INSIGHTS', {
        object_id: `act_${externalAccountId}`,
        level: 'campaign',
        fields: 'campaign_id,campaign_name,impressions,reach,clicks,spend,frequency,actions,date_start,date_stop',
        time_range: { since, until },
        time_increment: 1,
        limit: 500,
        ...(after ? { after } : {}),
      });
      all.push(...parseDailyInsights(data));
      after = nextCursor(data);
      if (!after) break;
    }
    return all;
  }

  async adTotals(brand: { id: string; slug: string }, externalAccountId: string, since: string, until: string): Promise<RemoteAdTotals[]> {
    const data = await this.call(brand, 'METAADS_GET_INSIGHTS', {
      object_id: `act_${externalAccountId}`,
      level: 'ad',
      fields: 'ad_id,impressions,clicks,spend,actions',
      time_range: { since, until },
      limit: 500,
    });
    return parseAdTotals(data);
  }
}

let gateway: AdSyncGateway = new ComposioAdSyncGateway();

/** Tests swap in a fake; null puts the real one back. */
export function setAdSyncGateway(next: AdSyncGateway | null): void {
  gateway = next ?? new ComposioAdSyncGateway();
}

// ── Sync ─────────────────────────────────────────────────────────────────

const isoDay = (d: Date) => d.toISOString().slice(0, 10);

export interface SyncResult {
  adAccountId: string;
  status: 'DONE' | 'FAILED' | 'SKIPPED';
  note: string;
  campaigns: number;
  ads: number;
  days: number;
}

/** What was changed on the platform since the last sync: on/off, or the budget. */
function changeOf(
  before: { status: string | null; dailyBudgetCents: number | null; lifetimeBudgetCents: number | null } | undefined,
  after: RemoteCampaign,
  now: Date,
): { lastChange?: Prisma.InputJsonObject; lastChangeAt?: Date } {
  if (!before) return {};
  const budget = (c: { dailyBudgetCents: number | null; lifetimeBudgetCents: number | null }) => c.dailyBudgetCents ?? c.lifetimeBudgetCents;
  const change = {
    ...(before.status !== after.status ? { status: [before.status, after.status] } : {}),
    ...(budget(before) !== budget(after) ? { budget: [budget(before), budget(after)] } : {}),
  };
  return Object.keys(change).length ? { lastChange: change, lastChangeAt: now } : {};
}

/** Turns an error into words safe to show: never a token, URL or raw provider text. */
function safeNote(err: unknown): string {
  if (err instanceof AdRuleError) return err.message;
  return 'Facebook could not be read just now. The next sync tries again.';
}

/**
 * Syncs one ad account through its brand's Facebook login. Only reads from
 * Meta; writes only the mirror tables and the account's lastSyncAt.
 */
export async function syncAdAccount(adAccountId: string, trigger: 'SCHEDULE' | 'MANUAL', requestedBy: string, now = new Date()): Promise<SyncResult> {
  const account = await prisma.adAccount.findUnique({ where: { id: adAccountId } });
  const empty = { adAccountId, campaigns: 0, ads: 0, days: 0 };
  if (!account || account.removedAt || account.platform !== 'META' || !account.brandId) {
    return { ...empty, status: 'SKIPPED', note: 'Only Meta ad accounts that belong to a brand are synced.' };
  }
  if (account.status === 'DISABLED') return { ...empty, status: 'SKIPPED', note: 'This ad account is turned off here.' };
  const brand = await prisma.brand.findUnique({ where: { id: account.brandId }, select: { id: true, slug: true, accountId: true } });
  if (!brand || brand.accountId !== account.accountId) return { ...empty, status: 'SKIPPED', note: 'The brand for this ad account was not found.' };
  if (!gateway.isConfigured()) return { ...empty, status: 'SKIPPED', note: 'Connections are not set up on this server.' };
  const login = await metaLoginGateway().status(brand.id).catch(() => null);
  if (login?.status !== 'CONNECTED') return { ...empty, status: 'SKIPPED', note: 'Connect Facebook for this brand to sync its ads.' };

  // One sync per account at a time; a run stuck for 15 minutes is abandoned.
  const busy = await prisma.adSyncRun.findFirst({
    where: { adAccountId, status: 'RUNNING', startedAt: { gt: new Date(now.getTime() - 15 * 60_000) } },
  });
  if (busy) return { ...empty, status: 'SKIPPED', note: 'A sync of this ad account is already running.' };

  const run = await prisma.adSyncRun.create({
    data: { accountId: account.accountId, brandId: brand.id, adAccountId, trigger, requestedBy, startedAt: now },
  });
  const ext = account.externalAccountId;
  try {
    const until = isoDay(now);
    const since = isoDay(new Date(now.getTime() - (SYNC_DAYS - 1) * 86_400_000));
    const campaigns = await gateway.listCampaigns(brand, ext);
    const ads = await gateway.listAds(brand, ext);
    const daily = await gateway.dailyInsights(brand, ext, since, until);
    // Only for comparing ads: a failure here must not lose the rest of the sync.
    const totals = await gateway.adTotals?.(brand, ext, isoDay(new Date(now.getTime() - 6 * 86_400_000)), until).catch(() => null);
    const totalsByAd = totals && new Map(totals.map(({ adId, ...rest }) => [adId, rest]));
    const known = new Map((await prisma.adRemoteCampaign.findMany({ where: { adAccountId } })).map((row) => [row.remoteId, row]));

    // Campaigns this app created on Meta (paused) carry their remote id.
    const locals = await prisma.adCampaign.findMany({
      where: { adAccountId, remoteCampaignId: { in: campaigns.map((c) => c.remoteId) } },
      select: { id: true, remoteCampaignId: true },
    });
    const localByRemote = new Map(locals.map((l) => [l.remoteCampaignId as string, l.id]));
    const seenCampaigns = campaigns.map((c) => c.remoteId);
    const seenAds = ads.map((a) => a.remoteId);

    await prisma.$transaction(async (tx) => {
      for (const c of campaigns) {
        const data = {
          name: c.name,
          objective: c.objective,
          status: c.status,
          effectiveStatus: c.effectiveStatus,
          dailyBudgetCents: c.dailyBudgetCents,
          lifetimeBudgetCents: c.lifetimeBudgetCents,
          budgetRemainingCents: c.budgetRemainingCents,
          currency: account.currency,
          startTime: c.startTime,
          stopTime: c.stopTime,
          remoteCreatedAt: c.createdTime,
          localCampaignId: localByRemote.get(c.remoteId) ?? null,
          lastSeenAt: now,
          goneAt: null,
          ...changeOf(known.get(c.remoteId), c, now),
        };
        await tx.adRemoteCampaign.upsert({
          where: { adAccountId_remoteId: { adAccountId, remoteId: c.remoteId } },
          create: { accountId: account.accountId, brandId: brand.id, adAccountId, platform: 'META', remoteId: c.remoteId, ...data },
          update: { brandId: brand.id, ...data },
        });
      }
      await tx.adRemoteCampaign.updateMany({
        where: { adAccountId, goneAt: null, remoteId: { notIn: seenCampaigns } },
        data: { goneAt: now },
      });

      for (const a of ads) {
        const data = {
          name: a.name,
          remoteCampaignId: a.campaignId,
          adsetId: a.adsetId,
          status: a.status,
          effectiveStatus: a.effectiveStatus,
          lastSeenAt: now,
          goneAt: null,
          ...(totalsByAd ? { last7: (totalsByAd.get(a.remoteId) ?? Prisma.DbNull) as Prisma.InputJsonValue } : {}),
        };
        await tx.adRemoteAd.upsert({
          where: { adAccountId_remoteId: { adAccountId, remoteId: a.remoteId } },
          create: { accountId: account.accountId, brandId: brand.id, adAccountId, remoteId: a.remoteId, ...data },
          update: { brandId: brand.id, ...data },
        });
      }
      // The ad list is capped at 100, so ads are only marked gone when the list was complete.
      if (ads.length < 100) {
        await tx.adRemoteAd.updateMany({ where: { adAccountId, goneAt: null, remoteId: { notIn: seenAds } }, data: { goneAt: now } });
      }

      // Replaced in one go: a busy account has over a thousand of these.
      const days = daily.map((d) => ({
          adAccountId,
          remoteCampaignId: d.campaignId,
          day: new Date(`${d.day}T00:00:00.000Z`),
          brandId: brand.id,
          currency: account.currency,
          impressions: d.impressions,
          reach: d.reach,
          clicks: d.clicks,
          spendCents: d.spendCents,
          frequency: d.frequency,
          actions: d.actions as unknown as Prisma.InputJsonValue,
          syncedAt: now,
      }));
      if (days.length > 0) {
        await tx.adRemoteDaily.deleteMany({ where: { adAccountId, day: { gte: new Date(`${since}T00:00:00.000Z`) } } });
        await tx.adRemoteDaily.createMany({ data: days, skipDuplicates: true });
      }
      await sortCampaigns(tx, adAccountId);
      await tx.adAccount.update({ where: { id: adAccountId }, data: { lastSyncAt: now } });
      await tx.adSyncRun.update({
        where: { id: run.id },
        data: { status: 'DONE', finishedAt: new Date(), campaigns: campaigns.length, ads: ads.length, days: daily.length, note: null },
      });
    }, { timeout: 120_000 });
    return { adAccountId, status: 'DONE', note: 'Synced.', campaigns: campaigns.length, ads: ads.length, days: daily.length };
  } catch (err) {
    const note = safeNote(err);
    await prisma.adSyncRun.update({ where: { id: run.id }, data: { status: 'FAILED', finishedAt: new Date(), note } });
    return { ...empty, status: 'FAILED', note };
  }
}

/** "Sync now" for one brand: every Meta ad account of that brand. Read-only on Meta. */
export async function syncBrandAdsNow(actor: AdActor, brandId: string): Promise<SyncResult[]> {
  assertCan(actor, 'view');
  if (actor.kind !== 'USER') throw new AdAccessError();
  const brand = await brandFor(actor, brandId);
  const accounts = (
    await prisma.adAccount.findMany({
      where: { accountId: actor.accountId, platform: 'META', removedAt: null, ...mayBeUsedBy([brand.id]) },
      select: { id: true, brandId: true, campaignCodes: true },
    })
  ).filter((a) => usedBy(a, [brand.id]));
  if (accounts.length === 0) throw new AdRuleError('This brand has no Meta ad account yet. Link one under Ad accounts.');
  const results: SyncResult[] = [];
  for (const a of accounts) results.push(await syncAdAccount(a.id, 'MANUAL', actor.id));
  await audit(actor, 'ads.synced_now', { type: 'Brand', id: brand.id, brandId: brand.id }, {
    results: results.map((r) => ({ adAccountId: r.adAccountId, status: r.status, campaigns: r.campaigns })),
  });
  return results;
}

/**
 * The hourly pass: Meta accounts that belong to a brand with a Facebook
 * login, stalest first, within the time budget.
 */
export async function runAdSyncPass(opts: { budgetMs?: number; minAgeMinutes?: number; now?: Date } = {}): Promise<SyncResult[]> {
  const started = Date.now();
  const budget = opts.budgetMs ?? 200_000;
  const now = opts.now ?? new Date();
  const minAge = new Date(now.getTime() - (opts.minAgeMinutes ?? 50) * 60_000);
  if (!gateway.isConfigured()) return [];
  const accounts = await prisma.adAccount.findMany({
    where: {
      platform: 'META',
      removedAt: null,
      brandId: { not: null },
      status: { not: 'DISABLED' },
      OR: [{ lastSyncAt: null }, { lastSyncAt: { lt: minAge } }],
    },
    orderBy: [{ lastSyncAt: { sort: 'asc', nulls: 'first' } }],
    select: { id: true },
    take: 50,
  });
  const results: SyncResult[] = [];
  for (const a of accounts) {
    if (Date.now() - started > budget) break;
    results.push(await syncAdAccount(a.id, 'SCHEDULE', 'system:ad-sync', new Date()));
  }
  return results;
}

// ── Reading the mirror ───────────────────────────────────────────────────

/** Results Meta counts for each objective; the first one reported wins. */
const RESULT_ACTIONS: Record<string, string[]> = {
  OUTCOME_SALES: ['offsite_conversion.fb_pixel_purchase', 'purchase', 'omni_purchase'],
  OUTCOME_LEADS: ['lead', 'onsite_conversion.lead_grouped', 'offsite_conversion.fb_pixel_lead'],
  OUTCOME_ENGAGEMENT: ['post_engagement', 'onsite_conversion.messaging_conversation_started_7d', 'page_engagement'],
  OUTCOME_TRAFFIC: ['landing_page_view', 'link_click'],
  OUTCOME_AWARENESS: [],
  OUTCOME_APP_PROMOTION: ['mobile_app_install', 'app_install'],
};

/** Whether results of this kind of campaign are counted here at all: older or unusual kinds are not. */
export const countsResults = (objective: string | null) => !!(objective && RESULT_ACTIONS[objective]?.length);

const RESULT_LABEL: Record<string, string> = {
  'offsite_conversion.fb_pixel_purchase': 'purchases',
  purchase: 'purchases',
  omni_purchase: 'purchases',
  lead: 'leads',
  'onsite_conversion.lead_grouped': 'leads',
  'offsite_conversion.fb_pixel_lead': 'leads',
  post_engagement: 'engagements',
  'onsite_conversion.messaging_conversation_started_7d': 'conversations',
  page_engagement: 'engagements',
  landing_page_view: 'landing page views',
  link_click: 'link clicks',
  mobile_app_install: 'app installs',
  app_install: 'app installs',
};

const CHAT = 'onsite_conversion.messaging_conversation_started_7d';

/**
 * Many sales campaigns send people to a chat, not to a shop. Meta then
 * reports a stray purchase or none, so chats are the result to count.
 */
function soldInChat(days: DailyRow[], objective: string | null): boolean {
  if (objective !== 'OUTCOME_SALES') return false;
  const total = (types: string[]) =>
    days
      .flatMap((d) => (Array.isArray(d.actions) ? (d.actions as Array<{ action_type?: string; value?: number }>) : []))
      .reduce((sum, a) => sum + (types.includes(a.action_type ?? '') && typeof a.value === 'number' ? a.value : 0), 0);
  const chats = total([CHAT]);
  return chats >= 3 && chats > 5 * total(['omni_purchase']) && chats > 5 * total(['purchase']) && chats > 5 * total(['offsite_conversion.fb_pixel_purchase']);
}

export interface MetricSummary {
  spendCents: number | null;
  impressions: number | null;
  reach: number | null;
  clicks: number | null;
  /** Percent. */
  ctr: number | null;
  cpcCents: number | null;
  cpmCents: number | null;
  frequency: number | null;
  results: number | null;
  resultLabel: string | null;
  costPerResultCents: number | null;
  daysWithData: number;
}

type DailyRow = { day: Date; impressions: number | null; reach: number | null; clicks: number | null; spendCents: number | null; frequency: number | null; actions: unknown };

const sumOf = (list: Array<number | null>): number | null => {
  const known = list.filter((v): v is number => v !== null);
  return known.length ? known.reduce((a, b) => a + b, 0) : null;
};

/** Adds up daily rows. Reach and frequency cannot be added across days, so they are the daily highest. */
export function summarise(days: DailyRow[], objective: string | null): MetricSummary {
  const spendCents = sumOf(days.map((d) => d.spendCents));
  const impressions = sumOf(days.map((d) => d.impressions));
  const clicks = sumOf(days.map((d) => d.clicks));
  const reachDays = days.map((d) => d.reach).filter((v): v is number => v !== null);
  const freqDays = days.map((d) => d.frequency).filter((v): v is number => v !== null);
  let results: number | null = null;
  let resultLabel: string | null = null;
  const wanted = objective ? RESULT_ACTIONS[objective] : undefined;
  if (wanted && wanted.length) {
    for (const type of soldInChat(days, objective) ? [CHAT] : wanted) {
      let total = 0;
      let any = false;
      for (const d of days) {
        for (const a of Array.isArray(d.actions) ? (d.actions as Array<{ action_type?: string; value?: number }>) : []) {
          if (a.action_type === type && typeof a.value === 'number') {
            total += a.value;
            any = true;
          }
        }
      }
      if (any) {
        results = Math.round(total);
        resultLabel = RESULT_LABEL[type] ?? type;
        break;
      }
    }
  }
  return {
    spendCents,
    impressions,
    reach: reachDays.length ? Math.max(...reachDays) : null,
    clicks,
    ctr: impressions && clicks !== null ? (clicks / impressions) * 100 : null,
    cpcCents: spendCents !== null && clicks ? Math.round(spendCents / clicks) : null,
    cpmCents: spendCents !== null && impressions ? Math.round((spendCents / impressions) * 1000) : null,
    frequency: freqDays.length ? Math.max(...freqDays) : null,
    results,
    resultLabel,
    costPerResultCents: spendCents !== null && results ? Math.round(spendCents / results) : null,
    daysWithData: days.length,
  };
}

export interface RunningCampaignView {
  id: string;
  platform: string;
  remoteId: string;
  name: string;
  objective: string | null;
  status: string | null;
  effectiveStatus: string | null;
  dailyBudgetCents: number | null;
  lifetimeBudgetCents: number | null;
  currency: string;
  startTime: Date | null;
  stopTime: Date | null;
  gone: boolean;
  madeHere: boolean;
  localCampaignId: string | null;
  /** On a shared ad account: its name does not say which brand it is for. */
  unsorted: boolean;
  last7: MetricSummary;
  prev7: MetricSummary;
  last30: MetricSummary;
  ads: Array<{ remoteId: string; name: string; status: string | null; effectiveStatus: string | null; gone: boolean; last7: MetricSummary | null }>;
  /** What a sync last found changed. Budget amounts are left out for people who may not see money. */
  change: { at: Date; status: string | null; budget: [number | null, number | null] | null; budgetChanged: boolean } | null;
  /** Filled when the caller passes `judge`. */
  verdict?: { state: AdState; reason: string };
}

export interface RunningAccountView {
  platform: string;
  adAccountId: string;
  name: string;
  externalAccountId: string;
  currency: string;
  lastSyncAt: Date | null;
  lastRun: { status: string; note: string | null; startedAt: Date; trigger: string } | null;
  campaigns: RunningCampaignView[];
}

export interface RunningBrandView {
  /** False when this person may not see money (budgets.view); money fields are then null and the page says Hidden. */
  showMoney: boolean;
  brandId: string;
  brandName: string;
  loginConnected: boolean | null;
  accounts: RunningAccountView[];
}

function adSummary(stored: unknown, objective: string | null): MetricSummary | null {
  if (!stored || typeof stored !== 'object') return null;
  const t = stored as Omit<RemoteAdTotals, 'adId'>;
  return summarise([{ day: new Date(), reach: null, frequency: null, ...t }], objective);
}

function changeView(stored: unknown, at: Date | null): RunningCampaignView['change'] {
  if (!at || !stored || typeof stored !== 'object') return null;
  const { status, budget } = stored as { status?: [string | null, string | null]; budget?: [number | null, number | null] };
  return { at, status: status?.[1] ?? null, budget: budget ?? null, budgetChanged: !!budget };
}

const STATUS_ORDER = ['ACTIVE', 'IN_PROCESS', 'WITH_ISSUES', 'PENDING_REVIEW', 'DISAPPROVED', 'PREAPPROVED', 'PENDING_BILLING_INFO', 'CAMPAIGN_PAUSED', 'ADSET_PAUSED', 'PAUSED', 'ARCHIVED', 'DELETED'];
const statusRank = (s: string | null) => {
  const i = STATUS_ORDER.indexOf(s ?? '');
  return i === -1 ? STATUS_ORDER.length : i;
};

export interface RunningOptions {
  brandId?: string | null;
  now?: Date;
  /** Meta only unless told otherwise. */
  platforms?: string[];
  /** Asks Facebook whether each brand's login still works. Off for background work. */
  checkLogins?: boolean;
  /** Judges each campaign on its full numbers, before amounts are hidden from people who may not see them. */
  judge?: (campaign: RunningCampaignView) => { state: AdState; reason: string };
}

/**
 * What runs on each ad account of the brands this person may see. The
 * brand filter is applied on the server from the person's own access; a
 * brand id from the page is only accepted when it is one of those.
 */
export async function runningAds(actor: AdActor, opts: RunningOptions = {}): Promise<RunningBrandView[]> {
  assertCan(actor, 'view');
  const now = opts.now ?? new Date();
  let brandIds: string[];
  if (opts.brandId) {
    brandIds = [(await brandFor(actor, opts.brandId)).id];
  } else {
    brandIds = (await visibleBrands(actor)).map((b) => b.id);
  }
  if (brandIds.length === 0) return [];
  const [brands, candidates] = await Promise.all([
    prisma.brand.findMany({ where: { id: { in: brandIds }, accountId: actor.accountId }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    prisma.adAccount.findMany({
      where: { accountId: actor.accountId, platform: { in: opts.platforms ?? ['META'] }, removedAt: null, ...mayBeUsedBy(brandIds) },
      orderBy: [{ isPrimary: 'desc' }, { name: 'asc' }],
    }),
  ]);
  const accounts = candidates.filter((a) => usedBy(a, brandIds));
  const accountIds = accounts.map((a) => a.id);
  const since30 = new Date(`${isoDay(new Date(now.getTime() - (SYNC_DAYS - 1) * 86_400_000))}T00:00:00.000Z`);
  const [campaigns, ads, daily, runs] = accountIds.length
    ? await Promise.all([
        prisma.adRemoteCampaign.findMany({ where: { adAccountId: { in: accountIds }, accountId: actor.accountId, brandId: { in: brandIds } } }),
        prisma.adRemoteAd.findMany({ where: { adAccountId: { in: accountIds }, accountId: actor.accountId, brandId: { in: brandIds } }, orderBy: { name: 'asc' } }),
        prisma.adRemoteDaily.findMany({ where: { adAccountId: { in: accountIds }, brandId: { in: brandIds }, day: { gte: since30 } } }),
        prisma.adSyncRun.findMany({ where: { adAccountId: { in: accountIds }, accountId: actor.accountId }, orderBy: { startedAt: 'desc' }, take: accountIds.length * 3 }),
      ])
    : [[], [], [], []];

  const today = new Date(`${isoDay(now)}T00:00:00.000Z`).getTime();
  const daysAgo = (d: Date) => Math.round((today - d.getTime()) / 86_400_000);
  const loginStates = new Map<string, boolean | null>();
  const gw = metaLoginGateway();
  if (opts.checkLogins !== false && gw.isConfigured()) {
    // A shared account is read through its home brand's login, so that one counts too.
    const asked = new Set([...brands.map((b) => b.id), ...accounts.flatMap((a) => (a.brandId ? [a.brandId] : []))]);
    await Promise.all([...asked].map(async (id) => loginStates.set(id, (await gw.status(id).catch(() => null))?.status === 'CONNECTED')));
    for (const b of brands) if (!loginStates.get(b.id) && accounts.some((a) => usedBy(a, [b.id]) && loginStates.get(a.brandId!))) loginStates.set(b.id, true);
  }

  const showMoney = can(actor, 'budgets.view');
  const hide = (m: MetricSummary): MetricSummary => ({ ...m, spendCents: null, cpcCents: null, cpmCents: null, costPerResultCents: null });
  return brands.map((b) => ({
    showMoney,
    brandId: b.id,
    brandName: b.name,
    loginConnected: loginStates.get(b.id) ?? null,
    accounts: accounts
      .filter((a) => usedBy(a, [b.id]))
      .map((a) => {
        const run = runs.find((r) => r.adAccountId === a.id);
        const list = campaigns
          .filter((c) => c.adAccountId === a.id && c.brandId === b.id)
          .map((c) => {
            const rowsFor = daily.filter((d) => d.adAccountId === a.id && d.remoteCampaignId === c.remoteId);
            const full: RunningCampaignView = {
              id: c.id,
              platform: c.platform,
              remoteId: c.remoteId,
              name: c.name,
              objective: c.objective,
              status: c.status,
              effectiveStatus: c.effectiveStatus,
              dailyBudgetCents: c.dailyBudgetCents,
              lifetimeBudgetCents: c.lifetimeBudgetCents,
              currency: c.currency,
              startTime: c.startTime,
              stopTime: c.stopTime,
              gone: c.goneAt !== null,
              madeHere: c.localCampaignId !== null,
              localCampaignId: c.localCampaignId,
              unsorted: c.unsorted,
              last7: summarise(rowsFor.filter((d) => daysAgo(d.day) < 7), c.objective),
              prev7: summarise(rowsFor.filter((d) => daysAgo(d.day) >= 7 && daysAgo(d.day) < 14), c.objective),
              last30: summarise(rowsFor, c.objective),
              ads: ads
                .filter((ad) => ad.adAccountId === a.id && ad.remoteCampaignId === c.remoteId)
                .map((ad) => ({ remoteId: ad.remoteId, name: ad.name, status: ad.status, effectiveStatus: ad.effectiveStatus, gone: ad.goneAt !== null, last7: adSummary(ad.last7, c.objective) })),
              change: changeView(c.lastChange, c.lastChangeAt),
            };
            if (opts.judge) full.verdict = opts.judge(full);
            if (showMoney) return full;
            return {
              ...full,
              dailyBudgetCents: null,
              lifetimeBudgetCents: null,
              last7: hide(full.last7),
              prev7: hide(full.prev7),
              last30: hide(full.last30),
              ads: full.ads.map((ad) => ({ ...ad, last7: ad.last7 && hide(ad.last7) })),
              change: full.change && { ...full.change, budget: null },
            };
          })
          .sort((x, y) => Number(x.gone) - Number(y.gone) || statusRank(x.effectiveStatus) - statusRank(y.effectiveStatus) || (y.last30.spendCents ?? -1) - (x.last30.spendCents ?? -1));
        return {
          platform: a.platform,
          adAccountId: a.id,
          name: a.name,
          externalAccountId: a.externalAccountId,
          currency: a.currency,
          lastSyncAt: a.lastSyncAt,
          lastRun: run ? { status: run.status, note: run.note, startedAt: run.startedAt, trigger: run.trigger } : null,
          campaigns: list,
        };
      }),
  }));
}
