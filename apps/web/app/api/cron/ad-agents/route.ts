import { NextResponse, type NextRequest } from 'next/server';
import { advertisementsEnabled, runAdAgentPass } from '@baza/api/advertisements';

// A web-searching agent run can take about two minutes.
export const maxDuration = 300;

/**
 * The advertisement agents' background pass (hourly, see vercel.json). Each
 * pass runs at most two brand/agent pairs that have gone longest without a
 * run (weekly per brand by default), research before brainstorming. The
 * agents only write advice; each business has a daily run limit. Does
 * nothing while the Advertisements module is switched off.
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
  if (!advertisementsEnabled()) return NextResponse.json({ ranAt: new Date().toISOString(), skipped: 'Advertisements is switched off.' });

  const results = await runAdAgentPass(280_000);
  return NextResponse.json({
    ranAt: new Date().toISOString(),
    results: results.map((r) => ({ brandId: r.brandId, agent: r.agent, result: typeof r.result === 'string' ? r.result : { status: r.result.status, saved: r.result.saved } })),
  });
}
