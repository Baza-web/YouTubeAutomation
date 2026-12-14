import { prisma } from '../prisma/client.js';
import { AdAccessError, AdRuleError, assertCan, brandFor, seesAllBrands, visibleBrands, type AdActor } from './access.js';
import { audit } from './audit.js';
import { requestApproval } from './approvals.service.js';
import { isAdPlatform, isCurrency, isPeriod } from './platforms.js';
import { fingerprint } from './util.js';

/**
 * Budget hierarchy, per month:
 *   account-wide limit  →  brand monthly budget  →  platform allocation  →  campaign budget (+ daily limit)
 *
 * Every level keeps planned, requested and approved apart. "Approved" only
 * ever goes up through an approval someone else gives (approvals.service);
 * lowering it takes effect at once, but never below what is already
 * committed. Nothing moves money between brands.
 */

export type BudgetLevel = 'ORG' | 'BRAND' | 'PLATFORM';

/** Statuses whose budget counts as committed. */
export const COMMITTED_STATUSES = ['APPROVED', 'SCHEDULED', 'ACTIVE', 'PAUSED'];

export function scopeKeyOf(accountId: string, level: BudgetLevel, period: string, brandId?: string | null, platform?: string | null): string {
  if (level === 'ORG') return `ORG|${accountId}|${period}`;
  if (level === 'BRAND') return `BRAND|${brandId}|${period}`;
  return `PLATFORM|${brandId}|${platform}|${period}`;
}

export function levelOf(row: { brandId: string | null; platform: string | null }): BudgetLevel {
  return !row.brandId ? 'ORG' : !row.platform ? 'BRAND' : 'PLATFORM';
}

export function budgetHash(row: { scopeKey: string; requestedCents: number; currency: string }): string {
  return fingerprint({ scopeKey: row.scopeKey, requestedCents: row.requestedCents, currency: row.currency });
}

export interface BudgetInput {
  level: BudgetLevel;
  brandId?: string | null;
  platform?: string | null;
  period: string;
  currency: string;
  plannedCents?: number | null;
  requestedCents?: number | null;
}

async function committedCents(brandId: string, period: string, platform?: string | null, exceptCampaignId?: string): Promise<number> {
  const result = await prisma.adCampaign.aggregate({
    _sum: { totalBudgetCents: true },
    where: {
      brandId,
      budgetPeriod: period,
      status: { in: COMMITTED_STATUSES },
      ...(platform ? { platform } : {}),
      ...(exceptCampaignId ? { id: { not: exceptCampaignId } } : {}),
    },
  });
  return result._sum.totalBudgetCents ?? 0;
}

