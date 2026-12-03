import type { Audience } from '@baza/shared';
import { BrandService } from './brand/brand.service.js';
import { BrandContext, BrandScopedContentRepository } from './common/tenancy/brand-scoped.repository.js';
import { ContentPipelineService } from './pipeline/pipeline.service.js';
import { ApprovalService } from './approval/approval.service.js';
import { MockScriptWriter } from './render/mock-script-writer.js';
import { MockVideoRenderer } from './render/mock-video-renderer.js';
import { MockYouTubePublisher } from './integration/mock-youtube-publisher.js';

export const brandService = new BrandService();

/**
 * Brand A is the one brand Phase 0 actually pushes through the full
 * pipeline. Brand B exists only so the isolation test has a second brand
 * to prove it can't see Brand A's content — it gets no pipeline run here.
 *
 * Brand A is MADE_FOR_KIDS (see docs/compliance.md) — nursery rhymes for
 * under-13s is exactly the FTC's child-directed content test, not a style
 * choice. Brand B is GENERAL: gem/jewelry knowledge content is not
 * directed at children.
 *
 * Brand A's renderStyle is lemo-opuscar's "paper-popup" (pop-up storybook
 * on a real desk, saturated children's-book colour, never neon) — picked
 * from styles/README.md for the nursery-rhyme niche. Brand B has none yet;
 * it isn't being rendered in Phase 0.
 */
export async function seedBrands() {
  const brandA = await brandService.register({
    slug: 'tiny-tunes',
    name: 'Tiny Tunes Studio',
    niche: 'kids nursery rhymes',
    audience: 'MADE_FOR_KIDS',
    renderStyle: 'paper-popup',
    enabledPlatforms: ['YOUTUBE'],
  });
  const brandB = await brandService.register({
    slug: 'gem-and-glow',
    name: 'Gem & Glow',
    niche: 'gem and jewelry knowledge',
    audience: 'GENERAL',
    enabledPlatforms: ['YOUTUBE', 'INSTAGRAM'],
  });
  return { brandA, brandB };
}

export function buildPipelineForBrand(brand: {
  id: string;
  slug: string;
  niche: string;
  audience: Audience;
  renderStyle?: string | null;
}) {
  const ctx = new BrandContext(brand.id);
  const contentRepo = new BrandScopedContentRepository(ctx);
  const pipeline = new ContentPipelineService(
    contentRepo,
    brand.slug,
    brand.niche,
    brand.audience,
    brand.renderStyle ?? null,
    new MockScriptWriter(),
    new MockVideoRenderer(),
    new MockYouTubePublisher(),
  );
  const approval = new ApprovalService(contentRepo);
  return { contentRepo, pipeline, approval };
}
