import { can, runningAds, type MetricSummary, type RunningCampaignView } from '@baza/api/advertisements';
import { syncBrandAdsAction } from './actions';
import { Back, StatusTag, adHref, day, money } from './ads-ui';
import type { SectionProps } from './sections-core';
import { SubmitButton } from '../ui';

/**
 * Running ads: every campaign and ad on each brand's Meta ad accounts,
 * whether it was made in Meta Ads Manager or started here, with numbers
 * from the last 30 days. Synced hourly and on "Sync now", read-only:
 * nothing on this page can change anything on Meta. Numbers Meta did not
 * give show as N/A.
 */

const NA = 'N/A';
const num = (v: number | null) => (v === null ? NA : v.toLocaleString('en-US'));
const pct = (v: number | null) => (v === null ? NA : `${v.toFixed(2)}%`);
const freq = (v: number | null) => (v === null ? NA : v.toFixed(1));

function when(d: Date | null | undefined): string {
  if (!d) return 'never';
  const mins = Math.round((Date.now() - new Date(d).getTime()) / 60_000);
  if (mins < 2) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  if (mins < 48 * 60) return `${Math.round(mins / 60)} h ago`;
  return day(d);
}

function label(v: string | null): string {
  if (!v) return NA;
  const t = v.replace(/^OUTCOME_/, '').replace(/_/g, ' ').toLowerCase();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** Week-on-week change, only when both weeks have a number. */
function Change({ now, before, lowerIsBetter = false }: { now: number | null; before: number | null; lowerIsBetter?: boolean }) {
  if (now === null || before === null || before === 0) return null;
  const change = ((now - before) / before) * 100;
  if (Math.abs(change) < 1) return null;
  const good = lowerIsBetter ? change < 0 : change > 0;
  return (
    <span className={`ads-change ${good ? 'is-up' : 'is-down'}`} title="Compared with the 7 days before">
      {' '}
      {change > 0 ? '▲' : '▼'} {Math.abs(change).toFixed(0)}%
    </span>
  );
}

function budgetText(c: RunningCampaignView, showMoney: boolean): string {
  if (!showMoney) return 'Hidden';
  if (c.dailyBudgetCents !== null) return `${money(c.dailyBudgetCents, c.currency)} a day`;
  if (c.lifetimeBudgetCents !== null) return `${money(c.lifetimeBudgetCents, c.currency)} in total`;
  return 'Set on ad sets';
}

function spendText(m: MetricSummary, currency: string, showMoney: boolean): string {
  return showMoney ? money(m.spendCents, currency) : 'Hidden';
}

const QUIET = ['ARCHIVED', 'DELETED'];

function isQuiet(c: RunningCampaignView): boolean {
  return (c.gone || QUIET.includes(c.effectiveStatus ?? '') || c.effectiveStatus === 'PAUSED' || c.effectiveStatus === 'CAMPAIGN_PAUSED') && (c.last30.spendCents ?? 0) === 0 && c.last30.daysWithData === 0;
}

function CampaignRows({ campaigns, showMoney }: { campaigns: RunningCampaignView[]; showMoney: boolean }) {
  return (
    <div className="ads-table">
      <table>
        <thead>
          <tr>
            <th>Campaign</th>
            <th>Status</th>
            <th>Budget</th>
            <th>Spend, 7 days</th>
            <th>Results, 7 days</th>
            <th>Cost per result</th>
            <th>CTR</th>
            <th>CPC</th>
            <th>Frequency</th>
            <th>Spend, 30 days</th>
          </tr>
        </thead>
        <tbody>
          {campaigns.map((c) => (
            <tr key={c.id}>
              <td>
                <strong>{c.name}</strong>
                <div className="ads-muted">
                  {label(c.objective)} · {c.madeHere ? 'made here' : 'from Ads Manager'}
                  {c.gone && ' · no longer on Meta'}
                  {c.unsorted && ' · not sorted: the name does not say which brand'}
                </div>
                {c.ads.length > 0 && (
                  <details className="ads-more">
                    <summary>
                      {c.ads.length} ad{c.ads.length === 1 ? '' : 's'}
                    </summary>
                    <ul className="ads-list">
                      {c.ads.map((a) => (
                        <li key={a.remoteId}>
                          {a.name} <StatusTag status={a.effectiveStatus ?? a.status ?? 'NO_DATA'} label={label(a.effectiveStatus ?? a.status).toLowerCase()} />
                          {a.gone && <span className="tag">gone</span>}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </td>
              <td>
                <StatusTag status={c.effectiveStatus ?? c.status ?? 'NO_DATA'} label={label(c.effectiveStatus ?? c.status).toLowerCase()} />
              </td>
              <td>{budgetText(c, showMoney)}</td>
              <td>
                {spendText(c.last7, c.currency, showMoney)}
                {showMoney && <Change now={c.last7.spendCents} before={c.prev7.spendCents} />}
              </td>
              <td>
                {c.last7.results === null ? NA : `${num(c.last7.results)} ${c.last7.resultLabel}`}
                <Change now={c.last7.results} before={c.prev7.results} />
              </td>
              <td>
                {showMoney ? money(c.last7.costPerResultCents, c.currency) : 'Hidden'}
                {showMoney && <Change now={c.last7.costPerResultCents} before={c.prev7.costPerResultCents} lowerIsBetter />}
              </td>
              <td>
                {pct(c.last7.ctr)}
                <Change now={c.last7.ctr} before={c.prev7.ctr} />
              </td>
              <td>{showMoney ? money(c.last7.cpcCents, c.currency) : 'Hidden'}</td>
              <td>{freq(c.last7.frequency)}</td>
              <td>{spendText(c.last30, c.currency, showMoney)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export async function RunningSection({ actor, brandId, brands, back }: SectionProps) {
  const view = await runningAds(actor, { brandId });
  const canSync = actor.kind === 'USER' && can(actor, 'view');
  const withAccounts = view.filter((b) => b.accounts.length > 0);
  const without = view.filter((b) => b.accounts.length === 0);
  const brandName = brandId ? brands.find((b) => b.id === brandId)?.name : null;

  return (
    <>
      <section className="card">
        <h2>{brandName ? `What runs on Meta for ${brandName}` : 'What runs on Meta'}</h2>
        <p className="section-hint">
          Every campaign and ad on each brand’s Meta ad accounts, whether it was made in Meta Ads Manager or here, with the last 30 days of numbers. It syncs by
          itself every hour through the brand’s own Facebook login, or press Sync now. This page only reads: nothing here can pause, change or spend anything on
          Meta. Numbers Meta did not give show as N/A. Arrows compare the last 7 days with the 7 days before.
        </p>
        {withAccounts.length === 0 && (
          <p className="section-hint">
            No brand{brandName ? '' : ' here'} has a Meta ad account linked yet. Connect Facebook for a brand and pick its ad accounts under{' '}
            <a href={adHref('accounts', { brand: brandId })}>Ad accounts</a>.
          </p>
        )}
      </section>

      {withAccounts.map((b) => {
        const showMoney = b.showMoney;
        return (
          <section className="card" key={b.brandId} id={`brand-${b.brandId}`}>
            <div className="ads-row-head">
              <h2>{b.brandName}</h2>
              {b.loginConnected === true && <StatusTag status="VERIFIED" label="Facebook connected" />}
              {b.loginConnected === false && <StatusTag status="NOT_CONNECTED" label="Facebook not connected" />}
            </div>
            <div className="ads-actions">
              {canSync && b.loginConnected && (
                <form action={syncBrandAdsAction}>
                  <Back value={`${back}#brand-${b.brandId}`} />
                  <input type="hidden" name="brandId" value={b.brandId} />
                  <SubmitButton className="secondary" pendingLabel="Reading from Meta…">
                    Sync now
                  </SubmitButton>
                </form>
              )}
              {b.loginConnected === false && (
                <a className="pill" href={`${adHref('accounts', { brand: b.brandId })}#facebook-login`}>
                  Connect Facebook
                </a>
              )}
              <a className="pill" href={`${adHref('agents', { brand: b.brandId })}#performance`}>
                Performance coach
              </a>
            </div>
            {b.accounts.map((a) => {
              const active = a.campaigns.filter((c) => !isQuiet(c));
              const quiet = a.campaigns.filter(isQuiet);
              return (
                <div key={a.adAccountId} className="ads-running-account">
                  <h3>
                    {a.name} <span className="ads-muted ads-mono">act_{a.externalAccountId}</span>
                  </h3>
                  <p className="ads-muted ads-run-line">
                    Last synced {when(a.lastSyncAt)}
                    {a.lastRun && a.lastRun.status === 'FAILED' && <> · last try failed: {a.lastRun.note ?? 'no reason given'}</>}
                    {a.lastRun && a.lastRun.status === 'RUNNING' && <> · syncing now</>}
                  </p>
                  {!a.lastSyncAt ? (
                    <p className="section-hint">
                      Not synced yet.{' '}
                      {b.loginConnected ? 'Press Sync now, or wait for the hourly sync.' : 'Connect Facebook for this brand first; the sync uses that login.'}
                    </p>
                  ) : a.campaigns.length === 0 ? (
                    <p className="section-hint">Meta lists no campaigns for this brand on this ad account.</p>
                  ) : (
                    <>
                      {active.length > 0 ? (
                        <CampaignRows campaigns={active} showMoney={showMoney} />
                      ) : (
                        <p className="section-hint">Nothing ran in the last 30 days.</p>
                      )}
                      {quiet.length > 0 && (
                        <details className="ads-more">
                          <summary>
                            {quiet.length} paused or older campaign{quiet.length === 1 ? '' : 's'} with no numbers in 30 days
                          </summary>
                          <CampaignRows campaigns={quiet} showMoney={showMoney} />
                        </details>
                      )}
                    </>
                  )}
                </div>
              );
            })}
          </section>
        );
      })}

      {without.length > 0 && withAccounts.length > 0 && (
        <section className="card">
          <h2>Brands without a Meta ad account</h2>
          <p className="section-hint">
            {without.map((b, i) => (
              <span key={b.brandId}>
                {i > 0 && ', '}
                <a href={`${adHref('accounts', { brand: b.brandId })}#facebook-login`}>{b.brandName}</a>
              </span>
            ))}
            . Connect Facebook for a brand and pick its ad account to see its ads here.
          </p>
        </section>
      )}
    </>
  );
}
