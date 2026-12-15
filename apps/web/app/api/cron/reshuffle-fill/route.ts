import { NextResponse, type NextRequest } from 'next/server';
import { endReshuffleFill, fillAiStudioForBrand, prisma, topUpDriveLibrary } from '@baza/api';

// One AI Studio video is a real render; a Human Studio clip is a download,
// a caption and a polish. Brands run side by side, so this is the budget
// for the slowest single step.
export const maxDuration = 180;

/**
 * Every 5 minutes (vercel.json): carries on a "Reshuffle" for brands whose
 * owner has closed the page. With no reshuffle being filled anywhere —
 * which is nearly always — it is one small query and nothing else.
 *
 * For each brand still inside its fill window it does exactly what the
 * open page asks for (/api/drive-library/refill): the next video on an AI
 * Studio brand, the next couple of clips on a Human Studio brand. Never
 * past 20 waiting videos, and nothing is approved or posted.
 *
 * Same CRON_SECRET guard as the other cron routes.
 */
export async function GET(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    return NextResponse.json({ error: 'CRON_SECRET is not set — refusing to run unauthenticated.' }, { status: 503 });
  }
  if (request.headers.get('authorization') !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const brands = await prisma.brand.findMany({
    where: { reshuffleFillUntil: { gt: new Date() }, contentMode: { in: ['AUTOMATED', 'DRIVE_LIBRARY'] } },
  });
  const results = await Promise.all(
    brands.map(async (brand) => {
      try {
        if (brand.contentMode === 'AUTOMATED') {
          const step = await fillAiStudioForBrand(brand);
          if (step.state === 'full') await endReshuffleFill(brand.id);
          return { brand: brand.slug, state: step.state, made: step.made, ideas: step.ideas, failed: step.failed, waiting: step.waiting };
        }
        const step = await topUpDriveLibrary(brand, { maxClips: 2, budgetMs: 100_000 });
        const ranOut = !step.skipped && !step.full && step.loaded === 0 && step.setAside === 0 && (step.inLine ?? 0) === 0;
        if (step.skipped || step.full || ranOut) await endReshuffleFill(brand.id);
        return { brand: brand.slug, loaded: step.loaded, waiting: step.waiting, full: step.full, skipped: step.skipped ?? null };
      } catch (err) {
        return { brand: brand.slug, error: err instanceof Error ? err.message : String(err) };
      }
    }),
  );
  return NextResponse.json({ ranAt: new Date().toISOString(), results });
}
