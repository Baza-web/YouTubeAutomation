import { currentViewer, viewerCan } from '../lib/account-context';
import { adsEnabled } from '../lib/ad-flag';
import { tenantLogout } from './login/actions';
import { SiteNav } from './site-nav';

/** The top bar on the main pages: the links this person may use, whose business it is, and Log out. */
export async function MainNav({ crumb, home = false, management = false, brandCount, approvals }: { crumb?: string; home?: boolean; management?: boolean; brandCount?: number; approvals?: number }) {
  const viewer = await currentViewer();
  const owns = viewerCan(viewer, 'own');
  const at = home ? '' : '/';
  return (
    <SiteNav
      crumb={crumb}
      links={[
        { label: 'Dashboard', href: `${at}#dashboard` },
        { label: 'Management Panel', href: '/management', current: management },
        { label: 'Brands', href: `${at}#brands`, count: brandCount },
        { label: 'Photo editor', href: '/photo-editor' },
        ...(adsEnabled() ? [{ label: 'Advertisements', href: '/advertisements', count: approvals }, { label: 'Ads panel', href: '/advertisements/panel' }] : []),
        ...(owns ? [{ label: 'Staff', href: '/staff' }] : []),
        ...(owns && viewer?.kind !== 'PLATFORM' ? [{ label: 'Billing', href: '/billing' }] : []),
        { label: 'Account', href: '/account' },
        ...(viewer?.kind === 'PLATFORM' ? [{ label: 'Admin', href: '/admin' }] : []),
      ]}
      right={
        viewer && (
          <form action={tenantLogout} className="site-account">
            <span className="site-account-name" title={viewer.name ? `${viewer.name}, ${viewer.companyName}` : viewer.companyName}>
              {viewer.name ?? viewer.companyName}
            </span>
            <button type="submit" className="secondary">
              Log out
            </button>
          </form>
        )
      }
    />
  );
}