/** Sets planned and/or requested amounts. A requested increase over the approved amount goes for approval. */
export async function setBudget(actor: AdActor, input: BudgetInput) {
  assertCan(actor, 'budgets.request');
  if (!isPeriod(input.period)) throw new AdRuleError('The month must look like 2026-12.');
  if (!isCurrency(input.currency)) throw new AdRuleError('Currency is a three-letter code such as USD.');
  if (input.level === 'ORG') {
    if (!seesAllBrands(actor)) throw new AdAccessError();
  } else {
    if (!input.brandId) throw new AdRuleError('Pick a brand.');
    await brandFor(actor, input.brandId, 'budgets.request');
  }
  if (input.level === 'PLATFORM' && !isAdPlatform(input.platform)) throw new AdRuleError('Pick a platform.');
  for (const v of [input.plannedCents, input.requestedCents]) {
    if (v != null && (!Number.isSafeInteger(v) || v < 0)) throw new AdRuleError('Amounts must be zero or more.');
  }

  const brandId = input.level === 'ORG' ? null : input.brandId!;
  const platform = input.level === 'PLATFORM' ? input.platform! : null;
  const scopeKey = scopeKeyOf(actor.accountId, input.level, input.period, brandId, platform);
  const existing = await prisma.adBudget.findUnique({ where: { scopeKey } });
  if (existing && existing.currency !== input.currency) {
    throw new AdRuleError(`This budget is kept in ${existing.currency}. Amounts in another currency are not converted automatically.`);
  }

  const requested = input.requestedCents ?? existing?.requestedCents ?? 0;
  const approved = existing?.approvedCents ?? 0;
  let approvedNext = approved;
  if (requested < approved) {
    // Lowering takes effect now, but not below money already committed to campaigns.
    const floor =
      input.level === 'ORG'
        ? (await prisma.adBudget.aggregate({ _sum: { approvedCents: true }, where: { accountId: actor.accountId, period: input.period, brandId: { not: null }, platform: null } }))._sum.approvedCents ?? 0
        : input.level === 'BRAND'
          ? (await prisma.adBudget.aggregate({ _sum: { approvedCents: true }, where: { brandId, period: input.period, platform: { not: null } } }))._sum.approvedCents ?? 0
          : await committedCents(brandId!, input.period, platform);
    if (requested < floor) throw new AdRuleError(`It cannot go below ${(floor / 100).toFixed(2)} ${input.currency}, which is already given out below it.`);
    approvedNext = requested;
  }

  const row = await prisma.adBudget.upsert({
    where: { scopeKey },
    create: {
      accountId: actor.accountId,
      brandId,
      platform,
      period: input.period,
      currency: input.currency,
      scopeKey,
      plannedCents: input.plannedCents ?? 0,
      requestedCents: requested,
      approvedCents: 0,
      createdBy: actor.id,
    },
    update: {
      ...(input.plannedCents != null ? { plannedCents: input.plannedCents } : {}),
      requestedCents: requested,
      approvedCents: approvedNext,
    },
  });
  await audit(actor, 'budget.set', { type: 'AdBudget', id: row.id, brandId }, { scopeKey, planned: row.plannedCents, requested, approvedBefore: approved, approvedAfter: approvedNext });

  if (requested > approvedNext) {
    await requestApproval(actor, {
      brandId,
      kind: 'BUDGET',
      subjectId: row.id,
      configVersion: 1,
      configHash: budgetHash(row),
      snapshot: { level: input.level, scopeKey, period: row.period, platform, currency: row.currency, approvedCents: approvedNext, requestedCents: requested },
    });
  }
  return prisma.adBudget.findUniqueOrThrow({ where: { id: row.id } });
}

/**
 * Called by the approval centre when a budget increase is approved. Checks
 * the level above still has room, so approving one budget can never push a
 * brand past the account limit or a platform past its brand.
 */
export async function applyApprovedBudget(budgetId: string, expectedHash: string, tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0], approvedBy: string) {
  const row = await tx.adBudget.findUnique({ where: { id: budgetId } });
  if (!row) throw new AdRuleError('That budget no longer exists.');
  if (budgetHash(row) !== expectedHash) throw new AdRuleError('The requested amount changed after this was sent for approval. It needs a fresh approval.');
  const level = levelOf(row);
  if (level === 'BRAND' || level === 'PLATFORM') {
    const parentKey = level === 'BRAND' ? scopeKeyOf(row.accountId, 'ORG', row.period) : scopeKeyOf(row.accountId, 'BRAND', row.period, row.brandId);
    const parent = await tx.adBudget.findUnique({ where: { scopeKey: parentKey } });
    if (!parent || parent.approvedCents <= 0) {
      throw new AdRuleError(level === 'BRAND' ? 'Approve an account-wide limit for this month first.' : 'Approve this brand’s monthly budget first.');
    }
    if (parent.currency !== row.currency) throw new AdRuleError(`The level above is in ${parent.currency}; this one is in ${row.currency}. They must match.`);
    const siblings = await tx.adBudget.aggregate({
      _sum: { approvedCents: true },
      where:
        level === 'BRAND'
          ? { accountId: row.accountId, period: row.period, brandId: { not: null }, platform: null, id: { not: row.id } }
          : { brandId: row.brandId, period: row.period, platform: { not: null }, id: { not: row.id } },
    });
    const used = siblings._sum.approvedCents ?? 0;
    if (used + row.requestedCents > parent.approvedCents) {
      throw new AdRuleError(`Not enough room above: ${((parent.approvedCents - used) / 100).toFixed(2)} ${row.currency} is left at the level above.`);
    }
  }
  return tx.adBudget.update({ where: { id: row.id }, data: { approvedCents: row.requestedCents, approvedBy, approvedAt: new Date() } });
}

/** How much of a brand's platform allocation is still free for a campaign. */
export async function campaignRoom(brandId: string, platform: string, period: string, currency: string, exceptCampaignId?: string) {
  const allocation = await prisma.adBudget.findUnique({ where: { scopeKey: `PLATFORM|${brandId}|${platform}|${period}` } });
  if (!allocation || allocation.approvedCents <= 0) return { ok: false as const, reason: `No approved ${platform} budget for ${period} for this brand.` };
  if (allocation.currency !== currency) return { ok: false as const, reason: `The ${platform} budget is in ${allocation.currency}; this campaign is in ${currency}.` };
  const committed = await committedCents(brandId, period, platform, exceptCampaignId);
  return { ok: true as const, approved: allocation.approvedCents, committed, remaining: allocation.approvedCents - committed };
}

