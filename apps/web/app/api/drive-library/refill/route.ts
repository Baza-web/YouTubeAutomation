import { NextResponse, type NextRequest } from 'next/server';
import { DRIVE_PULL_LIMIT, endReshuffleFill, fillAiStudioForBrand, prisma, topUpDriveLibrary } from '@baza/api';
import { tryResolveRequestAccountId } from '../../../../lib/account-context';

// Each clip is downloaded, captioned and polished — a couple per call.
export const maxDuration = 180;

/** Clips loaded by one call; the brand page calls again until the list is full. */
const CLIPS_PER_CALL = 2;
const CALL_BUDGET_MS = 90_000;

/**
 * After "Reshuffle", the brand page calls this while it is open to bring
 * in the replacement videos (reshuffle.tsx).
 *
 * Human Studio: a couple of clips per call, by the same routine as "Pull
 * from Drive". AI Studio: one video per call, made from the brand's next
 * written idea (fillAiStudio). Either way the cap is 20 waiting videos per
 * brand, it only works for the signed-in business's own brand, and only
 * while a reshuffle is being filled. Nothing here approves, rejects or
 * posts anything.
 */
export async function POST(request: NextRequest) {
  const accountId = await tryResolveRequestAccountId();
  if (!accountId) return NextResponse.json({ error: 'Sign in first.' }, { status: 401 });

  let brandId = '';
  try {
    brandId = String(((await request.json()) as { brandId?: unknown }).brandId ?? '');
  } catch {
    brandId = '';
  }
  const brand = brandId ? await prisma.brand.findUnique({ where: { id: brandId } }) : null;
  // Another business's brand reads exactly like one that does not exist.
  if (!brand || brand.accountId !== accountId) return NextResponse.json({ error: 'Brand not found.' }, { status: 404 });

  const waitingNow = await prisma.contentItem.count({ where: { brandId: brand.id, status: 'PENDING_APPROVAL' } });
  if (!brand.reshuffleFillUntil || brand.reshuffleFillUntil < new Date()) {
    return NextResponse.json({ state: 'idle', waiting: waitingNow, limit: DRIVE_PULL_LIMIT });
  }

  if (brand.contentMode === 'AUTOMATED') {
    try {
      const result = await fillAiStudioForBrand(brand);
      if (result.state === 'full') {
        await endReshuffleFill(brand.id);
        return NextResponse.json({ state: 'full', waiting: result.waiting, limit: DRIVE_PULL_LIMIT });
      }
      // `loaded` and `setAside` are what the page counts as progress: a
      // finished video, or a batch of new ideas to make videos from.
      return NextResponse.json({
        state: 'loading',
        loaded: result.made,
        setAside: 0,
        ideas: result.ideas,
        failed: result.failed,
        waiting: result.waiting,
        limit: DRIVE_PULL_LIMIT,
      });
    } catch (err) {
      console.error('[drive-library/refill] AI Studio step failed', brand.slug, err);
      return NextResponse.json({ state: 'error', waiting: waitingNow, limit: DRIVE_PULL_LIMIT }, { status: 500 });
    }
  }
  if (brand.contentMode !== 'DRIVE_LIBRARY') {
    await endReshuffleFill(brand.id);
    return NextResponse.json({ state: 'idle', waiting: waitingNow, limit: DRIVE_PULL_LIMIT });
  }

  try {
    const result = await topUpDriveLibrary(brand, { maxClips: CLIPS_PER_CALL, budgetMs: CALL_BUDGET_MS });
    if (result.skipped) {
      await endReshuffleFill(brand.id);
      return NextResponse.json({ state: 'cannot-load', reason: result.skipped, waiting: result.waiting, limit: DRIVE_PULL_LIMIT });
    }
    if (result.full) {
      await endReshuffleFill(brand.id);
      return NextResponse.json({ state: 'full', waiting: result.waiting, limit: DRIVE_PULL_LIMIT });
    }
    // Nothing loaded, nothing set aside and nothing left in line: the
    // folder has no more videos to offer for now.
    if (result.loaded === 0 && result.setAside === 0 && (result.inLine ?? 0) === 0) {
      await endReshuffleFill(brand.id);
      return NextResponse.json({ state: 'ran-out', waiting: result.waiting, limit: DRIVE_PULL_LIMIT });
    }
    return NextResponse.json({ state: 'loading', loaded: result.loaded, setAside: result.setAside, waiting: result.waiting, limit: DRIVE_PULL_LIMIT });
  } catch (err) {
    console.error('[drive-library/refill] failed', brand.slug, err);
    return NextResponse.json({ state: 'error', waiting: waitingNow, limit: DRIVE_PULL_LIMIT }, { status: 500 });
  }
}
