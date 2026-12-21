import { NextResponse, type NextRequest } from 'next/server';
import { runFreedomPass, runManagerPass, runMemoryPass } from '@baza/api';

export const maxDuration = 300;

/**
 * The manager agent's hourly round (see vercel.json):
 *  1. brand memory — rewrites a brand's shared memory when something new happened (agents/brand-memory.ts),
 *  2. earned freedom — updates each brand's trust level; only brands whose owner
 *     switched it on may have one video a day approved by the agent (agents/earned-freedom.ts),
 *  3. the daily brief — once a day per account, after 7 in the morning (agents/manager-brief.ts).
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
  const started = Date.now();
  const left = () => Math.max(10_000, 270_000 - (Date.now() - started));
  const memory = await runMemoryPass(110_000).catch((err) => ({ error: String(err) }));
  const freedom = await runFreedomPass(Math.min(40_000, left())).catch((err) => ({ error: String(err) }));
  const briefs = await runManagerPass(left()).catch((err) => ({ error: String(err) }));
  return NextResponse.json({ ranAt: new Date().toISOString(), memory, freedom, briefs });
}
