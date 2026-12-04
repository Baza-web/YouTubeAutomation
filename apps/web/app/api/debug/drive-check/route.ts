import { NextResponse, type NextRequest } from 'next/server';
import { Composio } from '@composio/core';
import { prisma } from '@baza/api';

export async function GET(request: NextRequest) {
  const secret = process.env.DEBUG_API_SECRET;
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const brand = await prisma.brand.findUnique({ where: { slug: 'lifestyle' } });
  if (!brand) return NextResponse.json({ error: 'brand not found' }, { status: 404 });

  const conn = await prisma.socialConnection.findUnique({
    where: { brandId_platform: { brandId: brand.id, platform: 'GOOGLE_DRIVE' } },
  });
  if (!conn?.composioConnectedAccountId) return NextResponse.json({ error: 'no drive connection' }, { status: 404 });

  const apiKey = process.env.COMPOSIO_API_KEY;
  if (!apiKey) return NextResponse.json({ error: 'no COMPOSIO_API_KEY' }, { status: 500 });

  const composio = new Composio({ apiKey });
  const session = await composio.create(brand.slug, {
    toolkits: ['googledrive'],
    connectedAccounts: { googledrive: conn.composioConnectedAccountId },
  });

  const withQuery = await session.execute('GOOGLEDRIVE_FIND_FILE', {
    folder_id: brand.driveFolderId,
    q: "mimeType contains 'video/' and trashed = false",
    fields: 'files(id,name,mimeType)',
    pageSize: 25,
    orderBy: 'createdTime',
  });

  const anyFile = await session.execute('GOOGLEDRIVE_FIND_FILE', {
    folder_id: brand.driveFolderId,
    fields: 'files(id,name,mimeType,trashed)',
    pageSize: 25,
  });

  return NextResponse.json({
    driveFolderId: brand.driveFolderId,
    connectedAccountId: conn.composioConnectedAccountId,
    withVideoQuery: withQuery,
    anyFileNoQuery: anyFile,
  });
}
