import { NextResponse, type NextRequest } from 'next/server';
import { accountErasureService } from '@baza/api';
import { webErasureHandlers } from '../../../../lib/erasure-handlers';

export const maxDuration = 60;

/**
 * Finishes the clean-up after "Delete account" or "Delete brand" (hourly,
 * see vercel.json): sign-ins still held by Composio, stored files, a Stripe
 * subscription. The rows themselves are already gone by the time a task
 * exists; this only removes what lived outside the database, and only what
 * the erasure wrote down. With nothing waiting it does nothing.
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

  const summary = await accountErasureService.processPending(45_000, webErasureHandlers());
  return NextResponse.json({ ranAt: new Date().toISOString(), ...summary });
}
