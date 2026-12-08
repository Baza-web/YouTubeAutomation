import { NextResponse, type NextRequest } from 'next/server';
import { prisma, brandService, buildAgentPipelineForBrand, bestTimeService } from '@baza/api';
import type { Platform } from '@baza/shared';

// Just a publish per due item (upload to the brand's connected account) —
// no AI calls, no ffmpeg — so this can run often; see vercel.json. Each
// item is still a download + a hand-off of the whole video file, and
// several can be due at once, so it gets the same headroom as the brand
// page's manual Publish rather than 60s.
export const maxDuration = 180;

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

  const due = await prisma.contentItem.findMany({
    where: { status: 'APPROVED', scheduledFor: { lte: new Date() } },
    orderBy: { scheduledFor: 'asc' },
  });

  const results = await Promise.all(
    due.map(async (item) => {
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
    }),
  );

  return NextResponse.json({ ranAt: new Date().toISOString(), retimed, results });
}
