import { AD_PLATFORMS, adsPanel, isAdPlatform, type AdState, type AdsPanelView, type PanelAd } from '@baza/api/advertisements';
import { answerDecisionAction, saveTargetingAction } from './actions';
import { Back, StatusTag, adHref, day, money } from './ads-ui';
import type { SectionProps } from './sections-core';
import { SubmitButton } from '../ui';

/**
 * The ads management panel: every brand and platform together. The verdicts
 * and suggestions come from advertisements/panel.service.ts; this page only
 * shows them and records a person's answers. It changes nothing on an ad
 * platform.
 */

const STATE: Record<AdState, { label: string; heading: string; tone: string }> = {
  PROBLEM: { label: 'Stopped', heading: 'Stopped by the platform', tone: 'WITH_ISSUES' },
  NOT_WORKING: { label: 'Not working', heading: 'Not working', tone: 'REJECTED' },
  WORKING: { label: 'Working', heading: 'Working', tone: 'ACTIVE' },
  STEADY: { label: 'Running', heading: 'Running steadily', tone: 'ACTIVE' },
  TOO_EARLY: { label: 'Too early', heading: 'Too early to judge', tone: 'PENDING' },
  OFF: { label: 'Off', heading: 'Not running', tone: 'PAUSED' },
};
const ORDER = Object.keys(STATE) as AdState[];
const PREPARED: Record<string, string> = { DRAFT: 'draft', VALIDATION_REQUIRED: 'needs changes', PENDING_APPROVAL: 'waiting for approval', APPROVED: 'approved, not on the platform yet' };
const TEACH = [
  { name: 'customers', label: 'Who really buys', hint: 'e.g. jewellery shops buying loose stones, brides aged 25 to 35' },
  { name: 'areas', label: 'Where to advertise', hint: 'e.g. Colombo, Bangkok, Dubai' },
  { name: 'products', label: 'What to push', hint: 'e.g. blue sapphires, silver rings under $100' },
  { name: 'goal', label: 'What you want from ads', hint: 'e.g. WhatsApp messages from real buyers' },
  { name: 'avoid', label: 'Never do', hint: 'e.g. no discounts, no healing claims' },
] as const;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const platformName = (key: string) => (isAdPlatform(key) ? AD_PLATFORMS[key].label.replace(/ \(.*\)| Ads$/g, '') : key);

function Decision({ d, back, canAnswer }: { d: AdsPanelView['waiting'][number]; back: string; canAnswer: boolean }) {
  const outside = d.href.startsWith('https://');
  return (
    <li className="panel-decision">
      <div className="ads-muted">
        {d.brandName}
        {d.platform && ` · ${platformName(d.platform)}`}
      </div>
      <h3>{d.title}</h3>
      <p>{d.why}</p>
      <div className="ads-actions">
        {canAnswer && (
          <form action={answerDecisionAction} className="panel-answer">
            <Back value={back} />
            <input type="hidden" name="suggestionId" value={d.id} />
            <input type="text" name="reason" maxLength={300} placeholder="Why? (helps it learn)" aria-label={`Why, for: ${d.title}`} />
            <SubmitButton name="answer" value="yes">
              Agree
            </SubmitButton>
            <SubmitButton name="answer" value="no" className="secondary">
              No
            </SubmitButton>
          </form>
        )}
        {d.href && (
          <a className="pill" href={d.href} {...(outside ? { target: '_blank', rel: 'noreferrer' } : {})}>
            {outside ? 'Open in Ads Manager' : 'Open'}
          </a>
        )}
      </div>
    </li>
  );
}

function nextStep(b: AdsPanelView['brands'][number]) {
  if (b.facebook === false) return <a href={`${adHref('accounts', { brand: b.id })}#facebook-login`}>Connect Facebook</a>;
  if (b.platforms.length === 0) return <a href={adHref('accounts', { brand: b.id })}>Choose an ad account</a>;
  if (!b.synced) return <a href={adHref('running', { brand: b.id })}>Read its ads</a>;
  if (b.running === 0) return <a href={adHref('studio', { brand: b.id })}>Make an ad</a>;
  return <a href={adHref('running', { brand: b.id })}>See its numbers</a>;
}

function changeText(ad: PanelAd): string | null {
  if (!ad.change || Date.now() - new Date(ad.change.at).getTime() > 7 * 86_400_000) return null;
  const parts = [
    ad.change.status && (ad.change.status === 'ACTIVE' ? 'switched on' : ad.change.status === 'PAUSED' ? 'paused' : ad.change.status.toLowerCase()),
    ad.change.budgetChanged && (ad.change.budget ? `budget ${money(ad.change.budget[0], ad.currency)} → ${money(ad.change.budget[1], ad.currency)}` : 'budget changed'),
  ].filter(Boolean);
  return parts.length ? `Changed ${day(ad.change.at)}: ${parts.join(', ')}` : null;
}

