import { NextResponse, type NextRequest } from 'next/server';
import { bestTimeService } from '@baza/api';

// Reads each brand's connected accounts for their own numbers and asks the
// AI analyst once per brand — a few seconds each, many brands.
export const maxDuration = 300;

/**
 * The timing agent's daily research run (see vercel.json): rebuilds every
 * brand's best-time profiles so the hours it schedules into follow what the
 * accounts themselves show, not a fixed table. Read-only on every platform.
 * Brands researched longest ago go first, so a run that hits the time
 * budget picks up the rest the next day.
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

  const results = await bestTimeService.researchAll(240_000);
  // Anything scheduled before the first research ran is placed now.
  const retimed = (await bestTimeService.optimizeAll()).length;
  return NextResponse.json({ ranAt: new Date().toISOString(), results, retimed });
}
