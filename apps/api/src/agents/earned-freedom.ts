import type { Audience, Platform } from '@baza/shared';
import { prisma } from '../prisma/client.js';
import { buildAgentPipelineForBrand } from '../bootstrap.js';
import { bestTimeService } from '../schedule/best-time.service.js';
import { logActivity } from '../activity/activity-log.service.js';
import { noteAgentRun } from './agent-run.js';

/**
 * Earned freedom. Every agent starts by asking: a video waits for the
 * owner's approval. Only when the owner has switched this on for a brand
 * (Brand.earnedFreedom) AND the brand's track record earns it does the
 * manager agent approve videos by itself, and then only with rails:
 *
 *  - The owner has approved at least FREEDOM.minOwnerApprovals videos on
 *    this brand, and rejected at most FREEDOM.maxRejectShare of their last
 *    FREEDOM.window decisions.
 *  - At most FREEDOM.perDay agent approval a day per brand, only Human
 *    Studio videos that are not made for children and whose reach check
 *    scored FREEDOM.minReach or more.
 *  - It never posts straight away: the time it picks is at least
 *    FREEDOM.stopWindowHours ahead, in a best hour, and the owner can
 *    withdraw it from the card until then.
 *  - If the owner withdraws or rejects anything the agent approved, the
 *    brand drops back to asking for FREEDOM.coolOffDays days.
 *
 * Approvals go through the same ApprovalService as the owner's, recorded
 * as decidedBy "AGENT:manager" with the reason, so every one is audited.
 */

export const FREEDOM = {
  minOwnerApprovals: 10,
  window: 20,
  maxRejectShare: 0.2,
  perDay: 1,
  stopWindowHours: 12,
  minReach: 7,
  coolOffDays: 14,
} as const;

export const AGENT_DECIDER = 'AGENT:manager';
export type TrustLevel = 'ASKS' | 'ACTS';

export interface DecisionRow {
  decision: string;
  decidedBy: string;
  decidedAt: Date;
}

/** What the track record has earned, with the reason in plain words. Pure. */
export function trustFrom(decisions: DecisionRow[], stoppedAt: Date[], now: Date): { level: TrustLevel; note: string } {
  const owner = decisions.filter((row) => !row.decidedBy.startsWith('AGENT')).sort((a, b) => b.decidedAt.getTime() - a.decidedAt.getTime());
  const approvals = owner.filter((row) => row.decision === 'APPROVED').length;
  const recentStop = stoppedAt.find((at) => now.getTime() - at.getTime() < FREEDOM.coolOffDays * 86_400_000);
  if (recentStop) {
    const back = new Date(recentStop.getTime() + FREEDOM.coolOffDays * 86_400_000);
    return { level: 'ASKS', note: `You stopped a video the agent approved, so it asks you first again until ${back.toISOString().slice(0, 10)}.` };
  }
  if (approvals < FREEDOM.minOwnerApprovals) {
    return { level: 'ASKS', note: `Learning your taste: ${approvals} of ${FREEDOM.minOwnerApprovals} approvals needed before it may approve on its own.` };
  }
  const last = owner.slice(0, FREEDOM.window);
  const rejects = last.filter((row) => row.decision === 'REJECTED').length;
  const share = last.length ? rejects / last.length : 1;
  if (share > FREEDOM.maxRejectShare) {
    return {
      level: 'ASKS',
      note: `You rejected ${rejects} of your last ${last.length} decisions; it needs ${Math.round(FREEDOM.maxRejectShare * 100)}% or fewer before it may approve on its own.`,
    };
  }
  return {
    level: 'ACTS',
    note: `Earned: ${approvals} approvals and only ${rejects} rejects in your last ${last.length} decisions. It may approve ${FREEDOM.perDay} strong video a day, posting at least ${FREEDOM.stopWindowHours} hours later so you can stop it.`,
  };
}

export function reachScore(stored: string | null | undefined): number | null {
  if (!stored) return null;
  try {
    const score = Number((JSON.parse(stored) as { score?: unknown }).score);
    return Number.isFinite(score) ? score : null;
  } catch {
    return null;
  }
}

async function trackRecord(brandId: string, now: Date) {
  const [decisions, agentApproved] = await Promise.all([
    prisma.approvalDecision.findMany({
      where: { contentItem: { brandId } },
      orderBy: { decidedAt: 'desc' },
      take: 200,
      select: { decision: true, decidedBy: true, decidedAt: true },
    }),
    prisma.approvalDecision.findMany({
      where: { contentItem: { brandId }, decidedBy: AGENT_DECIDER, decision: 'APPROVED', decidedAt: { gte: new Date(now.getTime() - FREEDOM.coolOffDays * 86_400_000) } },
      select: { decidedAt: true, contentItem: { select: { status: true, updatedAt: true } } },
    }),
  ]);
  // A stop: something the agent approved went back for review, or was rejected.
  const stoppedAt = agentApproved
    .filter((row) => row.contentItem.status === 'PENDING_APPROVAL' || row.contentItem.status === 'REJECTED')
    .map((row) => row.contentItem.updatedAt);
  return { decisions, stoppedAt };
}

export interface FreedomPass {
  brand: string;
  level: TrustLevel;
  approved: string | null;
  note: string;
}

