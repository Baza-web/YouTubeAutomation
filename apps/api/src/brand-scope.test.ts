import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from './prisma/client.js';
import { seedBrands, buildPipelineForBrand } from './bootstrap.js';
import {
  BrandContext,
  BrandScopedContentRepository,
  CrossBrandAccessError,
} from './common/tenancy/brand-scoped.repository.js';

// Phase 0's acceptance scenario for isolation, same role as GemLab's #18
// "cross-tenant isolation": for every brand-scoped operation, one brand
// must never be able to read, list, or mutate another brand's content,
// even by guessing a real id.
test('a brand cannot read, list, or mutate another brand\'s content item', async () => {
  const { brandA, brandB } = await seedBrands();

  const { pipeline: pipelineA } = buildPipelineForBrand({
    id: brandA.id,
    slug: brandA.slug,
    niche: brandA.niche,
  });
  const itemA = await pipelineA.intake('Brand A exclusive topic', 'YOUTUBE');

  const repoB = new BrandScopedContentRepository(new BrandContext(brandB.id));

  await assert.rejects(() => repoB.findById(itemA.id), CrossBrandAccessError);
  await assert.rejects(() => repoB.setStatus(itemA.id, 'APPROVED'), CrossBrandAccessError);

  const brandBContent = await repoB.listForBrand();
  assert.ok(
    !brandBContent.some((item) => item.id === itemA.id),
    "Brand B's content list must never include Brand A's content item",
  );
});

after(() => prisma.$disconnect());
