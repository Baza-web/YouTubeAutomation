import { NextResponse, type NextRequest } from 'next/server';
import { prisma, socialConnectionService, syncDriveQueue } from '@baza/api';

// Just a Drive folder listing per brand — far cheaper than a brainstorm
// tick (no AI calls, no ffmpeg) — so it runs hourly, independently of the
// once-a-day brainstorm cron (see vercel.json).
export const maxDuration = 60;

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

      const added = await syncDriveQueue(
        { id: brand.id, slug: brand.slug, driveFolderId: brand.driveFolderId },
        connected.composioConnectedAccountId,
      );
      return { brand: brand.slug, queued: added };
    }),
  );

  return NextResponse.json({ ranAt: new Date().toISOString(), results });
}
