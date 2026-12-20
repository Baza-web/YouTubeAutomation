import { NextResponse, type NextRequest } from 'next/server';
import { runReachPass } from '@baza/api';

// Each reach check downloads one video and waits on one Claude answer.
export const maxDuration = 300;

/**
 * The reach agent's hourly pass (see vercel.json), Human Studio brands. For
 * each: a reach check on waiting videos that have none (real opening frames
 * plus caption: a stronger hook line, a search-friendly caption, tips), a
 * two-days-after reading of each Instagram post (reach, shares, saves, watch
 * time), and, when a new reading came in, what reached non-followers
 * (agents/reach-agent.ts). Read-only on every platform; nothing is posted.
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
  const results = await runReachPass(240_000);
  return NextResponse.json({ ranAt: new Date().toISOString(), results });
}
