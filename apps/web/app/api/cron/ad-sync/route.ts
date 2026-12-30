import { NextResponse, type NextRequest } from 'next/server';
import { advertisementsEnabled, runAdSyncPass, runDecisionPass } from '@baza/api/advertisements';

export const maxDuration = 300;

/**
 * Hourly read-only sync of what runs on each brand's Meta ad accounts
 * (campaigns, ads, 30 days of daily numbers), through each brand's own
 * Facebook login. Stalest accounts first, within the time budget. Nothing
 * is ever changed on Meta. Does nothing while Advertisements is off.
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

  const results = await runAdSyncPass({ budgetMs: 200_000 });
  // Then the ads panel's suggestions, from the fresh numbers (panel.service.ts).
  const decisions = await runDecisionPass();
  return NextResponse.json({
    ranAt: new Date().toISOString(),
    decisions,
    results: results.map((r) => ({ adAccountId: r.adAccountId, status: r.status, campaigns: r.campaigns, ads: r.ads, days: r.days })),
  });
}
