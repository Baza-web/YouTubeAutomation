import { NextResponse, type NextRequest } from 'next/server';
import { cookies } from 'next/headers';
import { runDuplicateWatch } from '@baza/api';
import { ADMIN_SESSION_COOKIE, verifyAdminSessionCookieValue } from '../../../lib/admin-session';

/**
 * Owner-only: run the Double-post Watch now.
 *
 * GET ?check=1               lists the repeated copies it finds and what it would remove (removes nothing)
 * GET ?check=1&apply=1       removes them, as the every-15-minutes run does
 * &brand=slug[,slug]         only these brands
 * &hours=N                   look back N hours (default 26)
 *
 * Anyone but the signed-in owner gets 404.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function GET(request: NextRequest) {
  const cookieStore = await cookies();
  if (!verifyAdminSessionCookieValue(cookieStore.get(ADMIN_SESSION_COOKIE)?.value)) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
  const params = request.nextUrl.searchParams;
  if (params.get('check') !== '1') return NextResponse.json({ error: 'Add ?check=1' }, { status: 400 });
  const brandSlugs = params.get('brand')?.split(',').map((s) => s.trim()).filter(Boolean);
  const hours = Number(params.get('hours'));
  const reports = await runDuplicateWatch({
    apply: params.get('apply') === '1',
    brandSlugs: brandSlugs?.length ? brandSlugs : undefined,
    lookbackHours: Number.isFinite(hours) && hours > 0 && hours <= 72 ? hours : undefined,
  });
  return NextResponse.json({ applied: params.get('apply') === '1', reports }, { headers: { 'Cache-Control': 'no-store' } });
}
