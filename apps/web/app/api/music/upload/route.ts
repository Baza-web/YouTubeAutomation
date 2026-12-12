import { NextResponse, type NextRequest } from 'next/server';
import { handleUpload, type HandleUploadBody } from '@vercel/blob/client';
import { tryResolveRequestAccountId } from '../../../../lib/account-context';

/**
 * Client-side upload target for the clip editor's "Upload a song" (see
 * clip-editor.tsx). Same reason as api/drive-library/upload: a song is
 * bigger than the ~4.5MB request body a serverless function accepts, so the
 * browser sends the file straight to Blob storage with a short-lived token
 * issued here.
 *
 * Tenant isolation: the token is only issued for a path under the
 * requesting account's own music/<accountId>/ folder, and
 * registerMusicTrack (actions.ts) later refuses to save any URL that isn't
 * under that same folder — so one business can neither write into nor
 * register a file from another business's library.
 *
 * Video types are allowed on purpose: "use the sound from this video" works
 * because the render step only reads the file's audio stream.
 */
const ALLOWED_CONTENT_TYPES = [
  'audio/mpeg',
  'audio/mp3',
  'audio/mp4',
  'audio/x-m4a',
  'audio/m4a',
  'audio/aac',
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'audio/ogg',
  'audio/flac',
  'audio/x-flac',
  'audio/webm',
  'video/mp4',
  'video/quicktime',
];

const MAX_MUSIC_BYTES = 60 * 1024 * 1024;

export async function POST(request: NextRequest) {
  const body = (await request.json()) as HandleUploadBody;

  try {
    const jsonResponse = await handleUpload({
      body,
      request,
      onBeforeGenerateToken: async (pathname) => {
        const accountId = await tryResolveRequestAccountId();
        if (!accountId || !pathname.startsWith(`music/${accountId}/`)) throw new Error('Invalid upload path');
        return {
          allowedContentTypes: ALLOWED_CONTENT_TYPES,
          addRandomSuffix: true,
          maximumSizeInBytes: MAX_MUSIC_BYTES,
        };
      },
    });
    return NextResponse.json(jsonResponse);
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
