import { randomUUID } from 'node:crypto';
import type { Publisher, PublishResult } from './publisher.interface.js';

/**
 * Phase 0 stand-in for the real upload. The real adapter goes through the
 * Composio YouTube toolkit (already connected in this session) rather
 * than hand-rolled OAuth — that's Phase 1 work, gated on an actual
 * connected channel per brand. This mock never makes a network call and
 * never touches a real account; it only proves the Publisher seam and
 * that PublishLog rows get written correctly.
 */
export class MockYouTubePublisher implements Publisher {
  readonly platform = 'YOUTUBE' as const;

  async publish(args: {
    brandSlug: string;
    topic: string;
    assetPath: string;
    madeForKids: boolean;
  }): Promise<PublishResult> {
    const externalId = `mock-${randomUUID()}`;
    if (args.madeForKids) {
      // Real adapter: pass status.selfDeclaredMadeForKids = true on the
      // YouTube Data API insert call. This disables personalized ads,
      // comments, cards, end screens and the notification bell on the
      // uploaded video — see docs/compliance.md.
      console.log(`[compliance] uploading "${args.topic}" with selfDeclaredMadeForKids=true`);
    }
    return {
      externalId,
      url: `https://youtube.example/mock-upload/${args.brandSlug}/${externalId}`,
    };
  }
}
