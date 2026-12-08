import { NextResponse, type NextRequest } from 'next/server';
import { runNichePass } from '@baza/api';

// Downloads clips, pulls a few stills from each and has them judged —
// several brands at a time.
export const maxDuration = 300;

/**
 * The niche agent's round (every 15 minutes, see vercel.json) — Human
 * Studio brands only. Each round lists every brand's Drive folder for new
 * files, looks at the clips nobody has checked yet, keeps the ones that
 * match the brand's niche first in line, sets the rest aside on the "Not
 * on topic" list, flags any off-niche clip already waiting for approval,
 * and loads a couple of matching clips when the review list has room. It
 * never rejects, publishes or approves anything, and never changes a file
 * in Drive. Brands checked longest ago go first.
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

  const results = await runNichePass(230_000);
  return NextResponse.json({ ranAt: new Date().toISOString(), results });
}
