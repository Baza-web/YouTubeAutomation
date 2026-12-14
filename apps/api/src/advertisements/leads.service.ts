import { Prisma } from '@prisma/client';
import { prisma } from '../prisma/client.js';
import { AdAccessError, AdRuleError, assertCan, brandFor, brandScope, can, type AdActor } from './access.js';
import { audit } from './audit.js';
import { LEAD_STAGES, isCurrency, type LeadStage } from './platforms.js';
import { asStringArray } from './util.js';

/**
 * Leads from ads (and anywhere else a brand records them), kept per brand.
 * The same person coming in twice is recognised by phone or email and the
 * second record is linked to the first, not merged away. Phone numbers and
 * emails are only shown to roles with the customer-data permission.
 */

export interface LeadInput {
  sourcePlatform: string;
  externalLeadId?: string | null;
  campaignId?: string | null;
  name?: string | null;
  phone?: string | null;
  email?: string | null;
  country?: string | null;
  utm?: Record<string, string>;
}

export function normalisePhone(phone: string | null | undefined): string | null {
  const digits = (phone ?? '').replace(/[^\d]/g, '');
  return digits.length >= 7 ? digits : null;
}

export function normaliseEmail(email: string | null | undefined): string | null {
  const e = (email ?? '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : null;
}

export function dedupeKeyOf(input: Pick<LeadInput, 'phone' | 'email' | 'externalLeadId'>): string | null {
  const phone = normalisePhone(input.phone);
  if (phone) return `p:${phone}`;
  const email = normaliseEmail(input.email);
  if (email) return `e:${email}`;
  return null;
}

function mask(value: string | null, kind: 'phone' | 'email'): string | null {
  if (!value) return null;
  if (kind === 'phone') return value.length > 4 ? `${'•'.repeat(Math.max(0, value.length - 3))}${value.slice(-3)}` : '•••';
  const [user, domain] = value.split('@');
  return `${user.slice(0, 1)}•••@${domain ?? ''}`;
}

/** A lead as the actor may see it: contact details masked without the customer-data permission. */
export function presentLead<T extends { phone: string | null; email: string | null }>(actor: AdActor, lead: T): T & { masked: boolean } {
  if (can(actor, 'customer.data')) return { ...lead, masked: false };
  return { ...lead, phone: mask(lead.phone, 'phone'), email: mask(lead.email, 'email'), masked: true };
}

async function nextAssignee(accountId: string, tx: Prisma.TransactionClient): Promise<string | null> {
  const settings = await tx.adSettings.findUnique({ where: { accountId } });
  const people = asStringArray(settings?.leadAssignees);
  if (!settings || people.length === 0) return null;
  const who = people[settings.leadAssignCursor % people.length];
  await tx.adSettings.update({ where: { accountId }, data: { leadAssignCursor: (settings.leadAssignCursor + 1) % people.length } });
  return who;
}

export async function captureLead(actor: AdActor, brandId: string, input: LeadInput) {
  await brandFor(actor, brandId, 'leads.edit');
  if (!input.sourcePlatform?.trim()) throw new AdRuleError('Say where the lead came from.');
  if (input.campaignId) {
    const c = await prisma.adCampaign.findUnique({ where: { id: input.campaignId } });
    if (!c || c.brandId !== brandId) throw new AdAccessError();
  }
  // A platform resending the same lead (a webhook retry) gives back the first record.
  if (input.externalLeadId) {
    const same = await prisma.adLead.findFirst({ where: { brandId, sourcePlatform: input.sourcePlatform, externalLeadId: input.externalLeadId } });
    if (same) return { lead: same, created: false, duplicateOf: null as string | null };
  }
  const key = dedupeKeyOf(input);
  if (!key && !input.name?.trim()) throw new AdRuleError('A lead needs at least a name, a phone number or an email.');
  const dedupeKey = key ?? `n:${(input.name ?? '').trim().toLowerCase()}|${Date.now()}`;

  return prisma.$transaction(async (tx) => {
    const original = key ? await tx.adLead.findFirst({ where: { brandId, dedupeKey: key, duplicateOfId: null }, orderBy: { createdAt: 'asc' } }) : null;
    const assignee = original ? original.assignedTo : await nextAssignee(actor.accountId, tx);
    const campaign = input.campaignId ? await tx.adCampaign.findUnique({ where: { id: input.campaignId } }) : null;
    const lead = await tx.adLead.create({
      data: {
        brandId,
        campaignId: input.campaignId ?? null,
        adAccountId: campaign?.adAccountId ?? null,
        sourcePlatform: input.sourcePlatform.trim(),
        externalLeadId: input.externalLeadId ?? null,
        name: input.name?.trim() || null,
        phone: input.phone?.trim() || null,
        email: normaliseEmail(input.email) ?? (input.email?.trim() || null),
        country: input.country?.trim() || null,
        utm: input.utm ?? {},
        stage: assignee ? 'ASSIGNED' : 'UNASSIGNED',
        assignedTo: assignee,
        dedupeKey,
        duplicateOfId: original?.id ?? null,
      },
    });
    await tx.adLeadActivity.create({ data: { leadId: lead.id, actor: actor.id, action: 'captured', detail: original ? `Same contact as an earlier lead (${original.id}).` : null } });
    if (original) await tx.adLeadActivity.create({ data: { leadId: original.id, actor: actor.id, action: 'came_in_again', detail: `New enquiry recorded as ${lead.id}.` } });
    await audit(actor, 'lead.captured', { type: 'AdLead', id: lead.id, brandId }, { source: lead.sourcePlatform, duplicate: !!original, assigned: !!assignee }, tx);
    return { lead, created: true, duplicateOf: original?.id ?? null };
  });
}

async function leadFor(actor: AdActor, id: string, permission: 'leads.view' | 'leads.edit') {
  const lead = await prisma.adLead.findUnique({ where: { id } });
  if (!lead) throw new AdAccessError();
  await brandFor(actor, lead.brandId, permission);
  return lead;
}

export async function listLeads(actor: AdActor, opts: { brandId?: string; stage?: string } = {}) {
  assertCan(actor, 'leads.view');
  const scope = opts.brandId ? { brandId: (await brandFor(actor, opts.brandId, 'leads.view')).id } : await brandScope(actor);
  const rows = await prisma.adLead.findMany({
    where: { ...scope, ...(opts.stage ? { stage: opts.stage } : {}) },
    orderBy: { capturedAt: 'desc' },
    take: 200,
  });
  return rows.map((r) => presentLead(actor, r));
}

export async function getLead(actor: AdActor, id: string) {
  const lead = await leadFor(actor, id, 'leads.view');
  const activities = await prisma.adLeadActivity.findMany({ where: { leadId: id }, orderBy: { createdAt: 'asc' } });
  return { ...presentLead(actor, lead), activities };
}

export async function setLeadStage(actor: AdActor, id: string, stage: string, opts: { saleValueCents?: number | null; currency?: string | null; note?: string } = {}) {
  const lead = await leadFor(actor, id, 'leads.edit');
  if (!(LEAD_STAGES as readonly string[]).includes(stage)) throw new AdRuleError('Unknown stage.');
  const data: Prisma.AdLeadUpdateInput = { stage: stage as LeadStage };
  if (stage === 'CONVERTED') {
    if (opts.saleValueCents != null) {
      if (!Number.isSafeInteger(opts.saleValueCents) || opts.saleValueCents < 0) throw new AdRuleError('The sale value must be zero or more.');
      if (!opts.currency || !isCurrency(opts.currency)) throw new AdRuleError('Give the sale currency, e.g. USD.');
      data.saleValueCents = opts.saleValueCents;
      data.currency = opts.currency;
    }
  }
  await prisma.$transaction(async (tx) => {
    await tx.adLead.update({ where: { id }, data });
    await tx.adLeadActivity.create({ data: { leadId: id, actor: actor.id, action: `stage:${stage}`, detail: opts.note?.trim() || null } });
    await audit(actor, 'lead.stage', { type: 'AdLead', id, brandId: lead.brandId }, { from: lead.stage, to: stage }, tx);
  });
}

export async function assignLead(actor: AdActor, id: string, assignee: string | null) {
  const lead = await leadFor(actor, id, 'leads.edit');
  await prisma.$transaction(async (tx) => {
    await tx.adLead.update({ where: { id }, data: { assignedTo: assignee, stage: assignee ? (lead.stage === 'UNASSIGNED' || lead.stage === 'NEW' ? 'ASSIGNED' : lead.stage) : 'UNASSIGNED' } });
    await tx.adLeadActivity.create({ data: { leadId: id, actor: actor.id, action: 'assigned', detail: assignee ?? 'nobody' } });
    await audit(actor, 'lead.assigned', { type: 'AdLead', id, brandId: lead.brandId }, { to: assignee }, tx);
  });
}

export async function addLeadNote(actor: AdActor, id: string, note: string) {
  await leadFor(actor, id, 'leads.edit');
  if (!note.trim()) throw new AdRuleError('Write a note.');
  await prisma.adLeadActivity.create({ data: { leadId: id, actor: actor.id, action: 'note', detail: note.trim().slice(0, 2000) } });
}

/** Counts per stage and recorded sales per currency. Nothing estimated. */
export async function leadSummary(actor: AdActor, brandIds: string[]) {
  if (!can(actor, 'leads.view')) return null;
  const byStage = await prisma.adLead.groupBy({ by: ['stage'], _count: true, where: { brandId: { in: brandIds }, duplicateOfId: null } });
  const sales = await prisma.adLead.groupBy({ by: ['currency'], _sum: { saleValueCents: true }, _count: true, where: { brandId: { in: brandIds }, stage: 'CONVERTED', saleValueCents: { not: null } } });
  const total = byStage.reduce((n, s) => n + s._count, 0);
  return {
    total,
    byStage: Object.fromEntries(byStage.map((s) => [s.stage, s._count])),
    converted: byStage.find((s) => s.stage === 'CONVERTED')?._count ?? 0,
    salesByCurrency: sales.filter((s) => s.currency).map((s) => ({ currency: s.currency!, cents: s._sum.saleValueCents ?? 0, count: s._count })),
  };
}
