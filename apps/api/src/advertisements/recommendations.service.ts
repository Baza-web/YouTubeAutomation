import { Prisma } from '@prisma/client';
import { prisma } from '../prisma/client.js';
import { AdAccessError, AdRuleError, assertCan, brandFor, brandScope, type AdActor } from './access.js';
import { audit } from './audit.js';
import { requestApproval } from './approvals.service.js';
import { fingerprint } from './util.js';

/**
 * AI recommendations. A recommendation is advice only: it never changes a
 * campaign, a budget or an approval. It must point at real records of the
 * same brand as its evidence (a campaign, recorded spend, a lead, a post
 * check); one that cannot is refused, so nothing is made up. Each goes to
 * the approval centre, where a person accepts or rejects it.
 */

export type EvidenceRef = { type: 'campaign' | 'spend' | 'lead' | 'post' | 'creative' | 'budget'; id: string; note?: string };

export interface RecommendationInput {
  campaignId?: string | null;
  platform?: string | null;
  issue: string;
  evidence: EvidenceRef[];
  action: string;
  objective?: string | null;
  confidence: 'LOW' | 'MEDIUM' | 'HIGH';
  risks?: string | null;
}

async function evidenceBelongs(brandId: string, ref: EvidenceRef): Promise<boolean> {
  switch (ref.type) {
    case 'campaign':
      return (await prisma.adCampaign.findUnique({ where: { id: ref.id }, select: { brandId: true } }))?.brandId === brandId;
    case 'spend':
      return (await prisma.adSpendRecord.findUnique({ where: { id: ref.id }, select: { brandId: true } }))?.brandId === brandId;
    case 'lead':
      return (await prisma.adLead.findUnique({ where: { id: ref.id }, select: { brandId: true } }))?.brandId === brandId;
    case 'post':
      return (await prisma.adPostResolution.findUnique({ where: { id: ref.id }, select: { brandId: true } }))?.brandId === brandId;
    case 'creative':
      return (await prisma.adCreative.findUnique({ where: { id: ref.id }, select: { brandId: true } }))?.brandId === brandId;
    case 'budget':
      return (await prisma.adBudget.findUnique({ where: { id: ref.id }, select: { brandId: true } }))?.brandId === brandId;
    default:
      return false;
  }
}

export async function createRecommendation(actor: AdActor, brandId: string, input: RecommendationInput) {
  await brandFor(actor, brandId, 'ai.recommend');
  if (!input.issue?.trim() || !input.action?.trim()) throw new AdRuleError('A recommendation needs the issue and the suggested action.');
  if (!['LOW', 'MEDIUM', 'HIGH'].includes(input.confidence)) throw new AdRuleError('Confidence is LOW, MEDIUM or HIGH.');
  if (!Array.isArray(input.evidence) || input.evidence.length === 0) {
    throw new AdRuleError('A recommendation must point at real records (campaigns, recorded spend, leads, posts). None were given, so it was not saved.');
  }
  for (const ref of input.evidence) {
    if (!(await evidenceBelongs(brandId, ref))) throw new AdRuleError(`Evidence ${ref.type} ${ref.id} is not a record of this brand. Nothing was saved.`);
  }
  if (input.campaignId) {
    const c = await prisma.adCampaign.findUnique({ where: { id: input.campaignId } });
    if (!c || c.brandId !== brandId) throw new AdAccessError();
  }
  const row = await prisma.adRecommendation.create({
    data: {
      brandId,
      campaignId: input.campaignId ?? null,
      platform: input.platform ?? null,
      issue: input.issue.trim(),
      evidence: input.evidence as unknown as Prisma.InputJsonValue,
      action: input.action.trim(),
      objective: input.objective?.trim() || null,
      confidence: input.confidence,
      risks: input.risks?.trim() || null,
      requiresApproval: true,
      status: 'UNDER_REVIEW',
      createdBy: actor.id,
    },
  });
  await requestApproval(actor, {
    brandId,
    kind: 'RECOMMENDATION',
    subjectId: row.id,
    configVersion: 1,
    configHash: fingerprint({ issue: row.issue, action: row.action, evidence: input.evidence }),
    snapshot: { issue: row.issue, action: row.action, objective: row.objective, confidence: row.confidence, risks: row.risks, evidence: input.evidence, byAi: actor.kind === 'AI' },
  });
  await audit(actor, 'recommendation.created', { type: 'AdRecommendation', id: row.id, brandId }, { confidence: row.confidence, evidence: input.evidence.length });
  return row;
}

export async function listRecommendations(actor: AdActor, brandId?: string) {
  assertCan(actor, 'view');
  const scope = brandId ? { brandId: (await brandFor(actor, brandId)).id } : await brandScope(actor);
  return prisma.adRecommendation.findMany({ where: scope, orderBy: { createdAt: 'desc' }, take: 100 });
}
