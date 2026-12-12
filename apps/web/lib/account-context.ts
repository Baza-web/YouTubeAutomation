import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { brandService } from '@baza/api';
import { ADMIN_SESSION_COOKIE, verifyAdminSessionCookieValue } from './admin-session';
import { TENANT_SESSION_COOKIE, verifyTenantSessionCookieValue } from './tenant-session';

/**
 * Which Account the current request acts as, or null when nobody is signed
 * in. A signed-in business acts as itself. The owner's own ("house") brands
 * are reached with the admin sign-in — never by simply having no cookie:
 * the site's address is public, so "no sign-in" has to mean "no access".
 */
export async function tryResolveRequestAccountId(): Promise<string | null> {
  const cookieStore = await cookies();
  const tenantAccountId = verifyTenantSessionCookieValue(cookieStore.get(TENANT_SESSION_COOKIE)?.value);
  if (tenantAccountId) return tenantAccountId;
  if (verifyAdminSessionCookieValue(cookieStore.get(ADMIN_SESSION_COOKIE)?.value)) {
    return brandService.getHouseAccountId();
  }
  return null;
}

/**
 * For pages and server actions: the signed-in Account, or a trip to the
 * sign-in page. Route handlers use tryResolveRequestAccountId and answer
 * "not found"/401 themselves.
 */
export async function resolveRequestAccountId(): Promise<string> {
  const accountId = await tryResolveRequestAccountId();
  if (!accountId) redirect('/login');
  return accountId;
}

/** Null when the request is not a signed-in business (the owner's house context, or nobody). */
export async function resolveTenantAccountId(): Promise<string | null> {
  const cookieStore = await cookies();
  return verifyTenantSessionCookieValue(cookieStore.get(TENANT_SESSION_COOKIE)?.value);
}
