import { authorizedDriveFile } from '@baza/api/advertisements';
import { tryAdActor } from '../../../../lib/ad-actor';

export const dynamic = 'force-dynamic';

/**
 * A small preview of a Drive file for the Content page. The file must sit
 * inside one of the brand's registered folders (checked on the server
 * first); the picture is then fetched from Google's own image host and
 * passed through. Drive links are never sent to the browser.
 */
export async function GET(request: Request) {
  const actor = await tryAdActor();
  if (!actor) return new Response('Not found', { status: 404 });
  const params = new URL(request.url).searchParams;
  const brandId = params.get('brand') ?? '';
  const fileId = params.get('file') ?? '';
  let thumb: string | undefined;
  try {
    thumb = (await authorizedDriveFile(actor, brandId, fileId)).thumbnailLink;
  } catch {
    return new Response('Not found', { status: 404 });
  }
  if (!thumb) return new Response('No preview', { status: 404 });
  let host = '';
  try {
    host = new URL(thumb).hostname;
  } catch {
    return new Response('No preview', { status: 404 });
  }
  // Only Google's image hosts, so this can never be pointed somewhere else.
  if (!/(^|\.)googleusercontent\.com$/.test(host) && !/(^|\.)google\.com$/.test(host)) return new Response('No preview', { status: 404 });
  const upstream = await fetch(thumb, { redirect: 'error', signal: AbortSignal.timeout(10_000) }).catch(() => null);
  const type = upstream?.headers.get('content-type') ?? '';
  if (!upstream?.ok || !type.startsWith('image/')) return new Response('No preview', { status: 404 });
  const body = await upstream.arrayBuffer();
  if (body.byteLength > 2_000_000) return new Response('Too large', { status: 404 });
  return new Response(body, { headers: { 'content-type': type, 'cache-control': 'private, max-age=600' } });
}
