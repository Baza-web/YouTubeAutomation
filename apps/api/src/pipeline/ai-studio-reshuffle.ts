import type { Audience, Platform } from '@baza/shared';
import { prisma } from '../prisma/client.js';
import { DRIVE_PULL_LIMIT } from '../render/drive-source.js';
import { addSkippedTopics } from '../agents/idea-memory.js';
import type { MoodboardContext } from '../render/idea-generator.interface.js';

/** An AI Studio review list is filled up to the same 20 as a Human Studio one. */
export const AI_STUDIO_LIMIT = DRIVE_PULL_LIMIT;
/**
 * How long after a Reshuffle new videos keep being made by themselves. An
 * AI Studio video is written, voiced and edited from nothing — a minute or
 * two each — so a full set takes far longer than loading clips from Drive.
 */
export const AI_STUDIO_FILL_WINDOW_MS = 2 * 60 * 60_000;
/** Ideas written in one go when the brand has none left waiting to be made. */
const IDEAS_PER_BATCH = 4;
/** A render that has not finished after this long is taken to have died; the video may be picked up again. */
const RENDER_CLAIM_MS = 6 * 60_000;
/** One request writes ideas for a brand at a time; the hold lapses by itself if that request dies. */
const IDEA_HOLD_MS = 3 * 60_000;

export interface AiStudioReshuffleResult {
  /** Waiting videos taken off the review list. */
  removed: number;
  /** Waiting videos left where they were (already posted or scheduled somewhere). */
  kept: number;
  /** Set when nothing was done. */
  skipped?: 'not-ai-studio';
}

/**
 * The "Reshuffle" button on an AI Studio brand: the videos waiting for
 * approval are taken off the review list and new ones are made in their
 * place (fillAiStudio).
 *
 * A reshuffle is not a reject, so nothing is recorded as rejected. But
 * unlike a Human Studio clip, which goes back into the folder's rotation,
 * a made-up video has nowhere to go back to: it is removed, and its title
 * is remembered on the brand (skippedTopics) so the idea generator does
 * not write the same idea again.
 *
 * Only a video that is purely waiting is removed. One that is also live or
 * scheduled on another social, or that has ever been sent to a platform,
 * stays on the list.
 */
export async function reshuffleAiStudio(brand: { id: string; contentMode: string }, now = new Date()): Promise<AiStudioReshuffleResult> {
  if (brand.contentMode !== 'AUTOMATED') return { removed: 0, kept: 0, skipped: 'not-ai-studio' };

  // The same 20 the review list shows (brand-engine.tsx: newest first).
  const waiting = await prisma.contentItem.findMany({
    where: { brandId: brand.id, status: 'PENDING_APPROVAL' },
    orderBy: { createdAt: 'desc' },
    take: AI_STUDIO_LIMIT,
    select: { id: true, topic: true, copyOfId: true, _count: { select: { publishLogs: true } } },
  });
  const ids = waiting.map((item) => item.id);
  const copies = ids.length
    ? await prisma.contentItem.findMany({ where: { brandId: brand.id, copyOfId: { in: ids } }, select: { copyOfId: true } })
    : [];
  const hasCopies = new Set(copies.map((copy) => copy.copyOfId));
  const removable = waiting.filter((item) => !item.copyOfId && !hasCopies.has(item.id) && item._count.publishLogs === 0);

  const removed = await prisma.$transaction(async (tx) => {
    // Re-read inside the transaction: a video approved a moment ago stays.
    const still = await tx.contentItem.findMany({
      where: { id: { in: removable.map((item) => item.id) }, brandId: brand.id, status: 'PENDING_APPROVAL' },
      select: { id: true, topic: true },
    });
    const goingIds = still.map((item) => item.id);
    const current = await tx.brand.findUnique({ where: { id: brand.id }, select: { skippedTopics: true } });
    if (goingIds.length > 0) {
      await tx.activityLogEntry.deleteMany({ where: { contentItemId: { in: goingIds } } });
      await tx.approvalDecision.deleteMany({ where: { contentItemId: { in: goingIds } } });
      await tx.contentItem.deleteMany({ where: { id: { in: goingIds }, brandId: brand.id, status: 'PENDING_APPROVAL' } });
    }
    await tx.brand.update({
      where: { id: brand.id },
      data: {
        reshuffledAt: now,
        reshuffleFillUntil: new Date(now.getTime() + AI_STUDIO_FILL_WINDOW_MS),
        ...(goingIds.length > 0 ? { skippedTopics: addSkippedTopics(current?.skippedTopics, still.map((item) => item.topic)) } : {}),
      },
    });
    return goingIds.length;
  });

  return { removed, kept: waiting.length - removed };
}

/** The two things a fill step needs from a brand's pipeline (ContentPipelineService has both). */
export interface AiStudioMaker {
  brainstorm(context: MoodboardContext, count: number): Promise<unknown[]>;
  renderAndSubmit(contentItemId: string): Promise<unknown>;
}

