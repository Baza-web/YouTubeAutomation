import type { ReactNode } from 'react';
import { ActivityColumns, StatusBar } from './dashboard-charts';
import { SHOWS_OWN_NUMBER, type ActivityDay, type StatusPart } from './dashboard-types';
import { Icon } from './icons';

/**
 * The overview at the top of the Brands page: what needs the owner, what is
 * lined up, what has gone out, and how each brand's videos are spread
 * across the pipeline. Everything is computed from rows the page already
 * loaded for the requesting account only (see page.tsx) — nothing here
 * queries, so it cannot show another business's numbers.
 *
 * Forms follow the dataviz guidance: headline counts are stat tiles (one
 * hero), "how the whole splits" is a tall segmented bar with a legend
 * rather than a donut, per-brand splits are thin bars beside their own
 * figure, and the only time series is a two-series column chart on one
 * axis.
 */

export interface DashboardBrand {
  slug: string;
  name: string;
  items: { status: string; createdAt: Date; scheduledFor: Date | null }[];
}

const DAYS = 14;

/** Pipeline buckets, in the order the segmented bars draw them. Green and red are kept apart on purpose — side by side they are the pair colour-blind readers confuse. */
const BUCKETS: { key: string; label: string; statuses: string[]; color: string; ink: string }[] = [
  { key: 'published', label: 'Published', statuses: ['PUBLISHED'], color: 'var(--viz-good)', ink: '#ffffff' },
  { key: 'approved', label: 'Approved', statuses: ['APPROVED'], color: 'var(--viz-approved)', ink: '#ffffff' },
  { key: 'waiting', label: 'Waiting for you', statuses: ['PENDING_APPROVAL'], color: 'var(--viz-warning)', ink: '#0b0b0b' },
  { key: 'failed', label: 'Failed', statuses: ['FAILED'], color: 'var(--viz-critical)', ink: '#ffffff' },
  { key: 'progress', label: 'Being made', statuses: ['IDEA', 'SCRIPT_READY', 'RENDERED'], color: 'var(--viz-progress)', ink: '#0b0b0b' },
  { key: 'rejected', label: 'Rejected', statuses: ['REJECTED'], color: 'var(--viz-rejected)', ink: '#ffffff' },
];

export function bucketCounts(items: { status: string }[]): StatusPart[] {
  return BUCKETS.map((bucket) => ({
    key: bucket.key,
    label: bucket.label,
    color: bucket.color,
    ink: bucket.ink,
    value: items.filter((item) => bucket.statuses.includes(item.status)).length,
  }));
}

