import { prisma } from '../prisma/client.js';
import { seedBrands, buildPipelineForBrand } from '../bootstrap.js';

/**
 * Phase 0 acceptance scenario: one brand, one platform, one content item,
 * all the way from idea to "published", with a human approval in between.
 * Run with `npm run demo` (from repo root) or `npm run demo --workspace apps/api`.
 */
async function main() {
  const { brandA } = await seedBrands();
  console.log(
    `[seed] Brand registered: ${brandA.name} (${brandA.slug}) ` +
      `audience=${brandA.audience} renderStyle=${brandA.renderStyle}`,
  );

  const { pipeline, approval, contentRepo } = buildPipelineForBrand({
    id: brandA.id,
    slug: brandA.slug,
    niche: brandA.niche,
    audience: brandA.audience as 'MADE_FOR_KIDS' | 'GENERAL',
    renderStyle: brandA.renderStyle,
  });

  let item = await pipeline.intake('Five Little Ducks — counting song', 'YOUTUBE');
  console.log(
    `[intake]  ${item.id} status=${item.status} topic="${item.topic}" madeForKids=${item.madeForKids}`,
  );

  item = await pipeline.generateScript(item.id);
  console.log(`[script]  status=${item.status}\n--- script ---\n${item.scriptText}\n--------------`);

  item = await pipeline.render(item.id);
  console.log(`[render]  status=${item.status} asset=${item.assetPath}`);

  item = await pipeline.submitForApproval(item.id);
  console.log(`[submit]  status=${item.status}`);

  item = await approval.decide(
    item.id,
    'APPROVED',
    'demo-operator',
    'On-brand; made-for-kids checklist reviewed (no personalized ads/comments/cards on upload).',
  );
  console.log(`[approve] status=${item.status}`);

  item = await pipeline.publish(item.id);
  console.log(`[publish] status=${item.status} url=${item.publishedUrl}`);

  const allForBrand = await contentRepo.listForBrand();
  console.log(
    `\n[acceptance] ${allForBrand.length} content item(s) for brand "${brandA.slug}"; ` +
      `latest status: ${allForBrand[allForBrand.length - 1]?.status}`,
  );
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
