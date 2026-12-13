import { NextResponse, type NextRequest } from 'next/server';
import { cookies } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { logActivity, prisma } from '@baza/api';
import { renderMotionSample, renderMotionVideo } from '@baza/api/motion';
import { tryResolveRequestAccountId } from '../../../lib/account-context';
import { ADMIN_SESSION_COOKIE, verifyAdminSessionCookieValue } from '../../../lib/admin-session';

/**
 * Free "motion" version of an AI Studio video (HyperFrames, see
 * apps/api/src/render/motion-video-renderer.ts). Its own route rather than
 * a server action: server actions run inside the brand page's function,
 * and headless Chrome plus HyperFrames would push that function past
 * Vercel's size limit.
 *
 * POST {id, theme?}            makes the motion version and shows it on the item.
 * POST {id, action:"standard"} puts the normal render back.
 * GET  ?check=1                owner-only: renders a 6 s sample, touches nothing.
 *
 * Only for videos waiting for review: the item stays in the review queue,
 * so a person still approves exactly what gets posted.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const MIN_NODE = [22, 19];

function nodeTooOld(): string | null {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major > MIN_NODE[0] || (major === MIN_NODE[0] && minor >= MIN_NODE[1])) return null;
  return `Motion videos need Node ${MIN_NODE.join('.')} or newer on the server (this one runs ${process.versions.node}).`;
}

function motionUrlFor(assetPath: string | null): boolean {
  return !!assetPath && /-motion-\d+\.mp4$/.test(assetPath);
}

export async function GET(request: NextRequest) {
  const cookieStore = await cookies();
  if (!verifyAdminSessionCookieValue(cookieStore.get(ADMIN_SESSION_COOKIE)?.value)) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
  if (request.nextUrl.searchParams.get('check') !== '1') {
    return NextResponse.json({ error: 'Add ?check=1' }, { status: 400 });
  }
  const tooOld = nodeTooOld();
  if (tooOld) return NextResponse.json({ error: tooOld, node: process.versions.node }, { status: 500 });
  const theme = request.nextUrl.searchParams.get('theme') === 'bold' ? 'bold' : 'elegant';
  const started = Date.now();
  try {
    const { bytes, renderMs } = await renderMotionSample(theme);
    return new NextResponse(new Uint8Array(bytes), {
      headers: {
        'Content-Type': 'video/mp4',
        'Cache-Control': 'no-store',
        'X-Render-Ms': String(renderMs),
        'X-Total-Ms': String(Date.now() - started),
        'X-Node-Version': process.versions.node,
      },
    });
  } catch (err) {
    console.error('[motion-video] check failed', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err), node: process.versions.node, ms: Date.now() - started },
      { status: 500 },
    );
  }
}

export async function POST(request: NextRequest) {
  const accountId = await tryResolveRequestAccountId();
  if (!accountId) return NextResponse.json({ error: 'Please sign in again.' }, { status: 401 });

  let body: { id?: unknown; theme?: unknown; action?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  }
  const id = typeof body.id === 'string' ? body.id : '';
  const item = id ? await prisma.contentItem.findUnique({ where: { id }, include: { brand: true } }) : null;
  if (!item || item.brand.accountId !== accountId) {
    return NextResponse.json({ error: 'Video not found' }, { status: 404 });
  }
  if (item.status !== 'PENDING_APPROVAL' || !item.scriptText || item.rawAssetPath) {
    return NextResponse.json(
      { error: 'A motion version can only be made for an AI Studio video that is waiting for review.' },
      { status: 409 },
    );
  }

  if (body.action === 'standard') {
    if (!item.assetPath || !motionUrlFor(item.assetPath)) {
      return NextResponse.json({ error: 'This video is already the standard version.' }, { status: 409 });
    }
    const standard = item.assetPath.replace(/-motion-\d+\.mp4$/, '.mp4');
    const head = await fetch(standard, { method: 'HEAD' }).catch(() => null);
    if (!head?.ok) {
      return NextResponse.json({ error: 'The standard version could not be found any more — press "Save changes" to render it again.' }, { status: 409 });
    }
    await prisma.contentItem.update({ where: { id: item.id }, data: { assetPath: standard } });
    await logActivity(item.id, 'Video Editor', 'Switched back to the standard video', 'The motion version is kept and can be made again any time.');
    revalidatePath('/');
    revalidatePath(`/brands/${item.brand.slug}`);
    return NextResponse.json({ ok: true, assetPath: standard });
  }

  const tooOld = nodeTooOld();
  if (tooOld) return NextResponse.json({ error: tooOld }, { status: 500 });

  const theme = body.theme === 'elegant' ? 'elegant' : body.theme === 'bold' ? 'bold' : undefined;
  try {
    const result = await renderMotionVideo({
      scriptText: item.scriptText,
      brandSlug: item.brand.slug,
      contentItemId: item.id,
      renderStyle: item.brand.renderStyle,
      theme,
    });
    const assetPath = result.assetPath;
    await prisma.contentItem.update({ where: { id: item.id }, data: { assetPath } });
    await logActivity(
      item.id,
      'Video Editor',
      'Made a motion version',
      `${result.theme === 'elegant' ? 'Cream and gold' : 'Bold colour'} motion graphics, ${result.seconds}s, made free with HyperFrames — watch it before you approve.`,
    );
    revalidatePath('/');
    revalidatePath(`/brands/${item.brand.slug}`);
    return NextResponse.json({ ok: true, assetPath, seconds: result.seconds, renderMs: result.renderMs });
  } catch (err) {
    console.error('[motion-video] render failed', item.id, err);
    return NextResponse.json(
      { error: `The motion version could not be made: ${err instanceof Error ? err.message : String(err)}` },
      { status: 500 },
    );
  }
}
