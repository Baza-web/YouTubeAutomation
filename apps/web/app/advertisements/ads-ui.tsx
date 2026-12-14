import type { ReactNode } from 'react';
import { formatMoney } from '@baza/api/advertisements';
import { SiteNav } from '../site-nav';
import { tenantLogout } from '../login/actions';
import { ownerLogout } from '../admin/login/actions';

/** The Advertisements sections, in the order they appear. `later` ones are honest placeholders for later phases. */
export const AD_SECTIONS = [
  { key: 'overview', label: 'Overview' },
  { key: 'running', label: 'Running ads' },
  { key: 'agents', label: 'AI agents' },
  { key: 'brands', label: 'Brand workspaces' },
  { key: 'accounts', label: 'Ad accounts' },
  { key: 'content', label: 'Content library' },
  { key: 'creatives', label: 'Creative studio' },
  { key: 'campaigns', label: 'Campaigns' },
  { key: 'approvals', label: 'Approvals' },
  { key: 'budgets', label: 'Budgets' },
  { key: 'billing', label: 'Billing & spend' },
  { key: 'leads', label: 'Leads' },
  { key: 'recommendations', label: 'Recommendations' },
  { key: 'analytics', label: 'Analytics', later: 'Phase 1' },
  { key: 'reports', label: 'Reports', later: 'Phase 5' },
  { key: 'automation', label: 'Automation', later: 'Phase 6' },
  { key: 'settings', label: 'Settings' },
] as const;
export type AdSectionKey = (typeof AD_SECTIONS)[number]['key'];

export type BrandLite = { id: string; name: string; slug: string };

export function money(cents: number | null | undefined, currency: string) {
  return formatMoney(cents, currency);
}

export function day(d: Date | string | null | undefined) {
  if (!d) return 'N/A';
  const date = typeof d === 'string' ? new Date(d) : d;
  return date.toISOString().slice(0, 10);
}

/** Builds an /advertisements link, keeping the brand filter unless told otherwise. */
export function adHref(section: AdSectionKey, params: Record<string, string | null | undefined> = {}) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
  const s = q.toString();
  return `/advertisements${section === 'overview' ? '' : `/${section}`}${s ? `?${s}` : ''}`;
}

const TONE: Record<string, 'good' | 'warn' | 'crit' | 'muted'> = {
  VERIFIED: 'good',
  APPROVED: 'good',
  ACTIVE: 'good',
  MATCHED: 'good',
  RESOLVED: 'good',
  CONVERTED: 'good',
  CONFIGURED: 'warn',
  AWAITING_CREDENTIALS: 'warn',
  PENDING: 'warn',
  PENDING_APPROVAL: 'warn',
  VALIDATION_REQUIRED: 'warn',
  MISSING_INVOICE: 'warn',
  INVOICE_WITHOUT_SPEND: 'warn',
  UNDER_REVIEW: 'warn',
  ACCESS_ERROR: 'crit',
  REJECTED: 'crit',
  FAILED: 'crit',
  MISMATCH: 'crit',
  NOT_FOUND: 'crit',
  INVALID_URL: 'crit',
  NOT_CONNECTED: 'crit',
  UNSUPPORTED: 'muted',
  DISABLED: 'muted',
  ARCHIVED: 'muted',
  SUPERSEDED: 'muted',
  NO_DATA: 'muted',
  DONE: 'good',
  RUNNING: 'warn',
  IN_PROCESS: 'warn',
  PENDING_REVIEW: 'warn',
  PENDING_BILLING_INFO: 'warn',
  PREAPPROVED: 'warn',
  WITH_ISSUES: 'crit',
  DISAPPROVED: 'crit',
  PAUSED: 'muted',
  CAMPAIGN_PAUSED: 'muted',
  ADSET_PAUSED: 'muted',
  DELETED: 'muted',
  SKIPPED: 'muted',
};

export function StatusTag({ status, label }: { status: string; label?: string }) {
  const tone = TONE[status] ?? 'muted';
  return <span className={`tag ads-status ads-${tone}`}>{label ?? status.replace(/_/g, ' ').toLowerCase()}</span>;
}

export function NA() {
  return <span className="ads-na" title="Not available: nothing is recorded for this yet">N/A</span>;
}

export function Back({ value }: { value: string }) {
  return <input type="hidden" name="back" value={value} />;
}

export function AdsShell({
  section,
  brands,
  brandId,
  isTenant,
  accountName,
  ok,
  err,
  children,
  pendingApprovals,
}: {
  section: AdSectionKey;
  brands: BrandLite[];
  brandId: string | null;
  isTenant: boolean;
  accountName: string | null;
  ok?: string;
  err?: string;
  children: ReactNode;
  pendingApprovals: number;
}) {
  const current = AD_SECTIONS.find((s) => s.key === section)!;
  const brand = brands.find((b) => b.id === brandId) ?? null;
  return (
    <div className="wrap ads-wrap">
      <SiteNav
        crumb="Advertisements"
        links={[
          { label: 'Brands', href: '/#brands' },
          { label: 'Advertisements', href: '/advertisements', count: pendingApprovals },
          { label: 'Photo editor', href: '/photo-editor' },
        ]}
        right={
          <form action={isTenant ? tenantLogout : ownerLogout} className="site-account">
            <span className="site-account-name">{isTenant ? accountName : 'Owner'}</span>
            <button type="submit" className="secondary">
              Log out
            </button>
          </form>
        }
      />
      <header className="ads-head">
        <div className="eyebrow">Advertisements{brand ? ` · ${brand.name}` : ' · all brands'}</div>
        <h1>{current.label}</h1>
        <p>
          Nothing here spends money or changes a live campaign by itself. Every campaign and every budget increase waits for
          a person other than the one who prepared it.
        </p>
      </header>

      <nav className="ads-sections" aria-label="Advertisements sections">
        {AD_SECTIONS.map((s) => (
          <a
            key={s.key}
            href={adHref(s.key, { brand: brandId })}
            className={s.key === section ? 'is-current' : undefined}
            aria-current={s.key === section ? 'page' : undefined}
          >
            {s.label}
            {s.key === 'approvals' && pendingApprovals > 0 && <span className="site-count">{pendingApprovals}</span>}
            {'later' in s && <span className="ads-later">{s.later}</span>}
          </a>
        ))}
      </nav>

      <div className="ads-brands" role="group" aria-label="Brand">
        <span className="ads-brands-label">Brand</span>
        <a href={adHref(section)} className={!brandId ? 'is-current' : undefined}>
          All brands
        </a>
        {brands.map((b) => (
          <a key={b.id} href={adHref(section, { brand: b.id })} className={b.id === brandId ? 'is-current' : undefined}>
            {b.name}
          </a>
        ))}
      </div>

      {err && (
        <div className="error-banner" role="alert">
          {err}
        </div>
      )}
      {ok && (
        <div className="info-banner" role="status">
          {ok}
        </div>
      )}
      {children}
    </div>
  );
}

/** Shown where a section needs one brand picked first. */
export function PickBrand({ section, brands, what }: { section: AdSectionKey; brands: BrandLite[]; what: string }) {
  return (
    <section className="card">
      <h2>Pick a brand</h2>
      <p className="section-hint">{what} belongs to one brand at a time, so pick the brand first.</p>
      <div className="ads-brand-grid">
        {brands.map((b) => (
          <a key={b.id} className="ads-brand-pick" href={adHref(section, { brand: b.id })}>
            {b.name}
          </a>
        ))}
      </div>
    </section>
  );
}
