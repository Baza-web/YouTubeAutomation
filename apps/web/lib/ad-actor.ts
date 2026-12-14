import { notFound, redirect } from 'next/navigation';
import { advertisementsEnabled, type AdActor } from '@baza/api/advertisements';
import { resolveTenantAccountId, tryResolveRequestAccountId } from './account-context';

/**
 * Who is using the Advertisements pages, built only from the existing
 * signed sign-in cookies. Nothing a browser sends (a brand id in a form,
 * a query string) can widen it: every service call checks the brand
 * against this actor on the server.
 *
 * The site has two kinds of sign-in today: the owner (house account) and a
 * business (tenant). There are no per-staff logins yet, so the owner is
 * SUPER_ADMIN and a business is ADVERTISING_ADMIN of its own brands. The
 * finer staff roles (approver, finance, brand manager…) are enforced by
 * the services and tested, and become reachable once staff logins exist.
 */
export async function tryAdActor(): Promise<AdActor | null> {
  if (!advertisementsEnabled()) return null;
  const accountId = await tryResolveRequestAccountId();
  if (!accountId) return null;
  const tenant = await resolveTenantAccountId();
  return tenant
    ? { accountId, id: `account:${accountId}`, kind: 'USER', role: 'ADVERTISING_ADMIN', brandIds: 'ALL' }
    : { accountId, id: 'owner', kind: 'USER', role: 'SUPER_ADMIN', brandIds: 'ALL' };
}

/** For pages and server actions: 404 while the module is switched off, the sign-in page when signed out. */
export async function requireAdActor(): Promise<AdActor> {
  if (!advertisementsEnabled()) notFound();
  const actor = await tryAdActor();
  if (!actor) redirect('/login');
  return actor;
}
