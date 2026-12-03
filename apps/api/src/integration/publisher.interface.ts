import type { Platform } from '@baza/shared';

export interface PublishResult {
  externalId: string;
  url: string;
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
  }): Promise<PublishResult>;
}
