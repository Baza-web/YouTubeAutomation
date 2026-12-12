import { NextResponse, type NextRequest } from 'next/server';
import { handleUpload, type HandleUploadBody } from '@vercel/blob/client';
import { prisma } from '@baza/api';
import { tryResolveRequestAccountId } from '../../../../lib/account-context';

/**
 * Client-side upload target for "Upload edited clip" (Human Studio → Edit in
 * Studio). A real exported video easily exceeds the ~4.5MB request body
 * limit Vercel enforces on serverless functions, so the browser uploads the
 * file straight to Blob storage (handleUpload issues a short-lived,
 * scoped token) instead of posting the bytes through this route or a
 * server action. The actual ContentItem.assetPath update happens
 * afterwards, in attachEditedDriveClip (actions.ts), once the browser has
 * the resulting blob URL in hand.
 */
export async function POST(request: NextRequest) {
  const body = (await request.json()) as HandleUploadBody;

  try {
    const jsonResponse = await handleUpload({
      body,
      request,
      onBeforeGenerateToken: async (_pathname, clientPayload) => {
        const contentItemId = clientPayload ? (JSON.parse(clientPayload).contentItemId as string) : '';
        if (!contentItemId) throw new Error('Missing contentItemId');

        const contentItem = await prisma.contentItem.findUnique({
          where: { id: contentItemId },
          include: { brand: true },
        });
        if (!contentItem || contentItem.brand.accountId !== (await tryResolveRequestAccountId())) {
          throw new Error('Content item not found');
        }

        return {
          allowedContentTypes: ['video/mp4', 'video/quicktime', 'video/webm', 'video/x-matroska'],
          addRandomSuffix: true,
          maximumSizeInBytes: 500 * 1024 * 1024,
        };
      },
    });
    return NextResponse.json(jsonResponse);
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
