import { cookies } from 'next/headers';
import { OPEN_COMPANY_COOKIE } from './account-context';
import { ADMIN_SESSION_COOKIE, ADMIN_SESSION_MAX_AGE_SECONDS, createAdminSessionCookieValue } from './admin-session';
import { TENANT_SESSION_COOKIE, TENANT_SESSION_MAX_AGE_SECONDS, createTenantSessionCookieValue, type TenantSession } from './tenant-session';

const options = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' } as const;

/** One browser is one person: signing in as someone always ends whoever was signed in before. */
export async function startTenantSession(session: TenantSession): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.set(TENANT_SESSION_COOKIE, createTenantSessionCookieValue(session), { ...options, maxAge: TENANT_SESSION_MAX_AGE_SECONDS });
  cookieStore.delete(ADMIN_SESSION_COOKIE);
  cookieStore.delete(OPEN_COMPANY_COOKIE);
}

export async function startOwnerSession(adminEmail: string): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.set(ADMIN_SESSION_COOKIE, createAdminSessionCookieValue(adminEmail), { ...options, maxAge: ADMIN_SESSION_MAX_AGE_SECONDS });
  cookieStore.delete(TENANT_SESSION_COOKIE);
  cookieStore.delete(OPEN_COMPANY_COOKIE);
}

/** Which business the platform owner has open; null goes back to their own. */
export async function setOpenCompany(accountId: string | null): Promise<void> {
  const cookieStore = await cookies();
  if (accountId) cookieStore.set(OPEN_COMPANY_COOKIE, accountId, { ...options, maxAge: ADMIN_SESSION_MAX_AGE_SECONDS });
  else cookieStore.delete(OPEN_COMPANY_COOKIE);
}

export async function endAllSessions(): Promise<void> {
  const cookieStore = await cookies();
  for (const name of [TENANT_SESSION_COOKIE, ADMIN_SESSION_COOKIE, OPEN_COMPANY_COOKIE]) cookieStore.delete(name);
}
