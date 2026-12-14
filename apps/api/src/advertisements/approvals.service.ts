import { Prisma } from '@prisma/client';
import { prisma } from '../prisma/client.js';
import { AdAccessError, AdRuleError, assertCan, brandFor, seesAllBrands, visibleBrands, type AdActor, type AdPermission } from './access.js';
import { audit } from './audit.js';
import { applyApprovedBudget, campaignRoom } from './budgets.service.js';
import { campaignHashOf } from './campaigns.service.js';

/**
 * The advertising approval centre. A request carries the exact settings the
 * approver is shown (snapshot) and their fingerprint (configHash). A
 * decision only counts for that fingerprint: if anything material changed
 * since, the request is marked SUPERSEDED and a fresh one is needed.
 *
 * Rules every decision passes:
 *  - the approver has the approve permission for that kind (the AI never does);
 *  - the approver is not the person who asked, unless the business turned
 *    on self-approval for a one-person team in Settings;
 *  - the request is still PENDING and still matches the current settings.
 */

export type ApprovalKind = 'CAMPAIGN_LAUNCH' | 'BUDGET' | 'CREATIVE' | 'RECOMMENDATION';

const PERMISSION_FOR: Record<ApprovalKind, AdPermission> = {
  CAMPAIGN_LAUNCH: 'campaigns.approve',
  CREATIVE: 'campaigns.approve',
  RECOMMENDATION: 'campaigns.approve',
  BUDGET: 'budgets.approve',
};

export interface ApprovalRequestInput {
  brandId: string | null;
  kind: ApprovalKind;
  subjectId: string;
  configVersion: number;
  configHash: string;
  snapshot: Record<string, unknown>;
}

/** Opens a request; any older open request for the same thing is superseded. */
export async function requestApproval(actor: AdActor, input: ApprovalRequestInput) {
  await prisma.adApprovalRequest.updateMany({
    where: { subjectId: input.subjectId, kind: input.kind, status: 'PENDING' },
    data: { status: 'SUPERSEDED', decisionNote: 'Replaced by a newer request.', decidedAt: new Date() },
  });
  const row = await prisma.adApprovalRequest.create({
    data: {
      accountId: actor.accountId,
      brandId: input.brandId,
      kind: input.kind,
      subjectId: input.subjectId,
      configVersion: input.configVersion,
      configHash: input.configHash,
      snapshot: input.snapshot as Prisma.InputJsonValue,
      requestedBy: actor.id,
      requestedByAi: actor.kind === 'AI',
    },
  });
  await audit(actor, 'approval.requested', { type: 'AdApprovalRequest', id: row.id, brandId: input.brandId }, { kind: input.kind, subjectId: input.subjectId, configVersion: input.configVersion });
  return row;
}

/** Marks open requests for a subject as no longer valid (its settings changed). */
export async function supersedeApprovals(subjectId: string, reason: string, tx: Prisma.TransactionClient | typeof prisma = prisma) {
  await tx.adApprovalRequest.updateMany({
    where: { subjectId, status: 'PENDING' },
    data: { status: 'SUPERSEDED', decisionNote: reason, decidedAt: new Date() },
  });
}

async function requestFor(actor: AdActor, id: string) {
  const row = await prisma.adApprovalRequest.findUnique({ where: { id } });
  if (!row || row.accountId !== actor.accountId) throw new AdAccessError();
  if (row.brandId) await brandFor(actor, row.brandId);
  else if (!seesAllBrands(actor)) throw new AdAccessError();
  return row;
}

export async function listApprovals(actor: AdActor, opts: { status?: string; brandId?: string } = {}) {
  const brands = opts.brandId ? [await brandFor(actor, opts.brandId)] : await visibleBrands(actor);
  return prisma.adApprovalRequest.findMany({
    where: {
      accountId: actor.accountId,
      ...(opts.status ? { status: opts.status } : {}),
      OR: [{ brandId: { in: brands.map((b) => b.id) } }, ...(seesAllBrands(actor) && !opts.brandId ? [{ brandId: null }] : [])],
    },
    orderBy: { createdAt: 'desc' },
    take: 100,
  });
}