function AdRow({ ad, showMoney }: { ad: PanelAd; showMoney: boolean }) {
  const change = changeText(ad);
  return (
    <li className="panel-ad">
      <div className="panel-ad-head">
        <strong>{ad.name}</strong>
        <StatusTag status={STATE[ad.state].tone} label={STATE[ad.state].label} />
        {ad.test && <StatusTag status="IN_PROCESS" label={`A/B: ${ad.test.ads.length} ads`} />}
      </div>
      <div className="ads-muted">
        {ad.unsorted ? 'Not sorted: the name does not say which brand' : ad.brandName} · {platformName(ad.platform)}
      </div>
      <p>{ad.reason}</p>
      {ad.state !== 'OFF' && (
        <dl className="panel-numbers">
          {showMoney && (
            <div>
              <dt>Spent, 7 days</dt>
              <dd>{money(ad.last7.spendCents, ad.currency)}</dd>
            </div>
          )}
          <div>
            <dt>Views</dt>
            <dd>{ad.last7.impressions?.toLocaleString('en-US') ?? 'N/A'}</dd>
          </div>
          <div>
            <dt>Clicks per 100 views</dt>
            <dd>{ad.last7.ctr?.toFixed(2) ?? 'N/A'}</dd>
          </div>
          <div>
            <dt>Results</dt>
            <dd>{ad.last7.results === null ? 'None reported' : `${ad.last7.results} ${ad.last7.results === 1 ? ad.last7.resultLabel?.replace(/s$/, '') : ad.last7.resultLabel}`}</dd>
          </div>
          {showMoney && (
            <div>
              <dt>Cost per result</dt>
              <dd>{money(ad.last7.costPerResultCents, ad.currency)}</dd>
            </div>
          )}
        </dl>
      )}
      {ad.test && (
        <ul className="panel-test" aria-label={`Ads compared in ${ad.name}`}>
          {ad.test.ads.map((one) => (
            <li key={one.remoteId}>
              <span>{one.name}</span>
              <span className="panel-bar" aria-hidden="true">
                <i style={{ width: `${ad.test!.ads[0]!.ctr ? (one.ctr / ad.test!.ads[0]!.ctr) * 100 : 0}%` }} />
              </span>
              <span>
                {one.ctr.toFixed(2)}%{ad.test!.winner === one.remoteId && ' · ahead'}
              </span>
            </li>
          ))}
          {!ad.test.winner && <li className="ads-muted">Too close to call yet. The bars show clicks per 100 views this week.</li>}
        </ul>
      )}
      {change && <div className="ads-muted">{change}</div>}
    </li>
  );
}