const utcDayKey = (date: Date) => date.toISOString().slice(0, 10);
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function Dashboard({
  brands,
  publishedAt,
  now,
  review,
  children,
}: {
  brands: DashboardBrand[];
  /** One entry per successful publish, any brand of this account. */
  publishedAt: Date[];
  now: Date;
  /** Where "Start reviewing" goes: the brand with the most waiting. Absent when nothing is waiting. */
  review?: { href: string; brandName: string; count: number };
  /** Shown under the headline numbers, above the charts: the closed agent cards. */
  children?: ReactNode;
}) {
  const allItems = brands.flatMap((brand) => brand.items);
  const parts = bucketCounts(allItems);
  const total = allItems.length;
  const count = (key: string) => parts.find((part) => part.key === key)?.value ?? 0;

  const upcoming = allItems
    .filter((item) => item.status === 'APPROVED' && item.scheduledFor && item.scheduledFor > now)
    .map((item) => item.scheduledFor as Date)
    .sort((a, b) => a.getTime() - b.getTime());
  const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const publishedThisWeek = publishedAt.filter((date) => date >= weekAgo).length;
  const brandsWaiting = brands.filter((brand) => brand.items.some((item) => item.status === 'PENDING_APPROVAL')).length;

  // Last 14 UTC days, oldest first, ending today.
  const days: ActivityDay[] = Array.from({ length: DAYS }, (_, index) => {
    const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - (DAYS - 1 - index)));
    const key = utcDayKey(date);
    const tick = `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`;
    return {
      label: `${WEEKDAYS[date.getUTCDay()]} ${tick}`,
      tick,
      drafted: allItems.filter((item) => utcDayKey(item.createdAt) === key).length,
      published: publishedAt.filter((published) => utcDayKey(published) === key).length,
    };
  });
  const draftedInWindow = days.reduce((sum, day) => sum + day.drafted, 0);
  const publishedInWindow = days.reduce((sum, day) => sum + day.published, 0);

  const formatWhen = (date: Date) =>
    `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}, ${String(date.getUTCHours()).padStart(2, '0')}:${String(
      date.getUTCMinutes(),
    ).padStart(2, '0')} UTC`;

  return (
    <section className="dash" id="dashboard" aria-label="Dashboard">
      <div className="dash-head">
        <h2>
          <Icon name="chart" /> Dashboard
        </h2>
        <span className="section-hint" style={{ margin: 0 }}>
          All brands · {total} {total === 1 ? 'video' : 'videos'}
        </span>
      </div>

      <div className="dash-kpis">
        <div className="dash-hero">
          <div className="dash-label">
            <span className="dash-badge is-waiting">
              <Icon name="eye" size={16} />
            </span>
            Waiting for your approval
          </div>
          <div className="dash-value">{count('waiting')}</div>
          <div className="dash-sub">
            {count('waiting') === 0 ? (
              'Nothing to review right now.'
            ) : (
              <>
                Across <strong>{brandsWaiting}</strong> {brandsWaiting === 1 ? 'brand' : 'brands'}.
              </>
            )}
          </div>
          {review && (
            <a className="dash-cta" href={review.href}>
              Review <span className="dash-cta-name">{review.brandName}</span> <span className="dash-cta-count">{review.count}</span>
              <Icon name="arrow" size={16} />
            </a>
          )}
        </div>
        <div className="dash-tile">
          <div className="dash-label">
            <span className="dash-badge is-scheduled">
              <Icon name="clock" size={16} />
            </span>
            Scheduled to post
          </div>
          <div className="dash-value">{upcoming.length}</div>
          <div className="dash-sub">{upcoming[0] ? <>Next: <strong>{formatWhen(upcoming[0])}</strong></> : 'Nothing lined up.'}</div>
        </div>
        <div className="dash-tile">
          <div className="dash-label">
            <span className="dash-badge is-published">
              <Icon name="send" size={16} />
            </span>
            Published
          </div>
          <div className="dash-value">{count('published')}</div>
          <div className="dash-sub">
            <strong>{publishedThisWeek}</strong> in the last 7 days
          </div>
        </div>
        <div className="dash-tile">
          <div className="dash-label">
            <span className={`dash-badge ${count('failed') > 0 ? 'is-failed' : 'is-clear'}`}>
              <Icon name={count('failed') > 0 ? 'alert' : 'check'} size={16} />
            </span>
            Failed to post
          </div>
          <div className="dash-value">{count('failed')}</div>
          <div className="dash-sub">{count('failed') > 0 ? 'Open the brand and try again.' : 'Nothing stuck.'}</div>
        </div>
      </div>

      {children}

      <div className="dash-grid">
        <div className="dash-card">
          <h3>Activity, last {DAYS} days</h3>
          <p className="dash-card-sub">
            Videos drafted and videos published per day (UTC). {draftedInWindow} drafted, {publishedInWindow} published.
          </p>
          <ul className="dash-legend">
            <li>
              <span className="dash-swatch" style={{ background: 'var(--viz-drafted)' }} /> Drafted
            </li>
            <li>
              <span className="dash-swatch" style={{ background: 'var(--viz-published)' }} /> Published
            </li>
          </ul>
          <ActivityColumns days={days} />
          <details className="dash-table">
            <summary>View as table</summary>
            <table>
              <thead>
                <tr>
                  <th>Day</th>
                  <th className="num">Drafted</th>
                  <th className="num">Published</th>
                </tr>
              </thead>
              <tbody>
                {days.map((day) => (
                  <tr key={day.label}>
                    <td>{day.label}</td>
                    <td className="num">{day.drafted}</td>
                    <td className="num">{day.published}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </div>

        <div className="dash-card">
          <h3>Where every video stands</h3>
          <p className="dash-card-sub">All {total} videos, by stage.</p>
          <StatusBar parts={parts} />
          <ul className="dash-legend">
            {parts
              .filter((part) => part.value > 0)
              .map((part) => (
                <li key={part.key}>
                  <span className="dash-swatch" style={{ background: part.color }} /> {part.label}
                  {/* A block too narrow for its own number gets it here instead. */}
                  {total > 0 && part.value / total < SHOWS_OWN_NUMBER && <strong>{part.value}</strong>}
                </li>
              ))}
          </ul>

          {brands.length > 0 && (
            <ul className="dash-brands">
              {brands.map((brand) => {
                const brandParts = bucketCounts(brand.items).filter((part) => part.value > 0);
                const waiting = brand.items.filter((item) => item.status === 'PENDING_APPROVAL').length;
                return (
                  <li key={brand.slug}>
                    <div className="dash-brand-top">
                      <a href={`/brands/${brand.slug}`}>{brand.name}</a>
                      <span>
                        {waiting > 0 ? `${waiting} waiting · ` : ''}
                        {brand.items.length} total
                      </span>
                    </div>
                    {brandParts.length === 0 ? (
                      <div className="dash-thin-empty" />
                    ) : (
                      <div
                        className="dash-thin"
                        role="img"
                        aria-label={brandParts.map((part) => `${part.label}: ${part.value}`).join(', ')}
                        title={brandParts.map((part) => `${part.label}: ${part.value}`).join(' · ')}
                      >
                        {brandParts.map((part) => (
                          <i key={part.key} style={{ flex: `${part.value} 1 0`, background: part.color }} />
                        ))}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          <details className="dash-table">
            <summary>View as table</summary>
            <table>
              <thead>
                <tr>
                  <th>Brand</th>
                  {BUCKETS.map((bucket) => (
                    <th key={bucket.key} className="num">
                      {bucket.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {brands.map((brand) => {
                  const brandParts = bucketCounts(brand.items);
                  return (
                    <tr key={brand.slug}>
                      <td>{brand.name}</td>
                      {brandParts.map((part) => (
                        <td key={part.key} className="num">
                          {part.value}
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </details>
        </div>
      </div>
    </section>
  );
}
