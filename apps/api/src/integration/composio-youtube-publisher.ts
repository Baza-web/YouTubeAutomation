import { basename } from 'node:path';
import { Composio } from '@composio/core';
import type { Publisher, PublishResult } from './publisher.interface.js';

export interface ComposioYouTubePublisherOptions {
  /**
   * In this project's cloud environment, backend.composio.dev has a saved
   * network credential — the proxy injects the real key and this value is
   * never sent as-is. Outside that environment, set a real COMPOSIO_API_KEY.
   */
  apiKey: string;
  /** Composio user id whose connected YouTube account should be used. */
  userId: string;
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
 * Privacy defaults to "private" on every automated upload — a human who
 * approved the content item still has to flip it public. Automated
 * publishing does not mean automated going-live.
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
  }): Promise<PublishResult> {
    const session = await this.composio.create(this.opts.userId, { toolkits: ['youtube'] });

    const uploadResult = await session.execute('YOUTUBE_MULTIPART_UPLOAD_VIDEO', {
      title: args.topic,
      description: `${args.topic} — ${args.brandSlug}`,
      categoryId: this.opts.categoryId ?? '27',
      privacyStatus: this.opts.privacyStatus ?? 'private',
      videoFile: {
        name: basename(args.assetPath),
        mimetype: 'video/mp4',
        path: args.assetPath,
      },
    });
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
