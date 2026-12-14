import { prisma } from '../prisma/client.js';
import { AdAccessError, AdRuleError, assertCan, brandFor, visibleBrands, type AdActor } from './access.js';
import { audit } from './audit.js';
import { isPeriod } from './platforms.js';

/**
 * Spend and invoices, kept as two separate ledgers so they can be compared.
 * Rows are never edited or deleted: a correction is a new row with its own
 * reference. Recording the same reference twice is refused, so a retry can
 * never count money twice.
 */

async function adAccountFor(actor: AdActor, adAccountId: string) {
  const account = await prisma.adAccount.findUnique({ where: { id: adAccountId } });
  if (!account || account.accountId !== actor.accountId || !account.brandId) throw new AdAccessError();
  await brandFor(actor, account.brandId, 'finance.record');
  return account as typeof account & { brandId: string };
}

export interface SpendInput {
  adAccountId: string;
  campaignId?: string | null;
  day: string; // YYYY-MM-DD
  amountCents: number;
  currency: string;
  /** Where the figure came from, e.g. the Ads Manager report name. Makes the entry unique. */
  reference: string;
}

export async function recordSpend(actor: AdActor, input: SpendInput) {
  const account = await adAccountFor(actor, input.adAccountId);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.day) || Number.isNaN(new Date(`${input.day}T00:00:00Z`).getTime())) throw new AdRuleError('The day must look like 2026-12-14.');
  if (!Number.isSafeInteger(input.amountCents) || input.amountCents < 0) throw new AdRuleError('Spend is an amount of zero or more.');
  if (input.currency !== account.currency) throw new AdRuleError(`This ad account spends in ${account.currency}. Amounts are not converted.`);
  if (!input.reference?.trim()) throw new AdRuleError('Say where the figure comes from (for example the report name and date).');
  if (input.campaignId) {
    const c = await prisma.adCampaign.findUnique({ where: { id: input.campaignId } });
    if (!c || c.adAccountId !== account.id) throw new AdAccessError();
  }
  const sourceRef = `MANUAL|${account.id}|${input.day}|${input.reference.trim().toLowerCase()}`;
  const exists = await prisma.adSpendRecord.findUnique({ where: { sourceRef } });
  if (exists) throw new AdRuleError('Spend with this reference is already recorded for that day. Corrections go in as a new entry with their own reference.');
  const row = await prisma.adSpendRecord.create({
    data: {
      brandId: account.brandId,
      adAccountId: account.id,
      campaignId: input.campaignId ?? null,
      day: new Date(`${input.day}T00:00:00Z`),
      amountCents: input.amountCents,
      currency: account.currency,
      source: 'MANUAL_ENTRY',
      sourceRef,
      createdBy: actor.id,
    },
  });
  await audit(actor, 'spend.recorded', { type: 'AdSpendRecord', id: row.id, brandId: account.brandId }, { day: input.day, amountCents: row.amountCents, currency: row.currency });
  return row;
}

export interface InvoiceInput {
  adAccountId: string;
  period: string;
  invoiceRef: string;
  amountCents: number;
  taxCents?: number;
  currency: string;
}

export async function recordInvoice(actor: AdActor, input: InvoiceInput) {
  const account = await adAccountFor(actor, input.adAccountId);
  if (!isPeriod(input.period)) throw new AdRuleError('The month must look like 2026-12.');
  if (!input.invoiceRef?.trim()) throw new AdRuleError('Give the invoice or receipt number.');
  for (const v of [input.amountCents, input.taxCents ?? 0]) if (!Number.isSafeInteger(v) || v < 0) throw new AdRuleError('Amounts must be zero or more.');
  if (input.currency !== account.currency) throw new AdRuleError(`This ad account is billed in ${account.currency}.`);
  const exists = await prisma.adBillingRecord.findUnique({ where: { adAccountId_invoiceRef: { adAccountId: account.id, invoiceRef: input.invoiceRef.trim() } } });
  if (exists) throw new AdRuleError('That invoice is already recorded. Invoices are never overwritten.');
  const row = await prisma.adBillingRecord.create({
    data: {
      brandId: account.brandId,
      adAccountId: account.id,
      period: input.period,
      invoiceRef: input.invoiceRef.trim(),
      amountCents: input.amountCents,
      taxCents: input.taxCents ?? 0,
      currency: account.currency,
      createdBy: actor.id,
    },
  });
  await audit(actor, 'invoice.recorded', { type: 'AdBillingRecord', id: row.id, brandId: account.brandId }, { period: row.period, invoiceRef: row.invoiceRef, amountCents: row.amountCents });
  return row;
}

