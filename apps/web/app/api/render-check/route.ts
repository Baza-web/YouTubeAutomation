import { NextResponse, type NextRequest } from 'next/server';
import { cookies } from 'next/headers';
import { isRenderCheckSample, peekStockSearch, renderStudioSample } from '@baza/api';
import { ADMIN_SESSION_COOKIE, verifyAdminSessionCookieValue } from '../../../lib/admin-session';

/**
 * Owner-only check of the free AI Studio video maker on the live server.
 *
 * GET ?check=1[&sample=gems|kids|plain]
 * GET ?check=1&search=phrase one|phrase two   (lists what the stock library returns; no video)
 *
 * Makes one sample video from fixed text (voice, free stock clips cut to
 * the script, captions, music) and returns the file. It reads and writes
 * no brand, no video and no storage, and costs nothing: Pixabay's API
 * and the voice are both free. Anyone but the signed-in owner gets 404.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 180;

export async function GET(request: NextRequest) {
  const cookieStore = await cookies();
  if (!verifyAdminSessionCookieValue(cookieStore.get(ADMIN_SESSION_COOKIE)?.value)) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
  if (request.nextUrl.searchParams.get('check') !== '1') {
    return NextResponse.json({ error: 'Add ?check=1' }, { status: 400 });
  }
  // ?search=a|b|c — only asks the free stock library what it has for each phrase; makes no video.
  const search = request.nextUrl.searchParams.get('search');
  if (search) {
    const phrases = search.split('|').map((p) => p.trim()).filter(Boolean).slice(0, 12);
    const results = await Promise.all(phrases.map(async (phrase) => ({ phrase, hits: await peekStockSearch(phrase) })));
    return NextResponse.json({ results }, { headers: { 'Cache-Control': 'no-store' } });
  }
  const wanted = request.nextUrl.searchParams.get('sample');
  const sample = isRenderCheckSample(wanted) ? wanted : 'gems';
  const started = Date.now();
  try {
    const { bytes, info, renderMs, stockKeyPresent } = await renderStudioSample(sample);
    return new NextResponse(new Uint8Array(bytes), {
      headers: {
        'Content-Type': 'video/mp4',
        'Cache-Control': 'no-store',
        'X-Render-Ms': String(renderMs),
        'X-Total-Ms': String(Date.now() - started),
        'X-Render-Info': encodeURIComponent(JSON.stringify({ sample, stockKeyPresent, ...info })),
      },
    });
  } catch (err) {
    console.error('[render-check] failed', err);
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err), ms: Date.now() - started }, { status: 500 });
  }
}