export async function PanelSection({ actor, brands, brandId, sp }: SectionProps) {
  const platform = isAdPlatform(sp.platform) ? sp.platform : null;
  const view = await adsPanel(actor, { brandId, platform });
  const back = adHref('panel', { brand: brandId, platform });
  const count = (...states: AdState[]) => view.ads.filter((ad) => states.includes(ad.state)).length;
  const running = view.ads.length - count('OFF');
  const advertising = view.brands.filter((b) => b.running > 0).length;
  const tests = view.ads.filter((ad) => ad.test !== null).length;
  const tiles = [
    { label: 'Running now', value: String(running), sub: `${advertising} of ${plural(view.brands.length, 'brand')}` },
    { label: 'Working', value: String(count('WORKING')), sub: 'cheaper results than last week' },
    { label: 'Not working', value: String(count('NOT_WORKING', 'PROBLEM')), sub: 'needs a look' },
    { label: 'A/B tests', value: String(tests), sub: 'ads side by side' },
    ...(view.showMoney ? [{ label: 'Spent, 7 days', value: view.spend.map((s) => money(s.cents, s.currency)).join(' + ') || 'N/A', sub: 'as reported by the platforms' }] : []),
  ];

  return (
    <>
      <form method="GET" action="/advertisements/panel" className="panel-filter">
        <label>
          Brand
          <select name="brand" defaultValue={brandId ?? ''}>
            <option value="">All brands</option>
            {brands.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Platform
          <select name="platform" defaultValue={platform ?? ''}>
            <option value="">All platforms</option>
            {Object.entries(AD_PLATFORMS).map(([key, spec]) => (
              <option key={key} value={key}>
                {platformName(key)}
                {spec.adapter ? '' : ' (not connected yet)'}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className="secondary">
          Show
        </button>
      </form>

      <div className="ads-kpis panel-kpis">
        {tiles.map((tile) => (
          <div className="stat-tile" key={tile.label}>
            <div className="stat-label">{tile.label}</div>
            <div className="stat-num">{tile.value}</div>
            <div className="ads-sub">{tile.sub}</div>
          </div>
        ))}
      </div>

      <section className="card" id="decisions">
        <h2>What the agent suggests</h2>
        <p className="section-hint">
          Your answers teach it. Agreeing changes nothing on the ad platform by itself: use the link to do it. New ads still need approval.
        </p>
        {view.waiting.length === 0 ? (
          <p>Nothing to decide right now.</p>
        ) : (
          <ul className="panel-list">
            {view.waiting.map((d) => (
              <Decision key={d.id} d={d} back={`${back}#decisions`} canAnswer={view.canAnswer} />
            ))}
          </ul>
        )}
        {view.answered.length > 0 && (
          <details className="ads-more">
            <summary>What you decided, last 30 days</summary>
            <ul className="ads-list">
              {view.answered.map((d) => (
                <li key={d.id}>
                  <StatusTag status={d.status === 'AGREED' ? 'APPROVED' : 'ARCHIVED'} label={d.status === 'AGREED' ? 'agreed' : 'said no'} /> {d.brandName}: {d.title}
                  {d.answer && <span className="ads-muted"> “{d.answer}”</span>}
                </li>
              ))}
            </ul>
          </details>
        )}
      </section>

      <section className="card" id="brands">
        <h2>Brands</h2>
        <div className="ads-table panel-brands">
          <table>
            <thead>
              <tr>
                <th>Brand</th>
                <th>Running</th>
                <th>Working</th>
                <th>Not working</th>
                <th>Agent knows</th>
                <th>Next</th>
              </tr>
            </thead>
            <tbody>
              {view.brands.map((b) => (
                <tr key={b.id}>
                  <td>
                    <strong>{b.name}</strong>
                    <div className="ads-muted">{b.platforms.join(', ') || 'No ad account'}</div>
                  </td>
                  <td data-label="Running">{b.running}</td>
                  <td data-label="Working">{b.working}</td>
                  <td data-label="Not working">{b.notWorking}</td>
                  <td data-label="Agent knows">
                    <a href={`#teach-${b.id}`}>{b.taughtCount} of 5</a>
                  </td>
                  <td data-label="Next">{nextStep(b)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card" id="ads">
        <h2>All ads</h2>
        {view.ads.length === 0 && (
          <p className="section-hint">No ads have been read yet. They show here once a brand has connected Facebook and chosen its ad account. Google Ads will join this same list when it is connected.</p>
        )}
        {ORDER.map((state) => {
          const list = view.ads.filter((ad) => ad.state === state);
          if (list.length === 0) return null;
          const rows = (
            <ul className="panel-list">
              {list.map((ad) => (
                <AdRow key={ad.id} ad={ad} showMoney={view.showMoney} />
              ))}
            </ul>
          );
          return state === 'OFF' ? (
            <details className="ads-more" key={state}>
              <summary>
                {STATE[state].heading} ({list.length})
              </summary>
              {rows}
            </details>
          ) : (
            <div key={state}>
              <h3>
                {STATE[state].heading} ({list.length})
              </h3>
              {rows}
            </div>
          );
        })}
        {view.prepared.length > 0 && (
          <>
            <h3>Being prepared ({view.prepared.length})</h3>
            <ul className="ads-list">
              {view.prepared.map((c) => (
                <li key={c.id}>
                  <a href={adHref('campaigns', { brand: c.brandId })}>{c.name}</a> <StatusTag status={c.status} label={PREPARED[c.status]} />{' '}
                  <span className="ads-muted">
                    {c.brandName} · {platformName(c.platform)}
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      <section className="card" id="teach">
        <h2>Teach the agent</h2>
        <p className="section-hint">Tell it who your real customers are and where they are, one brand at a time. The ad helpers and ad words follow it.</p>
        {view.brands.map((b) => (
          <details className="taste-fold panel-teach" key={b.id} id={`teach-${b.id}`} open={view.brands.length === 1}>
            <summary>
              <span>{b.name}</span>
              <span className="taste-count">
                {b.taughtCount} of 5 told · {plural(b.answers, 'answer')}
              </span>
            </summary>
            <div className="taste-body">
              {view.canTeach ? (
                <form action={saveTargetingAction} className="guide-form">
                  <Back value={`${back}#teach-${b.id}`} />
                  <input type="hidden" name="brandId" value={b.id} />
                  {TEACH.map((field) => (
                    <label key={field.name}>
                      <span>{field.label}</span>
                      <small>{field.hint}</small>
                      <textarea name={field.name} rows={2} maxLength={600} defaultValue={b.taught[field.name]} />
                    </label>
                  ))}
                  <SubmitButton pendingLabel="Saving…">Save for {b.name}</SubmitButton>
                </form>
              ) : (
                <dl className="ads-dl">
                  {TEACH.map((field) => (
                    <div key={field.name}>
                      <dt>{field.label}</dt>
                      <dd>{b.taught[field.name] || 'Not told yet'}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </div>
          </details>
        ))}
      </section>
    </>
  );
}
