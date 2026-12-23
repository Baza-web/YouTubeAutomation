import { NextResponse, type NextRequest } from 'next/server';
import { removePostedDriveVideos } from '@baza/api';

export const maxDuration = 60;

/**
 * Once an hour (see vercel.json): removes the site's stored copy of Drive
 * videos posted or rejected more than 30 days ago. Never touches Google Drive, and
 * never an AI Studio video. Same CRON_SECRET guard as the other cron routes.
 */
export async function GET(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    return NextResponse.json({ error: 'CRON_SECRET is not set — refusing to run unauthenticated.' }, { status: 503 });
  }
  if (request.headers.get('authorization') !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const summary = await removePostedDriveVideos(45_000);
  return NextResponse.json({ ranAt: new Date().toISOString(), ...summary });
}
