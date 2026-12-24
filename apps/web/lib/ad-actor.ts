import { notFound, redirect } from 'next/navigation';
import { advertisementsEnabled, type AdActor, type AdRole } from '@baza/api/advertisements';
import { currentViewer } from './account-context';

/**
 * Who is using the Advertisements pages, built only from the existing
 * signed sign-in cookies. Nothing a browser sends (a brand id in a form,
 * a query string) can widen it: every service call checks the brand
 * against this actor on the server.
 *
 * The platform owner is SUPER_ADMIN, a business's own sign-in is
 * ADVERTISING_ADMIN of its brands, and a staff member gets the ad role that
 * matches their role in the business. A staff id is their own, so nobody
 * approves an ad they asked for themselves.
 */
const STAFF_AD_ROLE: Record<string, AdRole> = {
  OWNER: 'ADVERTISING_ADMIN',
  MANAGER: 'BRAND_ADVERTISING_MANAGER',
  EDITOR: 'CREATIVE_TEAM',
  VIEWER: 'VIEWER',
};

export async function tryAdActor(): Promise<AdActor | null> {
  if (!advertisementsEnabled()) return null;
  const viewer = await currentViewer();
  if (!viewer) return null;
  const base = { accountId: viewer.accountId, kind: 'USER', brandIds: 'ALL' } as const;
  if (viewer.kind === 'PLATFORM') return { ...base, id: 'owner', role: 'SUPER_ADMIN' };
  if (viewer.kind === 'BUSINESS') return { ...base, id: `account:${viewer.accountId}`, role: 'ADVERTISING_ADMIN' };
  return { ...base, id: `staff:${viewer.staffId}`, role: STAFF_AD_ROLE[viewer.role] ?? 'VIEWER' };
}

/** For pages and server actions: 404 while the module is switched off, the sign-in page when signed out. */
export async function requireAdActor(): Promise<AdActor> {
  if (!advertisementsEnabled()) notFound();
  const actor = await tryAdActor();
  if (!actor) redirect('/login');
  return actor;
}
