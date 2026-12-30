import {
  AD_PLATFORMS,
  AD_PLATFORM_KEYS,
  LATER_PLATFORMS,
  adOverview,
  can,
  getAdSettings,
  listAdAccounts,
  listAuditLog,
  parseCodes,
  seesAllBrands,
  type AdActor,
} from '@baza/api/advertisements';
import {
  addAdAccountAction,
  removeAdAccountAction,
  seedMetaAccountsAction,
  toggleAdAccountAction,
  saveCampaignCodesAction,
  updateAdAccountAction,
  updateAdSettingsAction,
  verifyAdAccountAction,
} from './actions';
import { Back, NA, SECTION_TITLE, StatusTag, adHref, day, money, type AdSectionKey, type BrandLite } from './ads-ui';
import { SubmitButton } from '../ui';
import { FacebookLoginCard } from './sections-metalogin';

export interface SectionProps {
  actor: AdActor;
  brands: BrandLite[];
  brandId: string | null;
  back: string;
  sp: Record<string, string | undefined>;
}

const brandName = (brands: BrandLite[], id: string | null) => (id ? brands.find((b) => b.id === id)?.name ?? 'Unknown brand' : 'No brand yet');

// ── Overview ────────────────────────────────────────────────────────────
export async function OverviewSection({ actor, brands, brandId, sp }: SectionProps) {
  const o = await adOverview(actor, { brandId: brandId ?? undefined, period: sp.period });
  const settings = await getAdSettings(actor);
  const leads = o.leads;
  return (
    <>
      {(!settings.metaTokenConfigured || o.unassignedAdAccounts > 0) && (
        <section className="card ads-setup">
          <h2>Still to set up</h2>
          <ul className="ads-list">
            {!settings.metaTokenConfigured && (
              <li>
                <StatusTag status="AWAITING_CREDENTIALS" label="awaiting credentials" /> The Meta access token is not set on the
                server, so ad accounts cannot be checked from here yet. Nothing is faked in the meantime.
              </li>
            )}
            {o.unassignedAdAccounts > 0 && (
              <li>
                <StatusTag status="CONFIGURED" label="needs a brand" /> {o.unassignedAdAccounts} ad account
                {o.unassignedAdAccounts === 1 ? '' : 's'} not given to a brand yet.{' '}
                <a href={adHref('accounts')}>Pick the brand</a>
              </li>
            )}
          </ul>
        </section>
      )}

      <section className="card">
        <h2>{o.period}</h2>
        <div className="ads-kpis">
          {o.totals.length === 0 ? (
            <div className="stat-tile">
              <div className="stat-label">Approved budget</div>
              <div className="stat-num">
                <NA />
              </div>
            </div>
          ) : (
            o.totals.map((t) => (
              <div className="stat-tile" key={t.currency}>
                <div className="stat-label">Approved · {t.currency}</div>
                <div className="stat-num">{money(t.approved, t.currency)}</div>
                <div className="ads-sub">
                  Committed {money(t.committed, t.currency)} · Spent {t.spent === null ? 'N/A' : money(t.spent, t.currency)}
                </div>
              </div>
            ))
          )}
          <div className="stat-tile">
            <div className="stat-label">Waiting for approval</div>
            <div className="stat-num">{o.pendingApprovals}</div>
            <div className="ads-sub">
              <a href={adHref('approvals', { brand: brandId })}>Open approvals</a>
            </div>
          </div>
          <div className="stat-tile">
            <div className="stat-label">Leads</div>
            <div className="stat-num">{leads ? leads.total : <NA />}</div>
            <div className="ads-sub">{leads ? `${leads.converted} converted` : 'No permission'}</div>
          </div>
        </div>
        <p className="section-hint">
          Totals are only added up within one currency. Nothing is converted.
        </p>
      </section>

      <section className="card">
        <h2>Performance</h2>
        <div className="ads-kpis ads-kpis-small">
          {(['impressions', 'reach', 'clicks', 'ctr', 'cpc', 'cpm', 'conversions', 'roas'] as const).map((k) => (
            <div className="stat-tile" key={k}>
              <div className="stat-label">{k.toUpperCase()}</div>
              <div className="stat-num">
                <NA />
              </div>
            </div>
          ))}
        </div>
        <p className="section-hint">{o.platformMetrics.note}</p>
      </section>

      {o.alerts.length > 0 && (
        <section className="card">
          <h2>Budget alerts</h2>
          <ul className="ads-list">
            {o.alerts.map((a) => (
              <li key={a.budgetId}>
                <StatusTag status={a.overspent ? 'MISMATCH' : 'PENDING'} label={`${a.percent}% spent`} />{' '}
                {a.level === 'ORG' ? 'Account-wide limit' : `${brandName(brands, a.brandId)}${a.platform ? ` · ${a.platform}` : ''}`}
                {a.overspent ? ': over the approved budget.' : `: passed the ${a.threshold}% alert level.`}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="card">
        <h2>Brands</h2>
        <div className="ads-table">
          <table>
            <thead>
              <tr>
                <th>Brand</th>
                <th>Ad accounts</th>
                <th>Campaigns</th>
                <th>Budget this month</th>
                <th>Waiting</th>
              </tr>
            </thead>
            <tbody>
              {o.brands.map((b) => (
                <tr key={b.brandId}>
                  <td>
                    <a href={adHref('studio', { brand: b.brandId })}>{b.brandName}</a>
                  </td>
                  <td>{b.adAccounts.total || '–'}</td>
                  <td>{Object.values(b.campaigns).reduce((n, c) => n + c, 0) || '–'}</td>
                  <td>{b.budgets.length ? b.budgets.map((m) => money(m.approved, m.currency)).join(' · ') : <NA />}</td>
                  <td>{b.pendingApprovals || '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

// ── Brand workspaces ────────────────────────────────────────────────────
export async function BrandsSection({ actor, brands, brandId }: SectionProps) {
  const o = await adOverview(actor, { brandId: brandId ?? undefined });
  return (
    <div className="ads-cards">
      {o.brands.map((b) => (
        <section className="card ads-workspace" key={b.brandId}>
          <h2>{b.brandName}</h2>
          <dl className="ads-dl">
            <dt>Ad accounts</dt>
            <dd>
              {b.adAccounts.total === 0
                ? 'None yet'
                : Object.entries(b.adAccounts.byStatus).map(([s, n]) => (
                    <span key={s}>
                      <StatusTag status={s} label={`${n} ${s.replace(/_/g, ' ').toLowerCase()}`} />{' '}
                    </span>
                  ))}
            </dd>
            <dt>Campaigns</dt>
            <dd>
              {Object.keys(b.campaigns).length === 0
                ? 'None yet'
                : Object.entries(b.campaigns).map(([s, n]) => (
                    <span key={s}>
                      <StatusTag status={s} label={`${n} ${s.replace(/_/g, ' ').toLowerCase()}`} />{' '}
                    </span>
                  ))}
            </dd>
            <dt>Budget this month</dt>
            <dd>{b.budgets.length ? b.budgets.map((m) => `${money(m.approved, m.currency)} approved, ${m.spent === null ? 'spend N/A' : `${money(m.spent, m.currency)} spent`}`).join(' · ') : <NA />}</dd>
            <dt>Waiting for approval</dt>
            <dd>{b.pendingApprovals}</dd>
          </dl>
          <div className="ads-actions">
            {(['accounts', 'content', 'campaigns', 'leads'] as AdSectionKey[]).map((s) => (
              <a key={s} className="pill" href={adHref(s, { brand: b.brandId })}>
                {SECTION_TITLE[s]}
              </a>
            ))}
            <a className="pill" href={`/brands/${b.brandSlug}`}>
              Content Engine page
            </a>
          </div>
        </section>
      ))}
    </div>
  );
}

// ── Ad accounts ─────────────────────────────────────────────────────────
export async function AccountsSection({ actor, brands, brandId, back }: SectionProps) {
  const accounts = await listAdAccounts(actor, brandId ?? undefined);
  const canManage = can(actor, 'accounts.manage');
  const all = seesAllBrands(actor);
  const anyMeta = accounts.some((a) => a.platform === 'META');
  return (
    <>
      <FacebookLoginCard actor={actor} brands={brands} brandId={brandId} back={back} />
      {canManage && all && !brandId && !anyMeta && (
        <section className="card">
          <h2>Supplied Meta accounts</h2>
          <p className="section-hint">
            Adds the three Meta ad accounts you supplied (Baza Boutique, Ceylon Gem Boutique, Maison D&apos;or). Each one is
            linked to a brand only when exactly one brand&apos;s name matches; the rest wait for you to pick. Nothing is sent
            to Meta.
          </p>
          <form action={seedMetaAccountsAction}>
            <Back value={back} />
            <SubmitButton pendingLabel="Adding…">Add the supplied accounts</SubmitButton>
          </form>
        </section>
      )}

      {accounts.length === 0 ? (
        <section className="card empty-state">
          <p>No ad accounts{brandId ? ' for this brand' : ''} yet.</p>
        </section>
      ) : (
        accounts.map((a) => (
          <section className="card ads-account" key={a.id}>
            <div className="ads-row-head">
              <h2>
                {a.name} <span className="ads-muted">· {AD_PLATFORMS[a.platform as keyof typeof AD_PLATFORMS]?.label ?? a.platform}</span>
              </h2>
              <StatusTag status={a.status} />
              {a.isPrimary && <span className="tag">primary</span>}
            </div>
            <dl className="ads-dl">
              <dt>Account id</dt>
              <dd className="ads-mono">{a.platform === 'META' ? `act_${a.externalAccountId}` : a.externalAccountId}</dd>
              <dt>Brand</dt>
              <dd>{brandName(brands, a.brandId)}</dd>
              {Object.keys(parseCodes(a.campaignCodes)).length > 0 && (
                <>
                  <dt>Shared by</dt>
                  <dd>
                    {Object.entries(parseCodes(a.campaignCodes))
                      .map(([code, id]) => `${code} = ${brandName(brands, id)}`)
                      .join(', ')}
                  </dd>
                </>
              )}
              <dt>Currency</dt>
              <dd>{a.currency}</dd>
              {a.pageId && (
                <>
                  <dt>Facebook Page</dt>
                  <dd className="ads-mono">{a.pageId}</dd>
                </>
              )}
              <dt>Last check</dt>
              <dd>
                {a.lastVerifiedAt ? day(a.lastVerifiedAt) : 'Never'} · {a.statusNote ?? '–'}
              </dd>
            </dl>
            {canManage && (
              <div className="ads-actions">
                <form action={verifyAdAccountAction}>
                  <Back value={back} />
                  <input type="hidden" name="id" value={a.id} />
                  <SubmitButton className="secondary" pendingLabel="Checking…">
                    Check access
                  </SubmitButton>
                </form>
                <form action={toggleAdAccountAction}>
                  <Back value={back} />
                  <input type="hidden" name="id" value={a.id} />
                  <input type="hidden" name="disable" value={a.status === 'DISABLED' ? '0' : '1'} />
                  <SubmitButton className="secondary">{a.status === 'DISABLED' ? 'Turn on' : 'Turn off here'}</SubmitButton>
                </form>
                {a.brandId && a.platform === 'META' && (
                  <details className="ads-more">
                    <summary>Used by several brands</summary>
                    <p className="ads-muted">
                      Say which code each brand&apos;s campaign names start with, such as BB. Each campaign then shows under its own brand. Names without a
                      code are marked &ldquo;Not sorted&rdquo;.
                    </p>
                    <form action={saveCampaignCodesAction} className="form-grid">
                      <Back value={back} />
                      <input type="hidden" name="adAccountId" value={a.id} />
                      {[...Object.entries(parseCodes(a.campaignCodes)), ['', ''], ['', '']].map(([code, id], i) => (
                        <div className="ads-code-row" key={i}>
                          <label>
                            Code
                            <input type="text" name="code" defaultValue={code} maxLength={8} autoCapitalize="characters" autoComplete="off" />
                          </label>
                          <label>
                            Brand
                            <select name="codeBrandId" defaultValue={id}>
                              <option value="">Choose a brand</option>
                              {brands.map((b) => (
                                <option key={b.id} value={b.id}>
                                  {b.name}
                                </option>
                              ))}
                            </select>
                          </label>
                        </div>
                      ))}
                      <SubmitButton pendingLabel="Saving…">Save codes</SubmitButton>
                    </form>
                  </details>
                )}
                <details className="ads-more">
                  <summary>Edit</summary>
                  <form action={updateAdAccountAction} className="form-grid">
                    <Back value={back} />
                    <input type="hidden" name="id" value={a.id} />
                    <label>
                      Brand
                      <select name="brandId" defaultValue={a.brandId ?? ''}>
                        {all && <option value="">No brand yet</option>}
                        {brands.map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Name
                      <input type="text" name="name" defaultValue={a.name} />
                    </label>
                    <label>
                      Facebook Page id
                      <input type="text" name="pageId" defaultValue={a.pageId ?? ''} inputMode="numeric" />
                    </label>
                    <label className="ads-check">
                      <input type="hidden" name="isPrimarySent" value="1" />
                      <input type="checkbox" name="isPrimary" defaultChecked={a.isPrimary} /> Primary account
                    </label>
                    <SubmitButton pendingLabel="Saving…">Save</SubmitButton>
                  </form>
                  <form action={removeAdAccountAction} className="ads-danger">
                    <Back value={back} />
                    <input type="hidden" name="id" value={a.id} />
                    <label className="ads-check">
                      <input type="checkbox" name="confirm" value="yes" /> Remove from this app (the account on {a.platform} is not changed)
                    </label>
                    <SubmitButton className="danger">Remove</SubmitButton>
                  </form>
                </details>
              </div>
            )}
          </section>
        ))
      )}

      {canManage && (
        <section className="card">
          <h2>Add an ad account</h2>
          <p className="section-hint">
            Use the account id exactly as the platform shows it. A brand can have several accounts, also on the same platform.
            Adding one does not prove access: press Check access afterwards.
          </p>
          <form action={addAdAccountAction} className="form-grid">
            <Back value={back} />
            <label>
              Platform
              <select name="platform" defaultValue="META">
                {AD_PLATFORM_KEYS.map((p) => (
                  <option key={p} value={p}>
                    {AD_PLATFORMS[p].label}
                    {AD_PLATFORMS[p].phase > 1 ? ` (Phase ${AD_PLATFORMS[p].phase})` : ''}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Brand
              <select name="brandId" defaultValue={brandId ?? ''}>
                {all && <option value="">No brand yet</option>}
                {brands.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Account id
              <input type="text" name="externalAccountId" required placeholder="act_1234567890" />
            </label>
            <label>
              Name
              <input type="text" name="name" required />
            </label>
            <label>
              Currency
              <input type="text" name="currency" required defaultValue="USD" maxLength={3} />
            </label>
            <label>
              Facebook Page id (Meta)
              <input type="text" name="pageId" inputMode="numeric" />
            </label>
            <label className="ads-check">
              <input type="checkbox" name="isPrimary" /> Primary account for the brand
            </label>
            <SubmitButton pendingLabel="Adding…">Add account</SubmitButton>
          </form>
        </section>
      )}
    </>
  );
}

// ── Settings ────────────────────────────────────────────────────────────
export async function SettingsSection({ actor, back }: SectionProps) {
  const s = await getAdSettings(actor);
  const canManage = can(actor, 'settings.manage');
  const log = canManage ? await listAuditLog(actor, { take: 40 }) : [];
  return (
    <>
      <section className="card">
        <h2>Connections</h2>
        <dl className="ads-dl">
          <dt>Meta Marketing API</dt>
          <dd>
            {s.metaTokenConfigured ? (
              <StatusTag status="VERIFIED" label="token set on the server" />
            ) : (
              <StatusTag status="AWAITING_CREDENTIALS" label="awaiting credentials" />
            )}{' '}
            The token lives only in the server environment (META_ADS_ACCESS_TOKEN). It is never stored in the database or sent to the browser.
          </dd>
          <dt>Pinterest, Google Ads, TikTok</dt>
          <dd>Phases 2, 3 and 4. No connection code yet.</dd>
          <dt>Later platforms</dt>
          <dd>{LATER_PLATFORMS.join(', ')}</dd>
        </dl>
      </section>
      {canManage ? (
        <section className="card">
          <h2>Rules</h2>
          <form action={updateAdSettingsAction} className="form-grid">
            <Back value={back} />
            <label className="ads-check ads-wide">
              <input type="checkbox" name="allowSelfApproval" defaultChecked={s.allowSelfApproval} /> Let the person who prepared a
              campaign or budget also approve it. Off by default; only for a one-person team. The change is logged.
            </label>
            <label>
              Budget alert levels (% of approved)
              <input type="text" name="alertThresholds" defaultValue={s.alertThresholds.join(', ')} />
            </label>
            <label>
              Lead salespeople, in turn (one per line)
              <textarea name="leadAssignees" rows={3} defaultValue={s.leadAssignees.join('\n')} />
            </label>
            <SubmitButton pendingLabel="Saving…">Save settings</SubmitButton>
          </form>
        </section>
      ) : (
        <section className="card">
          <p className="section-hint">Only an advertising admin can change these settings.</p>
        </section>
      )}
      {canManage && (
        <section className="card">
          <h2>Audit log</h2>
          {log.length === 0 ? (
            <p className="section-hint">Nothing recorded yet.</p>
          ) : (
            <div className="ads-table">
              <table>
                <thead>
                  <tr>
                    <th>When</th>
                    <th>Who</th>
                    <th>What</th>
                    <th>On</th>
                  </tr>
                </thead>
                <tbody>
                  {log.map((l) => (
                    <tr key={l.id}>
                      <td>{l.createdAt.toISOString().replace('T', ' ').slice(0, 16)}</td>
                      <td>
                        {l.actor} {l.actorType !== 'USER' && <span className="tag">{l.actorType}</span>}
                      </td>
                      <td>{l.action}</td>
                      <td className="ads-mono">{l.entityType}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </>
  );
}

// ── Later phases ────────────────────────────────────────────────────────
const LATER: Record<string, { phase: string; what: string[] }> = {
  analytics: {
    phase: 'Phase 1',
    what: [
      'Daily sync of impressions, reach, clicks, spend and conversions from the Meta Marketing API.',
      'Per campaign, per brand and per platform views, with the date range and source of every number.',
      'Until then nothing is estimated: the Overview shows N/A.',
    ],
  },
  reports: {
    phase: 'Phase 5',
    what: ['Monthly report per brand: spend, invoices, leads and sales, with differences shown.', 'Export to PDF and spreadsheet.'],
  },
  automation: {
    phase: 'Phase 6',
    what: [
      'Rules such as "pause when cost per lead passes X", proposed as approval requests.',
      'No rule may raise a budget or start a campaign without a person approving it.',
    ],
  },
};

export function LaterSection({ section }: { section: string }) {
  const info = LATER[section]!;
  return (
    <section className="card">
      <h2>Coming in {info.phase}</h2>
      <p className="section-hint">This part is not built yet. It is listed so you can see where it fits; nothing on this page is live.</p>
      <ul className="ads-list">
        {info.what.map((w) => (
          <li key={w}>{w}</li>
        ))}
      </ul>
    </section>
  );
}
