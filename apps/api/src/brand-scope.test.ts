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
    audience: brandA.audience as 'MADE_FOR_KIDS' | 'GENERAL',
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

// Phase 0's second acceptance scenario: a made-for-kids item (docs/compliance.md)
// cannot be approved with an empty note — the approver must actually record
// that they checked the compliance checklist, not just click a button.
test('a made-for-kids content item cannot be approved without a compliance note', async () => {
  const { brandA } = await seedBrands();
  const { pipeline, approval } = buildPipelineForBrand({
    id: brandA.id,
    slug: brandA.slug,
    niche: brandA.niche,
    audience: brandA.audience as 'MADE_FOR_KIDS' | 'GENERAL',
  });

  let item = await pipeline.intake('Compliance gate test topic', 'YOUTUBE');
  assert.equal(item.madeForKids, true, 'Brand A content must be snapshotted as made-for-kids');
  item = await pipeline.generateScript(item.id);
  item = await pipeline.render(item.id);
  item = await pipeline.submitForApproval(item.id);

  await assert.rejects(() => approval.decide(item.id, 'APPROVED', 'demo-operator'));
  await assert.rejects(() => approval.decide(item.id, 'APPROVED', 'demo-operator', '   '));

  const approved = await approval.decide(
    item.id,
    'APPROVED',
    'demo-operator',
    'Checklist reviewed: no personalized ads/comments on upload.',
  );
  assert.equal(approved.status, 'APPROVED');
});

after(() => prisma.$disconnect());