export async function decideApproval(actor: AdActor, id: string, decision: 'APPROVED' | 'REJECTED', note?: string) {
  const request = await requestFor(actor, id);
  assertCan(actor, PERMISSION_FOR[request.kind as ApprovalKind] ?? 'campaigns.approve');
  if (actor.kind !== 'USER') throw new AdAccessError('Only a person can approve or reject.');
  if (request.status !== 'PENDING') throw new AdRuleError(`This request is already ${request.status.toLowerCase()}.`);
  if (decision === 'REJECTED' && !note?.trim()) throw new AdRuleError('Say why it is rejected, so it can be fixed.');

  if (decision === 'APPROVED' && request.requestedBy === actor.id) {
    const settings = await prisma.adSettings.findUnique({ where: { accountId: actor.accountId } });
    if (!settings?.allowSelfApproval) {
      throw new AdRuleError('You prepared this, so someone else has to approve it. (A one-person team can allow self-approval in Advertising Settings.)');
    }
  }

  // Still the same settings as when it was asked? Checked before the
  // transaction so the "superseded" mark is kept when it fails.
  if (request.kind === 'CAMPAIGN_LAUNCH') {
    const campaign = await prisma.adCampaign.findUnique({ where: { id: request.subjectId }, include: { creative: true } });
    if (!campaign || campaign.configHash !== request.configHash || campaign.configHash !== campaignHashOf(campaign)) {
      await supersedeApprovals(request.subjectId, 'The campaign changed after this was asked.');
      throw new AdRuleError('The campaign changed after it was sent for approval. It has to be sent again.');
    }
    if (decision === 'APPROVED') {
      const room = await campaignRoom(campaign.brandId, campaign.platform, campaign.budgetPeriod, campaign.currency, campaign.id);
      if (!room.ok) throw new AdRuleError(room.reason);
      if (campaign.totalBudgetCents > room.remaining) throw new AdRuleError(`Only ${(room.remaining / 100).toFixed(2)} ${campaign.currency} of the approved budget is left; this campaign needs ${(campaign.totalBudgetCents / 100).toFixed(2)}.`);
    }
  }

  return prisma.$transaction(async (tx) => {
    if (request.kind === 'CAMPAIGN_LAUNCH') {
      // Re-read inside the transaction: nothing may have slipped in between.
      const campaign = await tx.adCampaign.findUnique({ where: { id: request.subjectId } });
      if (!campaign || campaign.configHash !== request.configHash) throw new AdRuleError('The campaign changed while this was being decided. Try again.');
      await tx.adCampaign.update({
        where: { id: campaign.id },
        data:
          decision === 'APPROVED'
            ? { status: 'APPROVED', approvedHash: request.configHash, approvedVersion: request.configVersion }
            : { status: 'REJECTED', approvedHash: null, approvedVersion: null },
      });
    } else if (request.kind === 'BUDGET' && decision === 'APPROVED') {
      await applyApprovedBudget(request.subjectId, request.configHash, tx, actor.id);
    } else if (request.kind === 'RECOMMENDATION') {
      await tx.adRecommendation.update({ where: { id: request.subjectId }, data: { status: decision === 'APPROVED' ? 'ACCEPTED' : 'REJECTED' } });
    }

    const updated = await tx.adApprovalRequest.update({
      where: { id },
      data: { status: decision, decidedBy: actor.id, decisionNote: note?.trim() || null, decidedAt: new Date() },
    });
    await audit(actor, decision === 'APPROVED' ? 'approval.approved' : 'approval.rejected', { type: 'AdApprovalRequest', id, brandId: request.brandId }, { kind: request.kind, subjectId: request.subjectId, configVersion: request.configVersion, note: note ?? null }, tx);
    return updated;
  });
}
