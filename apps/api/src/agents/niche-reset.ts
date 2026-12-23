import { prisma } from '../prisma/client.js';
import { noteAgentRun } from './agent-run.js';

/**
 * Every ruling the niche agent stores — "matches", "set aside", a flag on a
 * waiting clip, the owner's own examples — is an answer to one question:
 * does this clip belong to THIS niche? Change the niche and every one of
 * those answers is about a question nobody is asking any more. Seen live
 * (2026-12-09): a brand was switched from lifestyle vlogs to gemstones, and
 * its gemstone clips stayed on the "Not on topic" list — and stayed flagged
 * on the review list — because they had been judged against the old niche.
 *
 * So the brand remembers which niche its rulings were made for
 * (Brand.nicheScreenedFor). Whenever that differs from the niche it has
 * now, everything is wiped and judged again from scratch:
 *  - clips set aside (by the agent or by the owner) go back in line;
 *  - queued clips lose their verdict;
 *  - the owner's past examples, and what the agent had learned from past
 *    approvals and rejects, are forgotten (they were about the old niche);
 *  - clips waiting for approval are un-checked, so the agent looks at them
 *    again and flags what no longer fits. They stay on the list — taking a
 *    clip off it is still only ever the owner's press.
 *
 * Called when the niche is saved (so the page is right straight away) and
 * at the start of every agent round and every pull (so a niche changed any
 * other way is still caught before a clip is loaded). Returns whether a
 * wipe happened.
 */
export async function ensureRulingsMatchNiche(brandId: string): Promise<boolean> {
  const brand = await prisma.brand.findUnique({ where: { id: brandId }, select: { niche: true, nicheScreenedFor: true, contentMode: true } });
  if (!brand || brand.nicheScreenedFor === brand.niche) return false;

  const cleared = { nicheVerdict: null, nicheSees: null, nicheCheckedAt: null, nicheModel: null, screeningSince: null, ownerSaidNo: false };
  const [backInLine, unjudged, , recheck] = await prisma.$transaction([
    prisma.driveSourceClip.updateMany({
      where: { brandId, status: 'OFF_TOPIC' },
      data: { ...cleared, status: 'QUEUED', usedAt: null, skipReason: null, forceInclude: false },
    }),
    prisma.driveSourceClip.updateMany({ where: { brandId, status: 'QUEUED', nicheVerdict: { not: null } }, data: cleared }),
    prisma.driveSourceClip.updateMany({
      where: { brandId, status: { in: ['USED', 'REJECTED', 'SHUFFLED'] }, OR: [{ nicheCheckedAt: { not: null } }, { ownerSaidNo: true }, { nicheSees: { not: null } }] },
      data: cleared,
    }),
    prisma.contentItem.updateMany({
      where: { brandId, status: 'PENDING_APPROVAL', nicheCheckedAt: { not: null }, OR: [{ nicheVerdict: null }, { nicheVerdict: { not: 'PRIORITY' } }] },
      data: { nicheVerdict: null, nicheNote: null, nicheCheckedAt: null },
    }),
    prisma.brand.update({
      where: { id: brandId },
      data: {
        nicheScreenedFor: brand.niche,
        // What the agent had learned from the owner's approvals and rejects
        // (clip-taste.ts) was learned about the old niche: forgotten, and
        // only decisions made from now on count. A brand seen for the first
        // time keeps its history — its niche has not changed.
        ...(brand.nicheScreenedFor !== null ? { clipTaste: null, clipTasteAt: null, clipTasteDecisions: 0, clipTasteSince: new Date() } : {}),
      },
    }),
  ]);

  const touched = backInLine.count + unjudged.count + recheck.count;
  // A brand seen for the first time has nothing to wipe — nothing to say.
  if (touched > 0 && brand.contentMode === 'DRIVE_LIBRARY') {
    const parts = [`The niche is now "${brand.niche}". Earlier rulings were made for a different niche, so they have all been cleared.`];
    if (backInLine.count > 0) parts.push(`${backInLine.count} clip${backInLine.count === 1 ? '' : 's'} that had been set aside ${backInLine.count === 1 ? 'is' : 'are'} back in line to be looked at again.`);
    if (recheck.count > 0) parts.push(`The ${recheck.count} waiting clip${recheck.count === 1 ? '' : 's'} will be checked again.`);
    await noteAgentRun(brandId, 'NICHE', parts.join(' '));
  }
  return touched > 0;
}
