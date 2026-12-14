import { prisma } from '../prisma/client.js';
import { brandFor, can, seesAllBrands, visibleBrands, type AdActor } from './access.js';
import { budgetAlerts, budgetSummary } from './budgets.service.js';
import { leadSummary } from './leads.service.js';
import { periodOf } from './platforms.js';

/**
 * The numbers on the Overview page. Everything here is counted from
 * records in this database; platform metrics (impressions, clicks, CTR,
 * CPC, CPM, ROAS) come from a platform sync that is not built yet, so
 * they are returned as null and shown as N/A, never as zero.
 */

export interface MoneyByCurrency {
  currency: string;
  approved: number;
  committed: number;
  spent: number | null;
}

export interface BrandOverview {
  brandId: string;
  brandName: string;
  brandSlug: string;
  adAccounts: { total: number; byStatus: Record<string, number>; platforms: string[] };
  campaigns: Record<string, number>;
  budgets: MoneyByCurrency[];
  pendingApprovals: number;
}

export interface AdOverview {
  period: string;
  brands: BrandOverview[];
  totals: MoneyByCurrency[];
  pendingApprovals: number;
  unassignedAdAccounts: number;
  leads: Awaited<ReturnType<typeof leadSummary>>;
  alerts: Awaited<ReturnType<typeof budgetAlerts>>;
  /** Not synced from any platform yet. */
  platformMetrics: { impressions: null; reach: null; clicks: null; ctr: null; cpc: null; cpm: null; conversions: null; roas: null; note: string };
}

export async function adOverview(actor: AdActor, opts: { brandId?: string; period?: string } = {}): Promise<AdOverview> {
  const period = opts.period ?? periodOf(new Date());
  const brands = opts.brandId ? [await brandFor(actor, opts.brandId)] : await visibleBrands(actor);
  const ids = brands.map((b) => b.id);
  const lines = can(actor, 'budgets.view') ? await budgetSummary(actor, period, opts.brandId) : [];

  const accounts = await prisma.adAccount.findMany({ where: { accountId: actor.accountId, brandId: { in: ids }, removedAt: null }, select: { brandId: true, status: true, platform: true } });
  const campaigns = await prisma.adCampaign.groupBy({ by: ['brandId', 'status'], _count: true, where: { brandId: { in: ids } } });
  const approvals = await prisma.adApprovalRequest.groupBy({ by: ['brandId'], _count: true, where: { accountId: actor.accountId, status: 'PENDING', brandId: { in: ids } } });
  const orgApprovals = seesAllBrands(actor) && !opts.brandId ? await prisma.adApprovalRequest.count({ where: { accountId: actor.accountId, status: 'PENDING', brandId: null } }) : 0;
  const unassigned = seesAllBrands(actor) && !opts.brandId ? await prisma.adAccount.count({ where: { accountId: actor.accountId, brandId: null, removedAt: null } }) : 0;

  const brandRows: BrandOverview[] = brands.map((b) => {
    const mine = accounts.filter((a) => a.brandId === b.id);
    const byStatus: Record<string, number> = {};
    for (const a of mine) byStatus[a.status] = (byStatus[a.status] ?? 0) + 1;
    const camp: Record<string, number> = {};
    for (const c of campaigns.filter((c) => c.brandId === b.id)) camp[c.status] = c._count;
    const budgets = lines
      .filter((l) => l.level === 'BRAND' && l.brandId === b.id)
      .map((l) => ({ currency: l.currency, approved: l.approved, committed: l.committed, spent: l.spent }));
    return {
      brandId: b.id,
      brandName: b.name,
      brandSlug: b.slug,
      adAccounts: { total: mine.length, byStatus, platforms: [...new Set(mine.map((a) => a.platform))] },
      campaigns: camp,
      budgets,
      pendingApprovals: approvals.find((a) => a.brandId === b.id)?._count ?? 0,
    };
  });

  // Totals are only ever added up within one currency.
  const totals = new Map<string, MoneyByCurrency>();
  for (const row of brandRows.flatMap((r) => r.budgets)) {
    const t = totals.get(row.currency) ?? { currency: row.currency, approved: 0, committed: 0, spent: null };
    t.approved += row.approved;
    t.committed += row.committed;
    if (row.spent !== null) t.spent = (t.spent ?? 0) + row.spent;
    totals.set(row.currency, t);
  }

  return {
    period,
    brands: brandRows,
    totals: [...totals.values()],
    pendingApprovals: brandRows.reduce((n, r) => n + r.pendingApprovals, 0) + orgApprovals,
    unassignedAdAccounts: unassigned,
    leads: await leadSummary(actor, ids),
    alerts: can(actor, 'budgets.view') ? await budgetAlerts(actor, period) : [],
    platformMetrics: {
      impressions: null,
      reach: null,
      clicks: null,
      ctr: null,
      cpc: null,
      cpm: null,
      conversions: null,
      roas: null,
      note: 'Performance numbers come from the platform sync, which is built in Phase 1. Until then they show as N/A.',
    },
  };
}
