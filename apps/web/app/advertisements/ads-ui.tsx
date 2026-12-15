import type { ReactNode } from 'react';
import { formatMoney } from '@baza/api/advertisements';
import { SiteNav } from '../site-nav';
import { tenantLogout } from '../login/actions';
import { ownerLogout } from '../admin/login/actions';

/**
 * The "All brands" sections, in the order they appear. `later` ones are
 * honest placeholders for later phases. The Advertisements home itself is
 * the Ad Studio list of brands; each brand then has its own tabs.
 */
export const AD_SECTIONS = [
  { key: 'overview', label: 'Overview' },
  { key: 'running', label: 'Running ads' },
  { key: 'agents', label: 'AI agents' },
  { key: 'accounts', label: 'Ad accounts' },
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

/** Pages that are not in the All-brands menu but are still real addresses. */
export const OTHER_KEYS = ['home', 'studio', 'brands', 'content', 'creatives'] as const;
export type AdSectionKey = (typeof AD_SECTIONS)[number]['key'] | (typeof OTHER_KEYS)[number];
export const AD_KEYS: readonly string[] = [...AD_SECTIONS.map((s) => s.key), ...OTHER_KEYS];

/** One brand's tabs, in the order a new person needs them. */
export const BRAND_TABS: { key: AdSectionKey; label: string }[] = [
  { key: 'studio', label: 'Ad Studio' },
  { key: 'running', label: 'Running ads' },
  { key: 'agents', label: 'AI tips' },
  { key: 'campaigns', label: 'Campaigns' },
  { key: 'budgets', label: 'Budget' },
  { key: 'accounts', label: 'Ad accounts' },
  { key: 'leads', label: 'Leads' },
];
/** Less used pages for one brand, behind "More". */
export const BRAND_MORE: { key: AdSectionKey; label: string }[] = [
  { key: 'approvals', label: 'Approvals' },
  { key: 'content', label: 'All photos & videos' },
  { key: 'creatives', label: 'Saved ads' },
  { key: 'billing', label: 'Billing & spend' },
  { key: 'recommendations', label: 'Recommendations' },
];

export const SECTION_TITLE: Record<string, string> = {
  home: 'Ad Studio',
  studio: 'Ad Studio',
  brands: 'Brands',
  content: 'All photos & videos',
  creatives: 'Saved ads',
  ...Object.fromEntries(AD_SECTIONS.map((s) => [s.key, s.label])),
};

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
  return `/advertisements${section === 'home' ? '' : `/${section}`}${s ? `?${s}` : ''}`;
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
  const brand = brands.find((b) => b.id === brandId) ?? null;
  const mode: 'home' | 'brand' | 'all' = brand ? 'brand' : section === 'home' ? 'home' : 'all';
  const title = SECTION_TITLE[section] ?? 'Advertisements';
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

      <nav className="ads-top" aria-label="Advertisements">
        <a href="/advertisements" className={mode !== 'all' ? 'is-current' : undefined} aria-current={mode === 'home' ? 'page' : undefined}>
          Ad Studio
        </a>
        <a href={adHref('overview')} className={mode === 'all' ? 'is-current' : undefined}>
          All brands
        </a>
        <a href={adHref('approvals')} className={mode === 'all' && section === 'approvals' ? 'is-current' : undefined}>
          Approvals{pendingApprovals > 0 && <span className="site-count">{pendingApprovals}</span>}
        </a>
        <a href={adHref('settings')}>Settings</a>
        {brands.length > 1 && (
          <form method="GET" action={mode === 'brand' && BRAND_TABS.concat(BRAND_MORE).some((t) => t.key === section) ? `/advertisements/${section}` : '/advertisements/studio'} className="ads-jump">
            <label className="sr-only" htmlFor="ads-jump">
              Open a brand
            </label>
            <select id="ads-jump" name="brand" defaultValue={brandId ?? ''} required>
              <option value="" disabled>
                Open a brand…
              </option>
              {brands.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
            <button type="submit" className="secondary">
              Open
            </button>
          </form>
        )}
      </nav>

      {mode === 'brand' && brand ? (
        <>
          <header className="ads-head">
            <div className="eyebrow">
              <a href="/advertisements">← All brands</a>
            </div>
            <h1>{brand.name}</h1>
            <p>Nothing here spends money or changes a live ad by itself. Every ad and every budget is approved by a second person.</p>
          </header>
          <nav className="ads-sections ads-brand-tabs" aria-label={`${brand.name} tabs`}>
            {BRAND_TABS.map((t) => (
              <a key={t.key} href={adHref(t.key, { brand: brand.id })} className={t.key === section ? 'is-current' : undefined} aria-current={t.key === section ? 'page' : undefined}>
                {t.label}
                {t.key === 'approvals' && pendingApprovals > 0 && <span className="site-count">{pendingApprovals}</span>}
              </a>
            ))}
            <details className={`ads-more-tabs${BRAND_MORE.some((t) => t.key === section) ? ' is-current' : ''}`}>
              <summary>More</summary>
              <div>
                {BRAND_MORE.map((t) => (
                  <a key={t.key} href={adHref(t.key, { brand: brand.id })} className={t.key === section ? 'is-current' : undefined}>
                    {t.label}
                  </a>
                ))}
              </div>
            </details>
          </nav>
        </>
      ) : mode === 'home' ? (
        <header className="ads-head">
          <div className="eyebrow">Advertisements</div>
          <h1>Ad Studio</h1>
          <p>Pick a brand to sign in with Facebook, choose its ad account and make an ad. Nothing spends money or goes live without a second person approving it.</p>
        </header>
      ) : (
        <>
          <header className="ads-head">
            <div className="eyebrow">Advertisements · all brands</div>
            <h1>{title}</h1>
            <p>Every brand together. To work on one brand, open it from the Ad Studio.</p>
          </header>
          <nav className="ads-sections" aria-label="All brands sections">
            {AD_SECTIONS.map((s) => (
              <a key={s.key} href={adHref(s.key)} className={s.key === section ? 'is-current' : undefined} aria-current={s.key === section ? 'page' : undefined}>
                {s.label}
                {s.key === 'approvals' && pendingApprovals > 0 && <span className="site-count">{pendingApprovals}</span>}
                {'later' in s && <span className="ads-later">{s.later}</span>}
              </a>
            ))}
          </nav>
        </>
      )}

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
