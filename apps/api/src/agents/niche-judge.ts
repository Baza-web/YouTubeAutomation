import type { Audience } from '@baza/shared';
import { prisma } from '../prisma/client.js';
import { canReadVideo, extractPreviewFrames } from '../render/drive-frame-extractor.js';
import { buildNicheScreener, type NicheScreenResult, type NicheScreener } from './niche-screener.js';
import { loadOwnerDecisions, parseClipTaste, type ClipTaste, type OwnerDecision } from './clip-taste.js';

/**
 * Everything the niche agent needs to know about one brand before it looks
 * at a clip: the niche as the owner wrote it, what the brand posts about,
 * and — most important — how this owner has ruled before. A clip the owner
 * brought in after it was set aside, or removed as off-niche after it was
 * loaded, becomes an example shown with every later clip. So do the
 * owner's plain approvals and rejects on the review list, and the short
 * note the agent keeps on what this brand uses (clip-taste.ts).
 */
export interface NicheContext {
  brandId: string;
  brandName: string;
  niche: string;
  audience: Audience;
  contentPillars: string[];
  ownerSaidBelongs: string[];
  ownerSaidNot: string[];
  /** The owner's latest approvals and rejects on the review list (clip-taste.ts). */
  ownerApproved: OwnerDecision[];
  ownerRejected: OwnerDecision[];
  /** What the agent has learned from all of this owner's decisions so far, or null before there are enough. */
  taste: ClipTaste | null;
}

const EXAMPLES_PER_SIDE = 6;

export async function loadNicheContext(brandId: string): Promise<NicheContext | null> {
  const [brand, moodboard, broughtIn, removed, decisions] = await Promise.all([
    prisma.brand.findUnique({ where: { id: brandId }, select: { name: true, niche: true, audience: true, clipTaste: true } }),
    prisma.moodboard.findUnique({ where: { brandId }, select: { contentPillars: true } }),
    prisma.driveSourceClip.findMany({
      where: { brandId, forceInclude: true, nicheSees: { not: null } },
      orderBy: { nicheCheckedAt: 'desc' },
      take: EXAMPLES_PER_SIDE,
      select: { nicheSees: true },
    }),
    prisma.driveSourceClip.findMany({
      where: { brandId, ownerSaidNo: true, nicheSees: { not: null } },
      orderBy: { usedAt: 'desc' },
      take: EXAMPLES_PER_SIDE,
      select: { nicheSees: true },
    }),
    // Learning is extra: if it cannot be read, the agent still judges on the niche.
    loadOwnerDecisions(brandId).catch(() => null),
  ]);
  if (!brand) return null;
  let contentPillars: string[] = [];
  try {
    const parsed = moodboard ? (JSON.parse(moodboard.contentPillars) as unknown) : [];
    if (Array.isArray(parsed)) contentPillars = parsed.filter((entry): entry is string => typeof entry === 'string').slice(0, 8);
  } catch {
    contentPillars = [];
  }
  return {
    brandId,
    brandName: brand.name,
    niche: brand.niche,
    audience: brand.audience as Audience,
    contentPillars,
    ownerSaidBelongs: broughtIn.map((clip) => clip.nicheSees!).filter(Boolean),
    ownerSaidNot: removed.map((clip) => clip.nicheSees!).filter(Boolean),
    ownerApproved: decisions?.approved ?? [],
    ownerRejected: decisions?.rejected ?? [],
    taste: parseClipTaste(brand.clipTaste),
  };
}

/** Stills the agent looks at: a few, small — enough to tell what a clip is about at a fraction of the cost of full frames. */
const SCREEN_FRAMES = 4;
const SCREEN_FRAME_WIDTH = 512;

/** The agent's ruling on one clip, given its bytes. */
export async function judgeClip(
  context: NicheContext,
  fileName: string,
  bytes: Buffer,
  screener: NicheScreener = buildNicheScreener(),
): Promise<NicheScreenResult> {
  const frames = await extractPreviewFrames(bytes, SCREEN_FRAMES, { width: SCREEN_FRAME_WIDTH }).catch(() => [] as Buffer[]);
  // No stills because this machine cannot open video at all is not a
  // finding about the clip: it has not been looked at, and is tried again.
  if (frames.length === 0 && !(await canReadVideo())) {
    return { verdict: 'UNSURE', sees: '', reason: 'The niche agent could not open video on the server just now.', model: '', failed: true };
  }
  try {
    return await screener.screen({
      brandName: context.brandName,
      niche: context.niche,
      audience: context.audience,
      contentPillars: context.contentPillars,
      fileName,
      frames,
      ownerSaidBelongs: context.ownerSaidBelongs,
      ownerSaidNot: context.ownerSaidNot,
      ownerApproved: context.ownerApproved,
      ownerRejected: context.ownerRejected,
      taste: context.taste,
    });
  } catch (err) {
    console.error('[niche-judge] screener threw', context.brandName, fileName, err);
    return { verdict: 'UNSURE', sees: '', reason: 'The niche agent could not get an answer for this clip just now.', model: '', failed: true };
  }
}
