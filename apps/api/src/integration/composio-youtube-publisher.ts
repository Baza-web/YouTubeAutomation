import { writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Composio } from '@composio/core';
import type { Publisher, PublishResult } from './publisher.interface.js';

/**
 * A real render's assetPath is a Vercel Blob URL when it was produced in a
 * serverless invocation (see FfmpegVideoRenderer) — a local path only
 * survives the one process that wrote it, and render/publish are separate
 * invocations. Composio's upload tool only reads local paths, so a URL
 * asset has to be downloaded to a throwaway temp file first.
 */
async function resolveLocalVideoPath(assetPath: string): Promise<{ path: string; cleanup: () => Promise<void> }> {
  if (!assetPath.startsWith('http://') && !assetPath.startsWith('https://')) {
    return { path: assetPath, cleanup: async () => {} };
  }
  const response = await fetch(assetPath);
  if (!response.ok) throw new Error(`Failed to download render asset from ${assetPath}: ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const tmpPath = join(tmpdir(), `baza-publish-${randomUUID()}.mp4`);
  await writeFile(tmpPath, bytes);
  return { path: tmpPath, cleanup: () => rm(tmpPath, { force: true }) };
}

export interface ComposioYouTubePublisherOptions {
  /**
   * In this project's cloud environment, backend.composio.dev has a saved
   * network credential — the proxy injects the real key and this value is
   * never sent as-is. Outside that environment, set a real COMPOSIO_API_KEY.
   */
  apiKey: string;
  /** Composio user id whose connected YouTube account should be used. */
  userId: string;
  /**
   * The brand's connected YouTube account id (SocialConnection.
   * composioConnectedAccountId). Composio's session auto-discovery by
   * userId doesn't reliably find an existing connected account — confirmed
   * empirically on the Drive toolkit, where it threw "No active connection
   * found" for a genuinely ACTIVE account — so it has to be wired in
   * explicitly via connectedAccounts.
   */
  connectedAccountId: string;
  categoryId?: string;
  privacyStatus?: 'public' | 'private' | 'unlisted';
}

/**
 * Real adapter for Publisher, against the YouTube account already
 * connected via Composio. Two calls per publish, not one:
 *
 * 1. `YOUTUBE_MULTIPART_UPLOAD_VIDEO` — the predefined tool. Uploads the
 *    video plus title/description/tags. `videoFile` is file_uploadable:
 *    Composio reads a local path and stages the upload itself.
 * 2. A direct PUT to the YouTube Data API's `videos?part=status` via
 *    `session.proxyExecute()`. This is NOT optional: checked against both
 *    `YOUTUBE_MULTIPART_UPLOAD_VIDEO` and `YOUTUBE_UPDATE_VIDEO`'s live
 *    schemas on 2026-12-03 (docs/phase1-publishing.md) — neither exposes
 *    `status.selfDeclaredMadeForKids`. Composio's prebuilt YouTube tools
 *    cannot make this COPPA declaration; only the raw API call can, so the
 *    real adapter always makes it explicitly, true or false, rather than
 *    leave it to YouTube's own upload default.
 *
 * Privacy defaults to "private" unless the caller passes visibility:
 * 'public' (args.visibility, from ContentPipelineService.publish) — a human
 * who approved the content item still has to flip it public, for every
 * content mode except Auto Post, which explicitly skips human review
 * end-to-end and so passes 'public' itself (see drive-auto-post-ingest.ts).
 */
export class ComposioYouTubePublisher implements Publisher {
  readonly platform = 'YOUTUBE' as const;
  private readonly composio: Composio;

  constructor(private readonly opts: ComposioYouTubePublisherOptions) {
    this.composio = new Composio({ apiKey: opts.apiKey });
  }

  async publish(args: {
    brandSlug: string;
    topic: string;
    assetPath: string;
    madeForKids: boolean;
    visibility?: 'public' | 'private';
  }): Promise<PublishResult> {
    const session = await this.composio.create(this.opts.userId, {
      toolkits: ['youtube'],
      connectedAccounts: { youtube: this.opts.connectedAccountId },
    });

    const { path: localVideoPath, cleanup } = await resolveLocalVideoPath(args.assetPath);
    let uploadResult;
    try {
      uploadResult = await session.execute('YOUTUBE_MULTIPART_UPLOAD_VIDEO', {
        title: args.topic,
        description: `${args.topic} — ${args.brandSlug}`,
        categoryId: this.opts.categoryId ?? '27',
        privacyStatus: args.visibility ?? this.opts.privacyStatus ?? 'private',
        videoFile: {
          name: basename(localVideoPath),
          mimetype: 'video/mp4',
          path: localVideoPath,
        },
      });
    } finally {
      await cleanup();
    }
    if (uploadResult.resultType !== 'completed' || !uploadResult.data?.id) {
      throw new Error(`YouTube upload did not return a video id: ${JSON.stringify(uploadResult)}`);
    }
    const videoId = uploadResult.data.id as string;

    const statusResult = await session.proxyExecute({
      toolkit: 'youtube',
      endpoint: '/videos?part=status',
      method: 'PUT',
      body: { id: videoId, status: { selfDeclaredMadeForKids: args.madeForKids } },
    });
    if (statusResult.resultType !== 'completed') {
      throw new Error(
        `Uploaded video ${videoId} but failed to set selfDeclaredMadeForKids=${args.madeForKids}: ` +
          JSON.stringify(statusResult),
      );
    }

    return {
      externalId: videoId,
      url: `https://youtube.com/watch?v=${videoId}`,
    };
  }
}
