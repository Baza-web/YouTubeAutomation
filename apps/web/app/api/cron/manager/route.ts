import { NextResponse, type NextRequest } from 'next/server';
import { runExperimentPass, runFreedomPass, runGuidePass, runManagerPass, runMemoryPass } from '@baza/api';

export const maxDuration = 300;

/**
 * The manager agent's hourly round (see vercel.json):
 *  1. the daily brief — once a day per account, after 7 in the morning (agents/manager-brief.ts),
 *     first, so it never waits behind a long memory round,
 *  2. earned freedom — updates each brand's trust level; only brands whose owner
 *     switched it on may have one video a day approved by the agent (agents/earned-freedom.ts),
 *  3. caption tests — ends the ones that have their answer (agents/experiments.ts),
 *  4. marketing guides — suggests one for Human Studio brands without any; it waits for a person (agents/marketing-guide-writer.ts),
 *  5. brand memory — rewrites a brand's shared memory when something new happened (agents/brand-memory.ts).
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
  const left = () => 270_000 - (Date.now() - started);
  const briefs = await runManagerPass(150_000).catch((err) => ({ error: String(err) }));
  const freedom = await runFreedomPass(Math.max(5_000, Math.min(40_000, left()))).catch((err) => ({ error: String(err) }));
  const experiments = await runExperimentPass().catch((err) => ({ error: String(err) }));
  // One round of suggestions takes up to 90 seconds; skipped when that no longer fits.
  const guides = left() > 100_000 ? await runGuidePass().catch((err) => ({ error: String(err) })) : [];
  // A memory batch can take about a minute, so a new one starts only with that much time left.
  const memory = await runMemoryPass(Math.max(0, left() - 90_000)).catch((err) => ({ error: String(err) }));
  return NextResponse.json({ ranAt: new Date().toISOString(), briefs, freedom, experiments, guides, memory });
}