export interface BudgetLine {
  id: string;
  level: BudgetLevel;
  brandId: string | null;
  platform: string | null;
  period: string;
  currency: string;
  planned: number;
  requested: number;
  approved: number;
  committed: number;
  /** Actual platform spend recorded for the month, or null when none is recorded (shown as N/A). */
  spent: number | null;
  billed: number | null;
  remaining: number;
  pendingApproval: boolean;
}

export async function budgetSummary(actor: AdActor, period: string, brandId?: string): Promise<BudgetLine[]> {
  assertCan(actor, 'budgets.view');
  const brands = brandId ? [await brandFor(actor, brandId, 'budgets.view')] : await visibleBrands(actor);
  const ids = brands.map((b) => b.id);
  const rows = await prisma.adBudget.findMany({
    where: {
      period,
      accountId: actor.accountId,
      OR: [{ brandId: { in: ids } }, ...(seesAllBrands(actor) && !brandId ? [{ brandId: null }] : [])],
    },
    orderBy: [{ brandId: 'asc' }, { platform: 'asc' }],
  });
  const pending = await prisma.adApprovalRequest.findMany({ where: { kind: 'BUDGET', status: 'PENDING', subjectId: { in: rows.map((r) => r.id) } }, select: { subjectId: true } });
  const pendingIds = new Set(pending.map((p) => p.subjectId));
  const start = new Date(`${period}-01T00:00:00Z`);
  const end = new Date(start);
  end.setUTCMonth(end.getUTCMonth() + 1);

  const lines: BudgetLine[] = [];
  for (const row of rows) {
    const level = levelOf(row);
    const brandIds = level === 'ORG' ? ids : [row.brandId!];
    const accounts = await prisma.adAccount.findMany({ where: { brandId: { in: brandIds }, ...(row.platform ? { platform: row.platform } : {}), currency: row.currency }, select: { id: true } });
    const accountIds = accounts.map((a) => a.id);
    const spend = await prisma.adSpendRecord.aggregate({ _sum: { amountCents: true }, _count: true, where: { adAccountId: { in: accountIds }, currency: row.currency, day: { gte: start, lt: end } } });
    const billed = await prisma.adBillingRecord.aggregate({ _sum: { amountCents: true }, _count: true, where: { adAccountId: { in: accountIds }, currency: row.currency, period } });
    let committed = 0;
    for (const b of brandIds) committed += await committedCents(b, period, row.platform);
    lines.push({
      id: row.id,
      level,
      brandId: row.brandId,
      platform: row.platform,
      period,
      currency: row.currency,
      planned: row.plannedCents,
      requested: row.requestedCents,
      approved: row.approvedCents,
      committed,
      spent: spend._count > 0 ? spend._sum.amountCents ?? 0 : null,
      billed: billed._count > 0 ? billed._sum.amountCents ?? 0 : null,
      remaining: row.approvedCents - committed,
      pendingApproval: pendingIds.has(row.id),
    });
  }
  return lines;
}

/** Budget alerts: spend crossing the configured share of an approved budget. Only computed from recorded spend. */
export async function budgetAlerts(actor: AdActor, period: string) {
  const lines = await budgetSummary(actor, period);
  const settings = await prisma.adSettings.findUnique({ where: { accountId: actor.accountId } });
  const thresholds = (Array.isArray(settings?.alertThresholds) ? (settings!.alertThresholds as unknown[]) : [50, 75, 90, 100]).map(Number).filter((n) => n > 0).sort((a, b) => a - b);
  const alerts: { budgetId: string; level: BudgetLevel; brandId: string | null; platform: string | null; percent: number; threshold: number; overspent: boolean }[] = [];
  for (const line of lines) {
    if (line.spent === null || line.approved <= 0) continue;
    const percent = Math.round((line.spent / line.approved) * 1000) / 10;
    const crossed = thresholds.filter((t) => percent >= t).pop();
    if (crossed !== undefined) alerts.push({ budgetId: line.id, level: line.level, brandId: line.brandId, platform: line.platform, percent, threshold: crossed, overspent: line.spent > line.approved });
  }
  return alerts;
}
