import type { Platform } from '@baza/shared';

export interface PublishResult {
  externalId: string;
  url: string;
}

/** One implementation per platform, config-gated per brand (same shape as GemLab's IntegrationModule). */
export interface Publisher {
  readonly platform: Platform;
  publish(args: { brandSlug: string; topic: string; assetPath: string }): Promise<PublishResult>;
}