export interface AiStudioFillResult {
  /** `full`: the review list has its 20. `working`: there is more to do — call again. */
  state: 'full' | 'working';
  /** Videos finished and put on the review list by this call (0 or 1). */
  made: number;
  /** New ideas written by this call. */
  ideas: number;
  /** A video this call tried to make and could not. */
  failed: number;
  /** Videos on the review list when this call ended. */
  waiting: number;
}

export interface AiStudioFillBrand {
  id: string;
  slug: string;
  niche: string;
  audience: string;
  contentMode: string;
  enabledPlatforms: string;
}

/**
 * One step toward a full review list on an AI Studio brand: makes the next
 * video from the brand's written ideas (oldest first), or, when there are
 * no written ideas left, writes a few more. One video per call, because
 * each is a real render; the caller (the open brand page, and a job every
 * few minutes) calls again until the list is full.
 *
 * Safe to call from two places at once: a video is claimed before it is
 * rendered, and only one request writes ideas for a brand at a time.
 * Nothing here approves or posts anything — every video it makes waits for
 * the owner on the review list like any other.
 */
export async function fillAiStudio(brand: AiStudioFillBrand, maker: AiStudioMaker, now = new Date()): Promise<AiStudioFillResult> {
  const countWaiting = () => prisma.contentItem.count({ where: { brandId: brand.id, status: 'PENDING_APPROVAL' } });
  let waiting = await countWaiting();
  if (brand.contentMode !== 'AUTOMATED' || waiting >= AI_STUDIO_LIMIT) return { state: 'full', made: 0, ideas: 0, failed: 0, waiting };

  // 1. A written idea nobody is rendering right now: make it.
  const stale = new Date(now.getTime() - RENDER_CLAIM_MS);
  const free = { OR: [{ renderClaimedAt: null }, { renderClaimedAt: { lt: stale } }] };
  const candidates = await prisma.contentItem.findMany({
    where: { brandId: brand.id, status: 'SCRIPT_READY', ...free },
    orderBy: { createdAt: 'asc' },
    take: 4,
    select: { id: true },
  });
  for (const candidate of candidates) {
    const claimed = await prisma.contentItem.updateMany({
      where: { id: candidate.id, brandId: brand.id, status: 'SCRIPT_READY', ...free },
      data: { renderClaimedAt: now },
    });
    if (claimed.count !== 1) continue; // another request got there first
    try {
      await maker.renderAndSubmit(candidate.id);
      waiting = await countWaiting();
      return { state: waiting >= AI_STUDIO_LIMIT ? 'full' : 'working', made: 1, ideas: 0, failed: 0, waiting };
    } catch (err) {
      // The claim is left in place, so this video is not retried at once —
      // the next call moves on to the next idea.
      console.error('[ai-studio-fill] could not make a video', brand.slug, candidate.id, err);
      return { state: 'working', made: 0, ideas: 0, failed: 1, waiting };
    }
  }

  // 2. No written idea is free. Ones being rendered elsewhere count toward
  //    the 20; only write more when even those would not fill the list.
  const beingMade = await prisma.contentItem.count({ where: { brandId: brand.id, status: 'SCRIPT_READY' } });
  const need = AI_STUDIO_LIMIT - waiting - beingMade;
  if (need <= 0) return { state: 'working', made: 0, ideas: 0, failed: 0, waiting };

  const hold = await prisma.brand.updateMany({
    where: { id: brand.id, OR: [{ fillBusyUntil: null }, { fillBusyUntil: { lt: now } }] },
    data: { fillBusyUntil: new Date(now.getTime() + IDEA_HOLD_MS) },
  });
  if (hold.count !== 1) return { state: 'working', made: 0, ideas: 0, failed: 0, waiting }; // another request is writing ideas

  try {
    const moodboard = await prisma.moodboard.findUnique({ where: { brandId: brand.id } });
    const list = (stored: string | null | undefined) => {
      try {
        return stored ? (JSON.parse(stored) as string[]) : [];
      } catch {
        return [];
      }
    };
    const context: MoodboardContext = {
      niche: brand.niche,
      audience: brand.audience as Audience,
      enabledPlatforms: JSON.parse(brand.enabledPlatforms) as Platform[],
      toneNotes: moodboard?.toneNotes ?? null,
      contentPillars: list(moodboard?.contentPillars),
      competitorLinks: list(moodboard?.competitorLinks),
    };
    const created = await maker.brainstorm(context, Math.min(need, IDEAS_PER_BATCH));
    return { state: 'working', made: 0, ideas: created.length, failed: created.length === 0 ? 1 : 0, waiting };
  } catch (err) {
    console.error('[ai-studio-fill] could not write new ideas', brand.slug, err);
    return { state: 'working', made: 0, ideas: 0, failed: 1, waiting };
  } finally {
    await prisma.brand.updateMany({ where: { id: brand.id }, data: { fillBusyUntil: null } }).catch(() => undefined);
  }
}
