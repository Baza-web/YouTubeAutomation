import { NextResponse, type NextRequest } from 'next/server';
import { bestTimeService } from '@baza/api';

// Reads each brand's connected accounts for their own numbers and, when an
// account's evidence changed, asks for a ruling — several brands at a time.
export const maxDuration = 300;

/**
 * The timing agent's round-the-clock pass (hourly, see vercel.json). Each
 * pass measures the videos published a day ago, reads again any account
 * not looked at for a few hours, has general research and the account's own
 * numbers argued out when the evidence changed, and places or re-places
 * scheduled videos. Read-only on every platform. Brands looked at longest
 * ago go first, so a pass that hits the time budget picks up the rest on
 * the next one.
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

  const results = await bestTimeService.runPass(230_000);
  return NextResponse.json({ ranAt: new Date().toISOString(), results });
}
