import { cookies } from 'next/headers';
import { brandService } from '@baza/api';
import { TENANT_SESSION_COOKIE, verifyTenantSessionCookieValue } from './tenant-session';

/**
 * Resolves which Account the current request acts as: the logged-in
 * business if a valid tenant session cookie is present, otherwise the
 * house account (basith@yt.com) — preserving the no-login dashboard at "/"
 * for the house account's own brands exactly as it worked before tenant
 * login existed.
 */
export async function resolveRequestAccountId(): Promise<string> {
  const cookieStore = await cookies();
  const tenantAccountId = verifyTenantSessionCookieValue(cookieStore.get(TENANT_SESSION_COOKIE)?.value);
  if (tenantAccountId) return tenantAccountId;
  return brandService.getHouseAccountId();
}

/** Null when the request is the house (no-login) context, not a logged-in tenant. */
export async function resolveTenantAccountId(): Promise<string | null> {
  const cookieStore = await cookies();
  return verifyTenantSessionCookieValue(cookieStore.get(TENANT_SESSION_COOKIE)?.value);
}
