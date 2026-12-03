import { prisma } from '../prisma/client.js';
import type { Audience, Platform } from '@baza/shared';
import { BrandScopedContentRepository } from '../common/tenancy/brand-scoped.repository.js';
import type { ScriptWriter, VideoRenderer } from '../render/renderer.interface.js';
import type { Publisher } from '../integration/publisher.interface.js';

/**
 * Orchestrates one content item through the full lifecycle:
 * IDEA -> SCRIPT_READY -> RENDERED -> PENDING_APPROVAL -> (human decides)
 * -> APPROVED -> PUBLISHED. Depends only on interfaces (ScriptWriter,
 * VideoRenderer, Publisher), so Phase 1 swaps mocks for real adapters
 * without changing this file.
 */
export class ContentPipelineService {
  constructor(
    private readonly contentRepo: BrandScopedContentRepository,
    private readonly brandSlug: string,
    private readonly brandNiche: string,
    private readonly brandAudience: Audience,
    private readonly brandRenderStyle: string | null,
    private readonly scriptWriter: ScriptWriter,
    private readonly videoRenderer: VideoRenderer,
    private readonly publisher: Publisher,
  ) {}

  async intake(topic: string, platform: Platform) {
    return this.contentRepo.create({
      platform,
      topic,
      madeForKids: this.brandAudience === 'MADE_FOR_KIDS',
    });
  }

  async generateScript(contentItemId: string) {
    const item = await this.contentRepo.findById(contentItemId);
    const scriptText = await this.scriptWriter.writeScript(item.topic, this.brandNiche, this.brandAudience);
    return this.contentRepo.setStatus(contentItemId, 'SCRIPT_READY', { scriptText });
  }

  async render(contentItemId: string) {
    const item = await this.contentRepo.findById(contentItemId);
    if (!item.scriptText) throw new Error(`Content item ${contentItemId} has no script yet`);
    const assetPath = await this.videoRenderer.render(item.scriptText, this.brandSlug, contentItemId, this.brandRenderStyle);
    return this.contentRepo.setStatus(contentItemId, 'RENDERED', { assetPath });
  }

  async submitForApproval(contentItemId: string) {
    return this.contentRepo.setStatus(contentItemId, 'PENDING_APPROVAL');
  }

  /** Call only after ApprovalService has set status to APPROVED. */
  async publish(contentItemId: string) {
    const item = await this.contentRepo.findById(contentItemId);
    if (item.status !== 'APPROVED') {
      throw new Error(`Content item ${contentItemId} is "${item.status}", not approved for publish`);
    }
    if (!item.assetPath) throw new Error(`Content item ${contentItemId} has no rendered asset`);

    try {
      const result = await this.publisher.publish({
        brandSlug: this.brandSlug,
        topic: item.topic,
        assetPath: item.assetPath,
        madeForKids: item.madeForKids,
      });
      await prisma.publishLog.create({
        data: {
          contentItemId,
          platform: this.publisher.platform,
          externalId: result.externalId,
          url: result.url,
          madeForKids: item.madeForKids,
        },
      });
      return this.contentRepo.setStatus(contentItemId, 'PUBLISHED', { publishedUrl: result.url });
    } catch (err) {
      await this.contentRepo.setStatus(contentItemId, 'FAILED');
      throw err;
    }
  }
}
