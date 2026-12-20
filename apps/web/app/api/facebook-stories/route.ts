import { NextResponse, type NextRequest } from 'next/server';
import { cookies } from 'next/headers';
import { brandService, listFacebookPageStoriesForBrand } from '@baza/api';
import { ADMIN_SESSION_COOKIE, verifyAdminSessionCookieValue } from '../../../lib/admin-session';

/**
 * Owner-only, read only: GET ?brand=<slug>
 *
 * Asks Facebook which Stories are on the brand's chosen Page right now
 * (live, archived or still processing), through that brand's own Facebook
 * connection, so a Story the app reported as posted can be confirmed.
 * Posts, changes and stores nothing. Anyone but the signed-in owner gets 404.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const cookieStore = await cookies();
  if (!verifyAdminSessionCookieValue(cookieStore.get(ADMIN_SESSION_COOKIE)?.value)) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
  const slug = request.nextUrl.searchParams.get('brand') ?? '';
  const brand = slug ? await brandService.getBySlug(slug).catch(() => null) : null;
  if (!brand) return NextResponse.json({ error: 'No such brand' }, { status: 404 });
  try {
    const result = await listFacebookPageStoriesForBrand(brand.id, 20);
    return NextResponse.json({ brand: brand.slug, ...result }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message.slice(0, 300) : 'Failed' }, { status: 500 });
  }
}
