import type { ReactNode } from 'react';
import { currentViewer } from '../lib/account-context';
import { closeCompany } from './admin/open-company';
import { Icon } from './icons';
import { EngineMark } from './logo';
import { NotificationBell } from './notification-bell';

/**
 * The bar that stays at the top of the Brands page and every brand page:
 * where you are, the sections of this page, and anything that needs you.
 * One component for both so the two pages read as one product.
 */
export async function SiteNav({
  crumb,
  links,
  right,
  tabs,
}: {
  /** On a brand page: the brand's name, shown after "Brands". */
  crumb?: string;
  links: { label: string; href: string; count?: number; current?: boolean }[];
  right?: ReactNode;
  /** A brand page's tabs, in place of plain links. On a phone they move to the bar at the bottom of the screen. */
  tabs?: ReactNode;
}) {
  const viewer = await currentViewer();
  return (
    <>
      {viewer?.visiting && (
        <form action={closeCompany} className="visiting" role="status">
          <span>
            You are inside <strong>{viewer.companyName}</strong>
          </span>
          <button type="submit" className="secondary">
            Back to my business
          </button>
        </form>
      )}
    <nav className="site-nav" aria-label="Main">
      <a className="site-brand" href="/" aria-label="Baza Content Engine — all brands">
        <EngineMark size={36} />
        <span className="site-wordmark">
          Baza<span> Content Engine</span>
        </span>
      </a>
      {crumb && (
        <span className="site-crumb">
          <span aria-hidden="true">/</span> {crumb}
        </span>
      )}
      <div className={tabs ? 'site-links is-tabs' : 'site-links'}>
        {tabs}
        {links.map((link) => (
          <a key={link.href} href={link.href} aria-current={link.current ? 'page' : undefined}>
            {link.label}
            {link.count != null && link.count > 0 && <span className="site-count">{link.count}</span>}
          </a>
        ))}
      </div>
      <NotificationBell />
      {right && <div className="site-right">{right}</div>}
    </nav>
    </>
  );
}
