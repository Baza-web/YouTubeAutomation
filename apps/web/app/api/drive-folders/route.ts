import { NextResponse, type NextRequest } from 'next/server';
import { prisma, socialConnectionService, listDriveFolderChildren } from '@baza/api';
import { tryResolveRequestAccountId } from '../../../lib/account-context';

/**
 * Backs the click-in Drive folder browser on the brand page (DriveFolderBrowser
 * client component) — one call per level drilled into, so a brand with a huge
 * Drive doesn't need every folder in the account listed up front.
 */
export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const brandId = searchParams.get('brandId') ?? '';
  const parentId = searchParams.get('parentId') || 'root';
  if (!brandId) {
    return NextResponse.json({ error: 'Missing brandId' }, { status: 400 });
  }

  const accountId = await tryResolveRequestAccountId();
  if (!accountId) return NextResponse.json({ error: 'Please sign in again.' }, { status: 401 });

  const brand = await prisma.brand.findUnique({ where: { id: brandId } });
  if (!brand || brand.accountId !== accountId) {
    return NextResponse.json({ error: 'Brand not found' }, { status: 404 });
  }

  const connected = socialConnectionService.isConfigured
    ? await socialConnectionService.getConnectedAccount(brand.id, 'GOOGLE_DRIVE')
    : null;
  if (!connected) {
    return NextResponse.json({ error: 'Google Drive is not connected for this brand.' }, { status: 400 });
  }

  const folders = await listDriveFolderChildren(brand.slug, connected.composioConnectedAccountId, parentId);
  return NextResponse.json({ folders });
}
