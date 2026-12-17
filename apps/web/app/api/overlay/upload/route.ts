import { NextResponse, type NextRequest } from 'next/server';
import { handleUpload, type HandleUploadBody } from '@vercel/blob/client';
import { tryResolveRequestAccountId } from '../../../../lib/account-context';

/**
 * Client-side upload target for the clip editor's Overlay tool
 * (clip-editor.tsx): a second video or photo shown on top of the clip
 * (picture in picture). Same pattern as api/cover/upload — the browser sends
 * the file straight to Blob storage with a short-lived token issued here.
 *
 * Tenant isolation: the token is only issued for a path under the
 * requesting account's own overlays/<accountId>/ folder, and saveClipEdit
 * (actions.ts) refuses any overlay address outside that folder.
 */
const ALLOWED_CONTENT_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/quicktime', 'video/webm'];
const MAX_OVERLAY_UPLOAD_BYTES = 100 * 1024 * 1024;

export async function POST(request: NextRequest) {
  const body = (await request.json()) as HandleUploadBody;
  try {
    const jsonResponse = await handleUpload({
      body,
      request,
      onBeforeGenerateToken: async (pathname) => {
        const accountId = await tryResolveRequestAccountId();
        if (!accountId || !pathname.startsWith(`overlays/${accountId}/`)) throw new Error('Invalid upload path');
        return { allowedContentTypes: ALLOWED_CONTENT_TYPES, addRandomSuffix: true, maximumSizeInBytes: MAX_OVERLAY_UPLOAD_BYTES };
      },
    });
    return NextResponse.json(jsonResponse);
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
