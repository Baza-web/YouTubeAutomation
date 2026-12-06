import type { Platform } from '@baza/shared';

export interface PublishResult {
  externalId: string;
  url: string;
  /** The post is out, but a non-critical follow-up step didn't go through — recorded on the item's trail, not treated as a failure. */
  warning?: string;
}

/**
 * The upload itself succeeded — the video exists on the platform — but a
 * step that must not be skipped afterwards failed (today: YouTube's
 * made-for-kids declaration on a kids item). Carries where the video is so
 * the pipeline can record it; otherwise the item would look like a clean
 * failure and a retry would upload the same video a second time.
 */
export class UploadedButIncompleteError extends Error {
  constructor(
    message: string,
    readonly result: PublishResult,
  ) {
    super(message);
    this.name = 'UploadedButIncompleteError';
  }
}

/** One implementation per platform, config-gated per brand (same shape as GemLab's IntegrationModule). */
export interface Publisher {
  readonly platform: Platform;
  publish(args: {
    brandSlug: string;
    topic: string;
    assetPath: string;
    /**
     * From the content item's snapshotted classification (docs/compliance.md).
     * A real adapter must set this on the upload itself (YouTube Data API:
     * `status.selfDeclaredMadeForKids`) — it is a legal declaration to the
     * platform, not metadata to leave for later.
     */
    madeForKids: boolean;
    /**
     * 'public' or 'private'. Every publish a person triggers from the site
     * (Publish, a scheduled publish, a retry) and Auto Post pass 'public';
     * the adapter's own fallback when nothing is passed stays 'private'.
     * Only the YouTube adapter has a real private/public
     * distinction to honor — Instagram/Facebook posts go live the moment
     * they're published either way, so their adapters ignore this.
     */
    visibility?: 'public' | 'private';
  }): Promise<PublishResult>;
}
