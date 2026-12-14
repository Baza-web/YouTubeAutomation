import {
  adOverview,
  budgetSummary,
  listAdAccounts,
  listApprovals,
  listCampaigns,
  listLeads,
  periodOf,
  reconciliation,
} from '@baza/api/advertisements';
import { tryAdActor } from '../../../../lib/ad-actor';

export const dynamic = 'force-dynamic';

/**
 * Read-only JSON for the Advertisements module, for the signed-in business
 * only. Same checks as the pages: the actor comes from the sign-in cookie,
 * a brand id in the query is verified by the service, and anything not
 * allowed is "not found". Changes go through the pages' server actions.
 *
 *   GET /api/advertisements/overview?period=2026-12
 *   GET /api/advertisements/accounts?brand=<id>
 *   GET /api/advertisements/campaigns?brand=<id>&status=DRAFT
 *   GET /api/advertisements/approvals?status=PENDING
 *   GET /api/advertisements/budgets?period=2026-12&brand=<id>
 *   GET /api/advertisements/reconciliation?period=2026-12
 *   GET /api/advertisements/leads?brand=<id>&stage=NEW
 */
export async function GET(request: Request, { params }: { params: Promise<{ resource: string }> }) {
  const actor = await tryAdActor();
  if (!actor) return Response.json({ error: 'Not found' }, { status: 404 });
  const { resource } = await params;
  const q = new URL(request.url).searchParams;
  const brandId = q.get('brand') || undefined;
  const period = q.get('period') || periodOf(new Date());
  try {
    switch (resource) {
      case 'overview':
        return Response.json(await adOverview(actor, { brandId, period }));
      case 'accounts':
        return Response.json(await listAdAccounts(actor, brandId));
      case 'campaigns':
        return Response.json(await listCampaigns(actor, { brandId, status: q.get('status') || undefined }));
      case 'approvals':
        return Response.json(await listApprovals(actor, { brandId, status: q.get('status') || undefined }));
      case 'budgets':
        return Response.json(await budgetSummary(actor, period, brandId));
      case 'reconciliation':
        return Response.json(await reconciliation(actor, period, brandId));
      case 'leads':
        return Response.json(await listLeads(actor, { brandId, stage: q.get('stage') || undefined }));
      default:
        return Response.json({ error: 'Not found' }, { status: 404 });
    }
  } catch (err) {
    const name = (err as Error).name;
    if (name === 'AdAccessError') return Response.json({ error: 'Not found' }, { status: 404 });
    if (name === 'AdRuleError') return Response.json({ error: (err as Error).message }, { status: 400 });
    console.error('[advertisements] api failed:', name);
    return Response.json({ error: 'Something went wrong' }, { status: 500 });
  }
}
