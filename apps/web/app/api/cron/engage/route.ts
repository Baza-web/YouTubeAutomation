import { NextResponse, type NextRequest } from 'next/server';
import { runEngagePass } from '@baza/api';

export const maxDuration = 300;

/**
 * The engagement agent's hourly pass (see vercel.json), Human Studio brands:
 * reads new comments on each brand's own YouTube, Instagram and Facebook
 * posts and drafts replies, and once a day drafts comments for related
 * YouTube videos by other channels (agents/engagement-agent.ts). It only
 * drafts: nothing is posted until the owner presses the button for that one
 * draft. Same CRON_SECRET guard as the other cron routes.
 */
export async function GET(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    return NextResponse.json({ error: 'CRON_SECRET is not set — refusing to run unauthenticated.' }, { status: 503 });
  }
  if (request.headers.get('authorization') !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const results = await runEngagePass(240_000);
  return NextResponse.json({ ranAt: new Date().toISOString(), results });
}
