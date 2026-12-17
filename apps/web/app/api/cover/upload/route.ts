import { NextResponse, type NextRequest } from 'next/server';
import { handleUpload, type HandleUploadBody } from '@vercel/blob/client';
import { tryResolveRequestAccountId } from '../../../../lib/account-context';

/**
 * Client-side upload target for the clip editor's "Upload a cover photo"
 * (clip-editor.tsx). Same pattern as api/music/upload: a phone photo can be
 * bigger than a server function's request limit, so the browser sends it
 * straight to Blob storage with a short-lived token issued here.
 *
 * Tenant isolation: the token is only issued for a path under the
 * requesting account's own cover-uploads/<accountId>/ folder, and
 * saveClipEdit (actions.ts) refuses any cover address outside that folder.
 * The picture is turned into the final cover JPEG on Save.
 */
const ALLOWED_CONTENT_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_COVER_UPLOAD_BYTES = 20 * 1024 * 1024;

export async function POST(request: NextRequest) {
  const body = (await request.json()) as HandleUploadBody;
  try {
    const jsonResponse = await handleUpload({
      body,
      request,
      onBeforeGenerateToken: async (pathname) => {
        const accountId = await tryResolveRequestAccountId();
        if (!accountId || !pathname.startsWith(`cover-uploads/${accountId}/`)) throw new Error('Invalid upload path');
        return { allowedContentTypes: ALLOWED_CONTENT_TYPES, addRandomSuffix: true, maximumSizeInBytes: MAX_COVER_UPLOAD_BYTES };
      },
    });
    return NextResponse.json(jsonResponse);
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
