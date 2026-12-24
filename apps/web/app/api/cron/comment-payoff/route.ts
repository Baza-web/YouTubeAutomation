import { NextResponse, type NextRequest } from 'next/server';
import { runPayoffPass } from '@baza/api';

export const maxDuration = 300;

/**
 * Hourly (see vercel.json): goes back to the comments the app posted and
 * reads what came of them (agents/comment-payoff.ts). Read-only on every
 * platform. Same CRON_SECRET guard as the other cron routes.
 */
export async function GET(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    return NextResponse.json({ error: 'CRON_SECRET is not set — refusing to run unauthenticated.' }, { status: 503 });
  }
  if (request.headers.get('authorization') !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const results = await runPayoffPass(240_000);
  return NextResponse.json({ ranAt: new Date().toISOString(), results });
}
