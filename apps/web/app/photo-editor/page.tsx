import { redirect } from 'next/navigation';
import { prisma } from '@baza/api';
import { SiteNav } from '../site-nav';
import { adsEnabled } from '../../lib/ad-flag';
import { tenantLogout } from '../login/actions';
import { ownerLogout } from '../admin/login/actions';
import { tryResolveRequestAccountId, resolveTenantAccountId } from '../../lib/account-context';
import { EditorModes } from './editor-modes';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Photo editor · Baza' };

/**
 * A free photo editor for anyone signed in to the site — an extra, separate
 * from the video engine. All editing happens in the visitor's browser
 * (editor-modes.tsx and the three editors it opens); this page only checks the sign-in and draws the bar.
 */
export default async function PhotoEditorPage() {
  const accountId = await tryResolveRequestAccountId();
  if (!accountId) redirect('/login');
  const tenantAccountId = await resolveTenantAccountId();
  const account = tenantAccountId ? await prisma.account.findUnique({ where: { id: tenantAccountId }, select: { name: true } }) : null;

  return (
    <div className="wrap">
      <SiteNav
        links={[
          { label: 'Dashboard', href: '/#dashboard' },
          { label: 'Brands', href: '/#brands' },
          { label: 'Photo editor', href: '/photo-editor' },
          ...(adsEnabled() ? [{ label: 'Advertisements', href: '/advertisements' }] : []),
          ...(account ? [{ label: 'Billing', href: '/billing' }] : [{ label: 'Admin', href: '/admin' }]),
        ]}
        right={
          <form action={account ? tenantLogout : ownerLogout} className="site-account">
            <span className="site-account-name">{account ? account.name : 'Owner'}</span>
            <button type="submit" className="secondary">
              Log out
            </button>
          </form>
        }
      />

      <header className="hero">
        <div className="hero-copy">
          <div className="eyebrow">Free extra</div>
          <h1>
            Photo editor<span className="hero-dot">.</span>
          </h1>
          <p>Made for jewellery photos: true metal colour, sparkle and clean white backgrounds, one-press shop-ready shots, plus product pictures with labels and a full layered editor. Free, and your photos never leave this device.</p>
        </div>
      </header>

      <EditorModes />
    </div>
  );
}
