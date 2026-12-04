import { parseArgs } from 'node:util';
import { prisma } from '../prisma/client.js';
import { brandService, buildAgentPipelineForBrand } from '../bootstrap.js';

/**
 * The "publishing" half. Only runs past ContentPipelineService's own
 * check that the item is APPROVED — see pipeline.service.ts. If this
 * brand has a CONNECTED YouTube account (see SocialConnectionService)
 * and a real rendered asset, this makes a real upload to that account;
 * otherwise it falls back to MockYouTubePublisher, logged plainly either
 * way, never silently.
 *
 * Usage: npm run agent:publish -- --id=<contentItemId>
 */
async function main() {
  const { values } = parseArgs({ options: { id: { type: 'string' } } });
  if (!values.id) {
    console.error('Usage: npm run agent:publish -- --id=<contentItemId>');
    process.exitCode = 1;
    return;
  }

  const contentItem = await prisma.contentItem.findUnique({ where: { id: values.id } });
  if (!contentItem) throw new Error(`No content item "${values.id}"`);
  const brand = await brandService.getById(contentItem.brandId);

  const { pipeline } = await buildAgentPipelineForBrand({
    id: brand.id,
    slug: brand.slug,
    niche: brand.niche,
    audience: brand.audience as 'MADE_FOR_KIDS' | 'GENERAL',
    renderStyle: brand.renderStyle,
  });

  const item = await pipeline.publish(values.id);
  console.log(`[publish] status=${item.status} url=${item.publishedUrl}`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
