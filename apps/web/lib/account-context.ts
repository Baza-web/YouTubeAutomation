import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { brandService, prisma } from '@baza/api';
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
  const tenantAccountId = await existingAccountId(verifyTenantSessionCookieValue(cookieStore.get(TENANT_SESSION_COOKIE)?.value));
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
  return existingAccountId(verifyTenantSessionCookieValue(cookieStore.get(TENANT_SESSION_COOKIE)?.value));
}

/**
 * A sign-in cookie stays valid for a week, but the business it names can be
 * deleted in that time (Delete account, or the owner removing it). A cookie
 * for a business that no longer exists counts as "not signed in", on every
 * device, from the moment the business is gone.
 */
async function existingAccountId(accountId: string | null): Promise<string | null> {
  if (!accountId) return null;
  const account = await prisma.account.findUnique({ where: { id: accountId }, select: { id: true } });
  return account?.id ?? null;
}

/**
 * The owner's own (house) business when the owner is signed in and is not
 * acting as a signed-in business; null for everyone else. Used for things
 * only the owner gets, such as the post alert bell.
 */
export async function resolveOwnerAccountId(): Promise<string | null> {
  const cookieStore = await cookies();
  if (!verifyAdminSessionCookieValue(cookieStore.get(ADMIN_SESSION_COOKIE)?.value)) return null;
  if (await resolveTenantAccountId()) return null;
  return brandService.getHouseAccountId();
}
