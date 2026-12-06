import { NextResponse, type NextRequest } from 'next/server';
import { prisma, socialConnectionService, syncDriveQueue, buildAgentPipelineForBrand, topUpDriveLibrary } from '@baza/api';
import type { Platform } from '@baza/shared';

// A plain Drive folder listing is far cheaper than a brainstorm tick (no
// AI calls, no ffmpeg) — but DRIVE_LIBRARY brands also ingest a few clips
// per tick here (download + blob upload + one caption-writer call each),
// so this stays comfortably under Vercel Pro's ceiling rather than the
// bare-listing-only 60s it used to need.
export const maxDuration = 180;

/**
 * Auto Post brands, per tick — keeps this cron well under its own time
 * budget regardless of queue size. It still runs every hour, so throughput
 * recovers on its own across ticks.
 */
const MAX_AUTO_POST_INGEST_PER_TICK = 1;

/**
 * Human Studio brands load clips until this much of the tick has gone (a
 * clip already in progress finishes — each takes 30–60 seconds — which is
 * why this sits well under maxDuration), and never past the owner's cap of
 * 20 waiting for approval per brand; see topUpDriveLibrary.
 */
const HUMAN_STUDIO_BUDGET_MS = 90_000;

/**
 * Keeps each opted-in brand's DriveSourceClip queue (drive-source.ts)
 * topped up with whatever new video files have shown up in its connected
 * Drive folder, so the next render has something to claim. Listing is
 * kept out of the render step itself on purpose — see drive-source.ts.
 *
 * Same CRON_SECRET guard as /api/cron/brainstorm.
 */
export async function GET(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    return NextResponse.json({ error: 'CRON_SECRET is not set — refusing to run unauthenticated.' }, { status: 503 });
  }
  if (request.headers.get('authorization') !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const brandsWithFolder = await prisma.brand.findMany({
    where: { driveFolderId: { not: null } },
  });

  const results = await Promise.all(
    brandsWithFolder.map(async (brand) => {
      if (!brand.driveFolderId) return { brand: brand.slug, skipped: 'no driveFolderId' };
      const connected = socialConnectionService.isConfigured
        ? await socialConnectionService.getConnectedAccount(brand.id, 'GOOGLE_DRIVE')
        : null;
      if (!connected) return { brand: brand.slug, skipped: 'GOOGLE_DRIVE not connected' };

      // Human Studio: one shared routine lists the folder, keeps the queue
      // and the review list inside the 20-per-brand cap, and drafts clips.
      if (brand.contentMode === 'DRIVE_LIBRARY') {
        try {
          const result = await topUpDriveLibrary(brand, { budgetMs: HUMAN_STUDIO_BUDGET_MS });
          return { brand: brand.slug, ...result };
        } catch (err) {
          return { brand: brand.slug, ingestError: err instanceof Error ? err.message : String(err) };
        }
      }

      const added = await syncDriveQueue(
        { id: brand.id, slug: brand.slug, driveFolderId: brand.driveFolderId },
        connected.composioConnectedAccountId,
      );

      if (brand.contentMode !== 'DRIVE_AUTO_POST') {
        return { brand: brand.slug, queued: added };
      }
      if (brand.autoPostPaused) {
        return { brand: brand.slug, queued: added, skipped: 'Auto Post paused for this brand' };
      }

      const enabledPlatforms: Platform[] = JSON.parse(brand.enabledPlatforms);
      const { driveAutoPost } = await buildAgentPipelineForBrand({
        id: brand.id,
        slug: brand.slug,
        niche: brand.niche,
        audience: brand.audience as 'MADE_FOR_KIDS' | 'GENERAL',
        renderStyle: brand.renderStyle,
        useAiBackground: brand.useAiBackground,
        driveFolderId: brand.driveFolderId,
        enabledPlatforms,
      });

      let ingested = 0;
      try {
        for (let i = 0; i < MAX_AUTO_POST_INGEST_PER_TICK; i++) {
          const item = await driveAutoPost.ingestNext();
          if (!item) break;
          ingested++;
        }
      } catch (err) {
        return { brand: brand.slug, queued: added, ingestError: err instanceof Error ? err.message : String(err) };
      }
      return { brand: brand.slug, queued: added, ingested };
    }),
  );

  return NextResponse.json({ ranAt: new Date().toISOString(), results });
}
