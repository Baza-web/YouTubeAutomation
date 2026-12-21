import { NextResponse, type NextRequest } from 'next/server';
import { runReviewPass } from '@baza/api';

export const maxDuration = 300;

/**
 * The comment review agent's hourly round (see vercel.json), only for brands
 * whose owner switched it on: reviews new engagement drafts and posts the
 * good ones in the brand's best hours (agents/comment-review-agent.ts).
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
  const results = await runReviewPass(240_000);
  return NextResponse.json({ ranAt: new Date().toISOString(), results });
}
