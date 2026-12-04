import { parseArgs } from 'node:util';
import type { Platform } from '@baza/shared';
import { prisma } from '../prisma/client.js';
import { brandService, buildAgentPipelineForBrand } from '../bootstrap.js';

/**
 * The "creating" half of "give instructions, the agent does the needful
 * from creating to publishing": one instruction (a brand + a topic) runs
 * intake -> script -> render -> submit-for-approval. It deliberately stops
 * there — see docs/phase1-publishing.md for why approval stays a separate,
 * human-run step even in the agent flow.
 *
 * Usage: npm run agent:create -- --brand=tiny-tunes --topic="Five Little Ducks"
 */
async function main() {
  const { values } = parseArgs({
    options: {
      brand: { type: 'string' },
      topic: { type: 'string' },
      platform: { type: 'string' },
    },
  });
  if (!values.brand || !values.topic) {
    console.error('Usage: npm run agent:create -- --brand=<slug> --topic="<topic>" [--platform=YOUTUBE]');
    process.exitCode = 1;
    return;
  }

  const brand = await brandService.getBySlug(values.brand);
  const enabledPlatforms: string[] = JSON.parse(brand.enabledPlatforms);
  const platform = values.platform ?? enabledPlatforms[0];
  if (!platform) throw new Error(`Brand "${brand.slug}" has no enabled platforms`);
  if (!enabledPlatforms.includes(platform)) {
    throw new Error(`Brand "${brand.slug}" does not have "${platform}" enabled (enabled: ${enabledPlatforms.join(', ')})`);
  }

  const { pipeline } = await buildAgentPipelineForBrand({
    id: brand.id,
    slug: brand.slug,
    niche: brand.niche,
    audience: brand.audience as 'MADE_FOR_KIDS' | 'GENERAL',
    renderStyle: brand.renderStyle,
  });

  let item = await pipeline.intake(values.topic, platform as Platform);
  console.log(`[intake] ${item.id} madeForKids=${item.madeForKids} platform=${item.platform}`);

  item = await pipeline.generateScript(item.id);
  console.log(`[script] status=${item.status}\n--- script ---\n${item.scriptText}\n--------------`);

  item = await pipeline.render(item.id);
  console.log(`[render] status=${item.status} asset=${item.assetPath}`);

  item = await pipeline.submitForApproval(item.id);
  console.log(`[submit] status=${item.status}`);
  console.log(
    `\nNext: a human reviews this and runs\n` +
      `  npm run agent:approve -- --id=${item.id} --note="<compliance note>"\n` +
      `before it can publish.`,
  );
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
