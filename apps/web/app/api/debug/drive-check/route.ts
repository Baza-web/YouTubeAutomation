import { NextResponse, type NextRequest } from 'next/server';
import { prisma, syncDriveQueue, socialConnectionService, buildAgentPipelineForBrand } from '@baza/api';
import type { Platform } from '@baza/shared';

export const maxDuration = 180;

export async function GET(request: NextRequest) {
  const secret = process.env.DEBUG_API_SECRET;
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const brand = await prisma.brand.findUnique({ where: { slug: 'lifestyle' } });
  if (!brand || !brand.driveFolderId) return NextResponse.json({ error: 'brand/folder not found' }, { status: 404 });

  const connected = await socialConnectionService.getConnectedAccount(brand.id, 'GOOGLE_DRIVE');
  if (!connected) return NextResponse.json({ error: 'no drive connection' }, { status: 404 });

  // Exactly what syncDriveNow (actions.ts) does, run directly so we get a
  // definitive, logged result instead of relying on a second button tap.
  const added = await syncDriveQueue(
    { id: brand.id, slug: brand.slug, driveFolderId: brand.driveFolderId },
    connected.composioConnectedAccountId,
  );

  const enabledPlatforms: Platform[] = JSON.parse(brand.enabledPlatforms);
  const platform = enabledPlatforms[0];
  const { driveLibrary } = await buildAgentPipelineForBrand({
    id: brand.id,
    slug: brand.slug,
    niche: brand.niche,
    audience: brand.audience as 'MADE_FOR_KIDS' | 'GENERAL',
    renderStyle: brand.renderStyle,
    useAiBackground: brand.useAiBackground,
    driveFolderId: brand.driveFolderId,
  });

  const ingestedItems: unknown[] = [];
  let ingestError: string | null = null;
  try {
    for (let i = 0; i < 5; i++) {
      const item = await driveLibrary.ingestNext(platform);
      if (!item) break;
      ingestedItems.push({ id: item.id, topic: item.topic, caption: item.caption, assetPath: item.assetPath });
    }
  } catch (err) {
    ingestError = err instanceof Error ? `${err.message}\n${err.stack}` : String(err);
  }

  const queuedRows = await prisma.driveSourceClip.findMany({ where: { brandId: brand.id } });

  return NextResponse.json({
    queuedByThisCall: added,
    ingestedItems,
    ingestError,
    driveSourceClipRows: queuedRows,
  });
}
