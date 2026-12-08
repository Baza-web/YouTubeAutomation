import { randomUUID } from 'node:crypto';
import type { Platform } from '@baza/shared';
import type { Publisher, PublishResult } from './publisher.interface.js';

/**
 * Generic stand-in for any platform's real adapter, used by bootstrap.ts
 * whenever a brand has enabled a platform it hasn't actually connected yet
 * (or for TIKTOK, which has no real adapter at all — see
 * docs/phase1-publishing.md on TikTok's own audit requirement for public
 * posting). Never makes a network call; only proves the Publisher seam
 * and that PublishLog rows get written. See MockYouTubePublisher, which
 * predates this and stays as-is rather than being merged in, since
 * buildPipelineForBrand's demo path pins YouTube specifically.
 */
export class MockSocialPublisher implements Publisher {
  constructor(readonly platform: Platform) {}

  async publish(args: { brandSlug: string; topic: string; placement?: string }): Promise<PublishResult> {
    const externalId = `mock-${randomUUID()}`;
    const place = args.placement ? `${args.placement.toLowerCase()}/` : '';
    return {
      externalId,
      url: `https://${this.platform.toLowerCase()}.example/mock-upload/${place}${args.brandSlug}/${externalId}`,
    };
  }
}
