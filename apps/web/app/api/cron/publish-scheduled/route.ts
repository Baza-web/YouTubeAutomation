import { NextResponse, type NextRequest } from 'next/server';
import { prisma, brandService, buildAgentPipelineForBrand, bestTimeService, logActivity, alertScheduledPost } from '@baza/api';
import type { Platform } from '@baza/shared';
import { readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Just a publish per due item (upload to the brand's connected account) —
// no AI calls, no ffmpeg — so this can run often; see vercel.json. Each
// item is still a download + a hand-off of the whole video file, and
// several can be due at once, so it gets the same headroom as the brand
// page's manual Publish rather than 60s.
export const maxDuration = 800;

/**
 * A run that is stopped part-way (time limit, crash) leaves its videos
 * locked (ContentItem.publishClaimedAt). Older than this, the lock can only
 * be from such a run — longer than any run can last.
 */
const STALE_CLAIM_MS = 20 * 60 * 1000;
/** Don't start another video after this long into a run; it waits for the next run (every 5 minutes). */
const START_BUDGET_MS = 9 * 60 * 1000;
/** Videos posted at the same time (each is a download + upload; too many at once fills the disk). */
const CONCURRENCY = 2;

/** When publishes from the site switched from Private to Public (the owner's decision). */
const PUBLIC_SINCE = new Date('2026-12-06T03:30:00Z');

/**
 * The other half of scheduled publishing (see ApprovalService.decide and
 * the approval form's "Schedule publish for" field): an approver can pick
 * a future UTC time instead of clicking Publish themselves, and this cron
 * is what actually fires it once that time has passed. Items with no
 * scheduledFor are untouched — they still wait for a manual Publish click,
 * exactly as before this feature existed.
 *
 * Same CRON_SECRET guard as the other cron routes.
 */
export async function GET(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    return NextResponse.json({ error: 'CRON_SECRET is not set — refusing to run unauthenticated.' }, { status: 503 });
  }
  if (request.headers.get('authorization') !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  // Before anything goes out: the timing agent places any scheduled video
  // it has not looked at yet (normally done the moment it is approved —
  // this catches the rest). It only moves videos that are still in the
  // future, so nothing that is due right now is held back by it.
  let retimed = 0;
  try {
    retimed = (await bestTimeService.optimizeAll()).length;
  } catch (err) {
    console.error('[publish-scheduled] timing agent failed', err);
  }

  const startedAt = Date.now();

  // A run that was cut off never got to delete its downloaded video, and
  // the next run on the same machine then ran out of disk ("ENOSPC").
  // Anything of ours left in the temp folder for over 30 minutes is from
  // such a run (no run lasts that long).
  await clearLeftoverTempFiles();

  // A run that was cut off while posting: the platform may well have the
  // post already, so it is never sent again by itself. The owner is told to
  // check, and can use "Try publishing again" (which skips anything recorded
  // as sent).
  const stale = await prisma.contentItem.findMany({
    where: { status: 'APPROVED', publishClaimedAt: { lt: new Date(Date.now() - STALE_CLAIM_MS) } },
    select: { id: true, platform: true },
  });
  for (const item of stale) {
    const updated = await prisma.contentItem.updateMany({
      where: { id: item.id, status: 'APPROVED', publishClaimedAt: { lt: new Date(Date.now() - STALE_CLAIM_MS) } },
      data: { status: 'FAILED', publishClaimedAt: null },
    });
    if (updated.count > 0) {
      await logActivity(
        item.id,
        'Publishing',
        'Posting was cut off part-way',
        `It may already be on ${item.platform}. Check the account before pressing "Try publishing again", so it isn't posted twice.`,
      );
    }
  }

  const due = await prisma.contentItem.findMany({
    where: { status: 'APPROVED', scheduledFor: { lte: new Date() }, publishClaimedAt: null },
    orderBy: { scheduledFor: 'asc' },
  });

  const queue = [...due];
  const results: Array<Record<string, unknown>> = [];
  const worker = async () => {
    for (let item = queue.shift(); item; item = queue.shift()) {
      if (Date.now() - startedAt > START_BUDGET_MS) {
        results.push({ contentItemId: item.id, skipped: 'left for the next run' });
        continue;
      }
      // A few seconds early, in case the database clock runs a little behind ours.
      const triedAt = new Date(Date.now() - 5000);
      results.push(await publishOne(item));
      // Post alert agent: a note on the owner's bell for whatever went out.
      await alertScheduledPost(item.id, triedAt);
    }
  };
  const publishOne = async (item: (typeof due)[number]) => {
      try {
        const brand = await brandService.getById(item.brandId);
        const { pipeline } = await buildAgentPipelineForBrand({
          id: brand.id,
          slug: brand.slug,
          niche: brand.niche,
          audience: brand.audience as 'MADE_FOR_KIDS' | 'GENERAL',
          renderStyle: brand.renderStyle,
          useAiBackground: brand.useAiBackground,
          driveFolderId: brand.driveFolderId,
          enabledPlatforms: JSON.parse(brand.enabledPlatforms) as Platform[],
        });
        // Public, same as a manual Publish (see publishContent in
        // actions.ts) — except for an item approved before Public became the
        // rule. That approval was given when a scheduled publish uploaded as
        // Private, and nobody is pressing a button now to say otherwise, so
        // it keeps the visibility it was approved under.
        const approval = await prisma.approvalDecision.findFirst({
          where: { contentItemId: item.id, decision: 'APPROVED' },
          orderBy: { decidedAt: 'desc' },
        });
        const visibility = approval && approval.decidedAt >= PUBLIC_SINCE ? 'public' : 'private';
        const published = await pipeline.publish(item.id, { visibility });
        return { contentItemId: item.id, brand: brand.slug, publishedUrl: published.publishedUrl };
      } catch (err) {
        return { contentItemId: item.id, error: err instanceof Error ? err.message : String(err) };
      }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  return NextResponse.json({ ranAt: new Date().toISOString(), retimed, staleCutOff: stale.length, results });
}

const LEFTOVER_PREFIXES = ['baza-publish-', 'baza-polish-', 'baza-frames-', 'baza-photo-', 'baza-cover-', 'clip-sound-'];
const LEFTOVER_AGE_MS = 30 * 60 * 1000;

async function clearLeftoverTempFiles(): Promise<void> {
  try {
    const dir = tmpdir();
    for (const name of await readdir(dir)) {
      if (!LEFTOVER_PREFIXES.some((prefix) => name.startsWith(prefix))) continue;
      const path = join(dir, name);
      const info = await stat(path).catch(() => null);
      if (info && Date.now() - info.mtimeMs > LEFTOVER_AGE_MS) {
        await rm(path, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  } catch (err) {
    console.error('[publish-scheduled] could not tidy the temp folder', err);
  }
}
