import { parseArgs } from 'node:util';
import { prisma } from '../prisma/client.js';
import { brandService, buildAgentPipelineForBrand } from '../bootstrap.js';

/**
 * The one mandatory human step in "creating to publishing" — see
 * ApprovalService and docs/roadmap.md's ground rules: nothing publishes
 * on AI judgment alone, ever, including here. A made-for-kids item will
 * refuse to approve without --note confirming the compliance checklist.
 *
 * Usage: npm run agent:approve -- --id=<contentItemId> --by=you --note="..." [--reject]
 */
async function main() {
  const { values } = parseArgs({
    options: {
      id: { type: 'string' },
      by: { type: 'string', default: 'operator' },
      note: { type: 'string' },
      reject: { type: 'boolean', default: false },
    },
  });
  if (!values.id) {
    console.error('Usage: npm run agent:approve -- --id=<contentItemId> [--by=you] [--note="..."] [--reject]');
    process.exitCode = 1;
    return;
  }

  const contentItem = await prisma.contentItem.findUnique({ where: { id: values.id } });
  if (!contentItem) throw new Error(`No content item "${values.id}"`);
  const brand = await brandService.getById(contentItem.brandId);

  const { approval } = await buildAgentPipelineForBrand({
    id: brand.id,
    slug: brand.slug,
    niche: brand.niche,
    audience: brand.audience as 'MADE_FOR_KIDS' | 'GENERAL',
    renderStyle: brand.renderStyle,
  });

  const decision = values.reject ? 'REJECTED' : 'APPROVED';
  const item = await approval.decide(values.id, decision, values.by, values.note);
  console.log(`[${decision.toLowerCase()}] ${item.id} status=${item.status}`);
  if (decision === 'APPROVED') {
    console.log(`\nNext: npm run agent:publish -- --id=${item.id}`);
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
