import { NextResponse, type NextRequest } from 'next/server';
import { prisma, brandService, moodboardService, buildAgentPipelineForBrand } from '@baza/api';
import type { MoodboardContext } from '@baza/api';
import type { Audience } from '@baza/shared';

const IDEAS_PER_BRAND_PER_RUN = 2;

// Each idea runs a full script-write + (optional Drive-clip download) +
// ffmpeg render; the platform's default serverless timeout (far under a
// minute) isn't enough once a couple of brands/ideas are in play. Matches
// the brands/[slug] page's own render-step budget — see its comment.
export const maxDuration = 180;

/**
 * Vercel Cron hits this on a schedule (see vercel.json) so ideas keep
 * flowing without anyone clicking "Brainstorm ideas now" — "keep going"
 * instead of a one-off manual run. Only brands with a moodboard are run;
 * a brand with no moodboard yet is silently skipped, not an error.
 *
 * Guarded by CRON_SECRET: Vercel sends it as `Authorization: Bearer
 * <CRON_SECRET>` on scheduled invocations (see
 * https://vercel.com/docs/cron-jobs/manage-cron-jobs#securing-cron-jobs).
 * Refuses every request until that env var is set, rather than running
 * unauthenticated and letting anyone trigger paid AI calls for free.
 */
export async function GET(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    return NextResponse.json({ error: 'CRON_SECRET is not set — refusing to run unauthenticated.' }, { status: 503 });
  }
  if (request.headers.get('authorization') !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const brandsWithMoodboard = await prisma.brand.findMany({ where: { moodboard: { isNot: null } } });

  const results = await Promise.all(
    brandsWithMoodboard.map(async (brand) => {
      try {
        const moodboard = await moodboardService.get(brand.id);
        if (!moodboard) return { brand: brand.slug, skipped: true };

        const context: MoodboardContext = {
          niche: brand.niche,
          audience: brand.audience as MoodboardContext['audience'],
          enabledPlatforms: JSON.parse(brand.enabledPlatforms),
          toneNotes: moodboard.toneNotes,
          contentPillars: JSON.parse(moodboard.contentPillars),
          competitorLinks: JSON.parse(moodboard.competitorLinks),
        };

        const full = await brandService.getById(brand.id);
        const { pipeline } = await buildAgentPipelineForBrand({
          id: full.id,
          slug: full.slug,
          niche: full.niche,
          audience: full.audience as Audience,
          renderStyle: full.renderStyle,
          // Previously omitted here — cron-triggered renders were silently
          // ignoring both opt-ins and always falling back to Pixabay/gradient
          // regardless of what the brand actually has configured.
          useAiBackground: full.useAiBackground,
          driveFolderId: full.driveFolderId,
        });
        const created = await pipeline.brainstorm(context, IDEAS_PER_BRAND_PER_RUN);

        // Rendering is its own step (see pipeline.service.ts) so brainstorm
        // itself stays fast and reliable. Catch up on the backlog here too,
        // one item at a time so a slow real render never risks this whole
        // cron tick's time budget — the next tick picks up wherever this
        // one left off.
        const oldestScriptReady = await prisma.contentItem.findFirst({
          where: { brandId: brand.id, status: 'SCRIPT_READY' },
          orderBy: { createdAt: 'asc' },
        });
        let rendered = 0;
        if (oldestScriptReady) {
          await pipeline.renderAndSubmit(oldestScriptReady.id);
          rendered = 1;
        }

        return { brand: brand.slug, created: created.length, rendered };
      } catch (err) {
        return { brand: brand.slug, error: err instanceof Error ? err.message : String(err) };
      }
    }),
  );

  return NextResponse.json({ ranAt: new Date().toISOString(), results });
}
