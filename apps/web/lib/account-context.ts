import { cache } from 'react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { brandService, mayUseContentEngine, prisma, roleCan, staffForSession, type Permission, type StaffRole } from '@baza/api';
import { ADMIN_SESSION_COOKIE, verifyAdminSessionCookieValue } from './admin-session';
import { TENANT_SESSION_COOKIE, verifyTenantSessionCookieValue } from './tenant-session';

/** Which business the platform owner has open. Only ever read together with a valid owner sign-in. */
export const OPEN_COMPANY_COOKIE = 'baza_open_company';

/**
 * Who is making this request, and in which business (Account).
 *
 *  - PLATFORM: the owner of the whole site (admin sign-in). Works in their
 *    own business, or in the one they opened from Admin.
 *  - BUSINESS: a business's own sign-in (email on the Account). Its owner.
 *  - STAFF: a person added on the Staff page, with a role.
 */
export interface Viewer {
  kind: 'PLATFORM' | 'BUSINESS' | 'STAFF';
  accountId: string;
  companyName: string;
  role: StaffRole;
  /** The person's own name; null when the sign-in is not a named person. */
  name: string | null;
  staffId: string | null;
  /** The platform owner is looking at a business that is not their own. */
  visiting: boolean;
}

/**
 * Read from the signed cookies and then checked against the database every
 * time, so a removed business, a paused person or a changed role counts from
 * the next click. A business the owner switched off in the list of clients is
 * signed out within minutes (docs/client-list.md). No cookie means no access: the site's address is public.
 */
export const currentViewer = cache(async (): Promise<Viewer | null> => {
  const cookieStore = await cookies();
  const session = verifyTenantSessionCookieValue(cookieStore.get(TENANT_SESSION_COOKIE)?.value);
  if (session?.kind === 'STAFF') {
    const person = await staffForSession(session.staffId, session.version);
    if (person && (await mayUseContentEngine({ id: person.accountId, name: person.companyName, email: person.companyEmail }))) {
      return {
        kind: 'STAFF',
        accountId: person.accountId,
        companyName: person.companyName,
        role: person.role as StaffRole,
        name: person.name,
        staffId: person.id,
        visiting: false,
      };
    }
  }
  if (session?.kind === 'BUSINESS') {
    const account = await prisma.account.findUnique({ where: { id: session.accountId }, select: { id: true, name: true, email: true } });
    if (account && (await mayUseContentEngine(account))) {
      return { kind: 'BUSINESS', accountId: account.id, companyName: account.name, role: 'OWNER', name: null, staffId: null, visiting: false };
    }
  }
  if (verifyAdminSessionCookieValue(cookieStore.get(ADMIN_SESSION_COOKIE)?.value)) {
    const houseId = await brandService.getHouseAccountId();
    const openId = cookieStore.get(OPEN_COMPANY_COOKIE)?.value;
    const open = openId && openId !== houseId ? await prisma.account.findUnique({ where: { id: openId }, select: { id: true, name: true } }) : null;
    const account = open ?? (await prisma.account.findUniqueOrThrow({ where: { id: houseId }, select: { id: true, name: true } }));
    return { kind: 'PLATFORM', accountId: account.id, companyName: account.name, role: 'OWNER', name: null, staffId: null, visiting: !!open };
  }
  return null;
});

export const viewerCan = (viewer: Viewer | null, permission: Permission): boolean => !!viewer && roleCan(viewer.role, permission);

const NOT_ALLOWED = 'Your role does not allow that. Ask the owner of this business.';

/** For pages and form actions: the signed-in viewer, if their role allows it. */
export async function requirePermission(permission: Permission): Promise<Viewer> {
  const viewer = await currentViewer();
  if (!viewer) redirect('/login');
  if (!viewerCan(viewer, permission)) redirect(`/?error=${encodeURIComponent(NOT_ALLOWED)}`);
  return viewer;
}

/** For actions called from a page that stays open: the reason to refuse, or null when it is fine. */
export async function refusal(permission: Permission): Promise<string | null> {
  const viewer = await currentViewer();
  if (!viewer) return 'Please sign in again.';
  return viewerCan(viewer, permission) ? null : NOT_ALLOWED;
}

/** For route handlers: the signed-in business, or null when nobody is signed in or their role does not allow it. */
export async function accountIdIfAllowed(permission: Permission): Promise<string | null> {
  const viewer = await currentViewer();
  return viewer && viewerCan(viewer, permission) ? viewer.accountId : null;
}

/** For pages and actions that only look: the signed-in business, or a trip to the sign-in page. */
export async function resolveRequestAccountId(): Promise<string> {
  const viewer = await currentViewer();
  if (!viewer) redirect('/login');
  return viewer.accountId;
}