export type ReconciliationStatus = 'MATCHED' | 'MISMATCH' | 'MISSING_INVOICE' | 'INVOICE_WITHOUT_SPEND' | 'NO_DATA';

export interface ReconciliationLine {
  adAccountId: string;
  adAccountName: string;
  externalAccountId: string;
  brandId: string;
  platform: string;
  currency: string;
  /** Null means nothing is recorded (shown as N/A), never zero. */
  spentCents: number | null;
  billedCents: number | null;
  taxCents: number | null;
  differenceCents: number | null;
  status: ReconciliationStatus;
}

/** Spend against invoices, per ad account, for one month. Every difference stays visible. */
export async function reconciliation(actor: AdActor, period: string, brandId?: string): Promise<ReconciliationLine[]> {
  assertCan(actor, 'budgets.view');
  if (!isPeriod(period)) throw new AdRuleError('The month must look like 2026-12.');
  const brands = brandId ? [await brandFor(actor, brandId, 'budgets.view')] : await visibleBrands(actor);
  const accounts = await prisma.adAccount.findMany({ where: { accountId: actor.accountId, brandId: { in: brands.map((b) => b.id) } }, orderBy: { name: 'asc' } });
  const start = new Date(`${period}-01T00:00:00Z`);
  const end = new Date(start);
  end.setUTCMonth(end.getUTCMonth() + 1);
  const lines: ReconciliationLine[] = [];
  for (const a of accounts) {
    const spend = await prisma.adSpendRecord.aggregate({ _sum: { amountCents: true }, _count: true, where: { adAccountId: a.id, day: { gte: start, lt: end } } });
    const bill = await prisma.adBillingRecord.aggregate({ _sum: { amountCents: true, taxCents: true }, _count: true, where: { adAccountId: a.id, period } });
    const spent = spend._count ? spend._sum.amountCents ?? 0 : null;
    const billed = bill._count ? bill._sum.amountCents ?? 0 : null;
    let status: ReconciliationStatus;
    if (spent === null && billed === null) status = 'NO_DATA';
    else if (billed === null) status = 'MISSING_INVOICE';
    else if (spent === null) status = 'INVOICE_WITHOUT_SPEND';
    else status = Math.abs(spent - billed) <= 1 ? 'MATCHED' : 'MISMATCH';
    lines.push({
      adAccountId: a.id,
      adAccountName: a.name,
      externalAccountId: a.externalAccountId,
      brandId: a.brandId!,
      platform: a.platform,
      currency: a.currency,
      spentCents: spent,
      billedCents: billed,
      taxCents: bill._count ? bill._sum.taxCents ?? 0 : null,
      differenceCents: spent !== null && billed !== null ? billed - spent : null,
      status,
    });
  }
  return lines;
}

export async function listSpend(actor: AdActor, brandId: string, period: string) {
  await brandFor(actor, brandId, 'budgets.view');
  const start = new Date(`${period}-01T00:00:00Z`);
  const end = new Date(start);
  end.setUTCMonth(end.getUTCMonth() + 1);
  return prisma.adSpendRecord.findMany({ where: { brandId, day: { gte: start, lt: end } }, orderBy: { day: 'desc' } });
}

export async function listInvoices(actor: AdActor, brandId: string) {
  await brandFor(actor, brandId, 'budgets.view');
  return prisma.adBillingRecord.findMany({ where: { brandId }, orderBy: [{ period: 'desc' }, { createdAt: 'desc' }], take: 100 });
}