export async function freedomPassForBrand(brandId: string, now = new Date()): Promise<FreedomPass> {
  const brand = await prisma.brand.findUniqueOrThrow({
    where: { id: brandId },
    select: {
      id: true,
      slug: true,
      niche: true,
      audience: true,
      renderStyle: true,
      useAiBackground: true,
      driveFolderId: true,
      enabledPlatforms: true,
      contentMode: true,
      earnedFreedom: true,
      trustLevel: true,
      trustNote: true,
      audienceTimeZone: true,
      minPostGapHours: true,
      maxPostsPerDay: true,
    },
  });
  const { decisions, stoppedAt } = await trackRecord(brand.id, now);
  const trust = trustFrom(decisions, stoppedAt, now);
  if (trust.level !== brand.trustLevel || trust.note !== brand.trustNote) {
    await prisma.brand.update({ where: { id: brand.id }, data: { trustLevel: trust.level, trustNote: trust.note, trustAt: now } });
    if (trust.level !== brand.trustLevel) await noteAgentRun(brand.id, 'MANAGER', `Earned freedom: ${trust.note}`, now);
  }
  const pass: FreedomPass = { brand: brand.slug, level: trust.level, approved: null, note: trust.note };
  if (!brand.earnedFreedom || brand.contentMode !== 'DRIVE_LIBRARY' || trust.level !== 'ACTS') return pass;

  const today = await prisma.approvalDecision.count({
    where: { contentItem: { brandId: brand.id }, decidedBy: AGENT_DECIDER, decidedAt: { gte: new Date(now.getTime() - 86_400_000) } },
  });
  if (today >= FREEDOM.perDay) return { ...pass, note: 'Already approved one today.' };

  const waiting = await prisma.contentItem.findMany({
    where: { brandId: brand.id, status: 'PENDING_APPROVAL', copyOfId: null, assetPath: { not: null }, madeForKids: false, reachCheck: { not: null },
      // Nobody checked these against the niche, and others may add to the folder: a person always decides.
      OR: [{ nicheVerdict: null }, { nicheVerdict: { not: 'PRIORITY' } }] },
    orderBy: { createdAt: 'asc' },
    take: 30,
    select: { id: true, topic: true, platform: true, reachCheck: true },
  });
  const pick = waiting
    .map((item) => ({ ...item, score: reachScore(item.reachCheck) ?? 0 }))
    .filter((item) => item.score >= FREEDOM.minReach)
    .sort((a, b) => b.score - a.score)[0];
  if (!pick) return { ...pass, note: `Nothing waiting scored ${FREEDOM.minReach}/10 or more on the reach check.` };

  const platform = pick.platform as Platform;
  const earliest = new Date(now.getTime() + FREEDOM.stopWindowHours * 3_600_000);
  const suggested = await bestTimeService
    .suggestTimes(
      { id: brand.id, audienceTimeZone: brand.audienceTimeZone, minPostGapHours: brand.minPostGapHours, maxPostsPerDay: brand.maxPostsPerDay, audience: brand.audience },
      [platform],
      earliest,
    )
    .catch(() => ({}) as Partial<Record<Platform, Date>>);
  const when = suggested[platform] && suggested[platform]!.getTime() >= earliest.getTime() ? suggested[platform]! : earliest;

  let enabled: Platform[] = [];
  try {
    enabled = JSON.parse(brand.enabledPlatforms) as Platform[];
  } catch {
    enabled = [];
  }
  const { approval } = await buildAgentPipelineForBrand({
    id: brand.id,
    slug: brand.slug,
    niche: brand.niche,
    audience: brand.audience as Audience,
    renderStyle: brand.renderStyle,
    useAiBackground: brand.useAiBackground,
    driveFolderId: brand.driveFolderId,
    enabledPlatforms: enabled,
  });
  const reason = `Earned freedom: reach check ${pick.score}/10. ${trust.note}`;
  await approval.decide(pick.id, 'APPROVED', AGENT_DECIDER, reason, when);
  await logActivity(pick.id, 'Manager', 'Approved on earned freedom', `Posts at ${when.toISOString()} unless you withdraw it before then.`);
  await noteAgentRun(brand.id, 'MANAGER', `Approved "${pick.topic.slice(0, 80)}" (reach ${pick.score}/10) to post at ${when.toISOString().slice(0, 16).replace('T', ' ')} UTC. Withdraw it from the card to stop it.`, now);
  return { ...pass, approved: pick.id, note: `Approved ${pick.id} for ${when.toISOString()}` };
}

/** Hourly: every brand's trust level; the opted-in Human Studio brands may act. */
export async function runFreedomPass(budgetMs: number, now = new Date()): Promise<FreedomPass[]> {
  const started = Date.now();
  const brands = await prisma.brand.findMany({ where: { contentMode: 'DRIVE_LIBRARY' }, select: { id: true } });
  const out: FreedomPass[] = [];
  for (const brand of brands) {
    if (Date.now() - started > budgetMs) break;
    out.push(
      await freedomPassForBrand(brand.id, now).catch((err) => {
        console.error('[earned-freedom]', brand.id, err);
        return { brand: brand.id, level: 'ASKS' as TrustLevel, approved: null, note: 'error' };
      }),
    );
  }
  return out;
}
