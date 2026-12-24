import { NextResponse } from 'next/server';
import { listAlerts, markAlertsRead } from '@baza/api';
import { accountIdIfAllowed } from '../../../lib/account-context';

export const dynamic = 'force-dynamic';

/** A business's post alerts (bell at the top of the site), for its owner. Nobody else gets them. */
export async function GET() {
  const accountId = await accountIdIfAllowed('own');
  if (!accountId) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  return NextResponse.json(await listAlerts(accountId), { headers: { 'Cache-Control': 'no-store' } });
}

/** Opening the bell marks the alerts as read. */
export async function POST() {
  const accountId = await accountIdIfAllowed('own');
  if (!accountId) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  await markAlertsRead(accountId);
  return NextResponse.json({ ok: true });
}
