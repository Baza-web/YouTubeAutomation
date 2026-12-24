import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { ADMIN_SESSION_COOKIE, verifyAdminSessionCookieValue } from '../../../lib/admin-session';
import { adminLogout } from '../login/actions';

export const dynamic = 'force-dynamic';

/**
 * Everything under here (but not /admin/login, a route-group sibling that
 * this layout never wraps) requires a valid admin session cookie — see
 * lib/admin-session.ts. This is the one gate on the whole platform-admin
 * surface: businesses, plans, and (once Stripe is wired up) subscriptions.
 */
export default async function AdminProtectedLayout({ children }: { children: React.ReactNode }) {
  const cookieStore = await cookies();
  if (!verifyAdminSessionCookieValue(cookieStore.get(ADMIN_SESSION_COOKIE)?.value)) {
    redirect('/admin/login');
  }

  return (
    <div className="wrap">
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: '0.8rem' }}>
        <div>
          <div className="eyebrow">Baza Content Engine — Platform Admin</div>
          <h1>Admin</h1>
        </div>
        <div style={{ display: 'flex', gap: '0.6rem', alignItems: 'center' }}>
          <a className="pill" href="/">
            ← Back to brands
          </a>
          <form action={adminLogout}>
            <button type="submit" className="secondary">Log out</button>
          </form>
        </div>
      </header>
      {children}
    </div>
  );
}
