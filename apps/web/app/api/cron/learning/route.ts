import { NextResponse, type NextRequest } from 'next/server';
import { runLearningPass } from '@baza/api';

// Each brand with something new waits on one Claude answer; several brands run at a time.
export const maxDuration = 300;

/**
 * The learning agent's hourly pass (see vercel.json). For every AI Studio
 * brand: take the day-after reading of each video posted a day ago, and
 * when a new reading came in, compare all of the brand's posted videos and
 * write down why the stronger ones did better — the note the next idea and
 * script are written from (agents/performance-learning.ts). Read-only on
 * every platform. Same CRON_SECRET guard as the other cron routes.
 */
export async function GET(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    return NextResponse.json({ error: 'CRON_SECRET is not set — refusing to run unauthenticated.' }, { status: 503 });
  }
  if (request.headers.get('authorization') !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const results = await runLearningPass(240_000);
  return NextResponse.json({ ranAt: new Date().toISOString(), results });
}
