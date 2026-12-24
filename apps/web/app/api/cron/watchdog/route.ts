import { NextResponse, type NextRequest } from 'next/server';
import { listOwnPosts, runWatchdogPass, socialConnectionService } from '@baza/api';

export const maxDuration = 300;

/**
 * The watchdog agent's hourly round (agents/watchdog-agent.ts): looks for
 * repeats, failed or late posts, failed comments, lost connections and
 * agents gone quiet, and tells the owner once per problem. It only reads
 * and reports. Same CRON_SECRET guard as the other cron routes.
 */
export async function GET(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    return NextResponse.json({ error: 'CRON_SECRET is not set — refusing to run unauthenticated.' }, { status: 503 });
  }
  if (request.headers.get('authorization') !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const read = socialConnectionService.isConfigured ? (brandId: string) => socialConnectionService.listForBrand(brandId) : null;
  const rounds = await runWatchdogPass(240_000, read, new Date(), listOwnPosts);
  return NextResponse.json({ ranAt: new Date().toISOString(), rounds });
}
