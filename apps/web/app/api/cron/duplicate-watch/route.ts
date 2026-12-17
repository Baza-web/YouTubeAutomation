import { NextResponse, type NextRequest } from 'next/server';
import { runDuplicateWatch } from '@baza/api';

/**
 * Double-post Watch, every 15 minutes (vercel.json): finds the same video
 * posted more than once on a brand's YouTube / Instagram / Facebook, keeps
 * the scheduled copy and removes the extras (or, where the platform does
 * not allow that, tells the owner on the video's card). Same CRON_SECRET
 * guard as the other cron routes.
 */
export const runtime = 'nodejs';
export const maxDuration = 300;

export async function GET(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    return NextResponse.json({ error: 'CRON_SECRET is not set — refusing to run unauthenticated.' }, { status: 503 });
  }
  if (request.headers.get('authorization') !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const reports = await runDuplicateWatch({ apply: true });
  const removed = reports.flatMap((r) => r.groups.flatMap((g) => g.extras)).filter((e) => e.outcome === 'removed').length;
  return NextResponse.json({ checked: reports.length, removed, errors: reports.filter((r) => r.error).map((r) => `${r.brand} ${r.platform}: ${r.error}`) });
}
