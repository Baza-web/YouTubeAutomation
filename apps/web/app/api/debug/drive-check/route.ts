import { NextResponse, type NextRequest } from 'next/server';
import { debugDriveAccess, debugAllConnections, fixGoogleDriveAuthConfig } from '@baza/api';

// TEMPORARY diagnostic route — not part of the product. Guarded by
// DEBUG_API_SECRET (separate from CRON_SECRET on purpose). Delete this file
// and debugDriveAccess()/debugAllConnections()/fixGoogleDriveAuthConfig()
// once diagnosed and repaired.
export async function GET(request: NextRequest) {
  const debugSecret = process.env.DEBUG_API_SECRET;
  if (!debugSecret) {
    return NextResponse.json({ error: 'DEBUG_API_SECRET not set' }, { status: 503 });
  }
  if (request.headers.get('authorization') !== `Bearer ${debugSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const slug = request.nextUrl.searchParams.get('slug');
  if (slug === 'ALL_CONNECTIONS') {
    const result = await debugAllConnections();
    return NextResponse.json(result);
  }
  if (slug === 'FIX_GOOGLEDRIVE_AUTHCONFIG') {
    const result = await fixGoogleDriveAuthConfig();
    return NextResponse.json(result);
  }
  if (!slug) {
    return NextResponse.json({ error: 'pass ?slug=brand-slug' }, { status: 400 });
  }

  const result = await debugDriveAccess(slug);
  return NextResponse.json(result);
}
