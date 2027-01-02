import { Suspense } from 'react';
import { AD_PLATFORMS, adsPanel, isAdPlatform, type AdState, type AdsPanelView, type PanelAd } from '@baza/api/advertisements';
import { answerDecisionAction, saveTargetingAction } from './actions';
import { Back, StatusTag, adHref, day, money } from './ads-ui';
import type { SectionProps } from './sections-core';
import { Icon } from '../icons';
import { SubmitButton } from '../ui';
import { OpenCards } from '../open-cards';
import { RANK, RING, WallHub, initials, type Tone } from '../wall-hub';

/**
 * The ads management panel: every brand and platform together. The verdicts
 * and suggestions come from advertisements/panel.service.ts; this page only
 * shows them and records a person's answers. It changes nothing on an ad
 * platform.
 *
 * Laid out like the Prime OS Management Panel: a ring of brands around the
 * number that needs somebody, what waits, then one card per brand. A brand
 * whose ads were never read says so; it is never shown as zero.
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
const shortName = (label: string) => label.replace(/ \(.*\)| Ads$/g, '');
const platformName = (key: string) => (isAdPlatform(key) ? shortName(AD_PLATFORMS[key].label) : key);

type Brand = AdsPanelView['brands'][number];
type Suggested = AdsPanelView['waiting'][number];
const KIND: Record<string, { tone: Tone; label: string }> = {
  FIX: { tone: 'urgent', label: 'Fix' },
  PAUSE: { tone: 'urgent', label: 'Pause' },
  REFRESH: { tone: 'waiting', label: 'New photo or video' },
  PICK_WINNER: { tone: 'info', label: 'Pick a winner' },
  RAISE_BUDGET: { tone: 'info', label: 'More budget' },
  PROMOTE: { tone: 'info', label: 'Promote a post' },
};
const kindOf = (d: Suggested) => KIND[d.kind] ?? { tone: 'waiting' as Tone, label: 'Suggestion' };

/** A set-up step on a brand that has already started with ads. Brands that never started are not a to-do. */
function setupStep(b: Brand): { tone: Tone; label: string; why: string } | null {
  if (b.facebook === false && b.platforms.length > 0)
    return { tone: 'urgent', label: 'Not connected', why: b.synced ? 'Its numbers are from the last time they were read.' : 'Its ad account is chosen, but its ads cannot be read.' };
  if (b.facebook === true && b.platforms.length === 0) return { tone: 'waiting', label: 'No ad account', why: 'Facebook is connected. The ad account is not chosen yet.' };
  if (b.platforms.length > 0 && !b.synced) return { tone: 'waiting', label: 'Not read yet', why: 'Its ad account is chosen. Its ads have not been read yet.' };
  return null;
}

function standing(b: Brand, waiting: number): { tone: Tone; label: string } {
  const setup = setupStep(b);
  if (setup?.tone === 'urgent') return setup;
  if (b.notWorking > 0) return { tone: 'urgent', label: `${b.notWorking} not working` };
  if (setup) return setup;
  if (waiting > 0) return { tone: 'waiting', label: `${waiting} to decide` };
  if (!b.synced) return { tone: 'none', label: 'Not connected' };
  return b.running > 0 ? { tone: 'clear', label: `${b.running} running` } : { tone: 'info', label: 'Nothing running' };
}

function Decision({ d, back, canAnswer }: { d: Suggested; back: string; canAnswer: boolean }) {
  const outside = d.href.startsWith('https://');
  const kind = kindOf(d);
  return (
    <li>
      <details className="wall-row" data-tone={kind.tone}>
        <summary>
          <span className="wall-dot" aria-hidden="true" />
          <span className="wall-row-text">
            <strong>{d.title}</strong>
            <small>
              {d.brandName}
              {d.platform && ` · ${platformName(d.platform)}`}
            </small>
          </span>
          <em>{kind.label}</em>
          <Icon name="chevron" size={16} className="wall-chevron" />
        </summary>
        <div className="wall-row-body">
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
        </div>
      </details>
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
    <li>
      <details className="wall-row panel-ad">
        <summary>
          <span className="wall-row-text">
            <strong>{ad.name}</strong>
            <small>
              {ad.unsorted ? 'Not sorted: the name does not say which brand' : ad.brandName} · {platformName(ad.platform)}
            </small>
          </span>
          {ad.unsorted && <StatusTag status="PENDING" label="Not sorted" />}
          {ad.test && <StatusTag status="IN_PROCESS" label={`A/B: ${ad.test.ads.length} ads`} />}
          <StatusTag status={STATE[ad.state].tone} label={STATE[ad.state].label} />
          <Icon name="chevron" size={16} className="wall-chevron" />
        </summary>
        <div className="wall-row-body">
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
        </div>
      </details>
    </li>
  );
}

export async function PanelSection({ actor, brands, brandId, sp }: SectionProps) {
  const platform = isAdPlatform(sp.platform) ? sp.platform : null;
  const view = await adsPanel(actor, { brandId, platform });
  const back = adHref('panel', { brand: brandId, platform });
  const count = (...states: AdState[]) => view.ads.filter((ad) => states.includes(ad.state)).length;
  const running = view.ads.length - count('OFF');
  const unsorted = view.ads.filter((ad) => ad.unsorted).length;
  const tests = view.ads.filter((ad) => ad.test !== null).length;
  const read = view.brands.filter((b) => b.synced).length;
  // A platform the engine cannot read yet has nothing to set up here.
  const readable = !platform || AD_PLATFORMS[platform].adapter;

  const cards = view.brands
    .map((b) => {
      const waiting = view.waiting.filter((d) => d.brandId === b.id).length;
      return { ...b, waiting, setup: readable ? setupStep(b) : null, ...(readable ? standing(b, waiting) : { tone: 'none' as Tone, label: 'Not connected' }) };
    })
    .sort((a, b) => RANK[a.tone] - RANK[b.tone] || b.running - a.running || a.name.localeCompare(b.name));
  type Card = (typeof cards)[number];

  const decisions = [...view.waiting].sort((a, b) => RANK[kindOf(a).tone] - RANK[kindOf(b).tone]);
  const setups = cards.filter((b): b is Card & { setup: NonNullable<Card['setup']> } => b.setup !== null);
  const approvals = view.prepared.filter((c) => c.status === 'PENDING_APPROVAL');
  const attention = decisions.length + setups.length + approvals.length;
  const urgent = decisions.filter((d) => kindOf(d).tone === 'urgent').length + setups.filter((b) => b.setup.tone === 'urgent').length;
  const idle = cards.filter((b) => b.tone === 'none').length;
  const coreTone: Tone = urgent > 0 ? 'urgent' : attention > 0 ? 'waiting' : read > 0 ? 'clear' : 'none';

  const known = (n: number) => (read > 0 ? String(n) : 'N/A');
  const tiles: { label: string; value: string; sub: string; tone: Tone }[] = [
    { label: 'Not working', value: known(count('NOT_WORKING', 'PROBLEM')), sub: 'needs a look', tone: read === 0 ? 'none' : count('NOT_WORKING', 'PROBLEM') > 0 ? 'urgent' : 'clear' },
    { label: 'Working', value: known(count('WORKING')), sub: 'cheaper results than last week', tone: read === 0 ? 'none' : 'clear' },
    { label: 'Running now', value: known(running), sub: `ads read for ${read} of ${plural(view.brands.length, 'brand')}`, tone: read === 0 ? 'none' : 'info' },
    { label: 'A/B tests', value: known(tests), sub: 'ads side by side', tone: read === 0 ? 'none' : 'info' },
    ...(view.showMoney
      ? [{ label: 'Spent, 7 days', value: view.spend.map((s) => money(s.cents, s.currency)).join(' + ') || 'N/A', sub: `as reported by the platforms${unsorted > 0 ? ', with ads not sorted' : ''}`, tone: (view.spend.length ? 'info' : 'none') as Tone }]
      : []),
  ];
  const adsSummary = read === 0 && view.ads.length === 0 ? 'None read yet' : `${running} running · ${count('OFF')} off${unsorted > 0 ? ` · ${unsorted} not sorted` : ''}`;

  const inRing = cards.length > RING ? cards.slice(0, RING - 1) : cards;
  const rest = cards.length - inRing.length;
  const nodes = [
    ...inRing.map((b) => ({ key: b.id, href: `#brand-${b.id}`, mark: initials(b.name), name: b.name, tone: b.tone, badge: b.waiting + (b.setup ? 1 : 0), say: `${b.name}: ${b.label}` })),
    ...(rest > 0 ? [{ key: 'rest', href: '#brands', mark: `+${rest}`, name: 'More brands', tone: cards[inRing.length]!.tone, badge: 0, say: `${rest} more brands, in the list below` }] : []),
  ];

  const decisionRow = (d: Suggested) => <Decision key={d.id} d={d} back={`${back}#decisions`} canAnswer={view.canAnswer} />;
  const setupRow = (b: (typeof setups)[number]) => (
    <li key={`setup-${b.id}`} className="wall-row wall-line" data-tone={b.setup.tone}>
      <span className="wall-dot" aria-hidden="true" />
      <span className="wall-row-text">
        <strong>
          {b.name}: {b.setup.label.toLowerCase()}
        </strong>
        <small>{b.setup.why}</small>
      </span>
      {nextStep(b)}
    </li>
  );
  const rows = [
    ...decisions.filter((d) => kindOf(d).tone === 'urgent').map(decisionRow),
    ...setups.map(setupRow),
    ...approvals.map((c) => (
      <li key={`approval-${c.id}`} className="wall-row wall-line" data-tone="waiting">
        <span className="wall-dot" aria-hidden="true" />
        <span className="wall-row-text">
          <strong>{c.name}</strong>
          <small>
            {c.brandName} · {platformName(c.platform)} · waiting for approval
          </small>
        </span>
        <a href={adHref('approvals', { brand: c.brandId })}>See approvals</a>
      </li>
    )),
    ...decisions.filter((d) => kindOf(d).tone !== 'urgent').map(decisionRow),
  ];

  return (
    <div className="ads-wall">
      <Suspense>
        <OpenCards />
      </Suspense>
      <header className="wall-head">
        <div>
          <h1>Ads panel</h1>
          <p>Every brand and every ad platform on one screen: what needs you, what runs, and what works.</p>
        </div>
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
      </header>
      {!readable && <p className="wall-note">{platformName(platform!)} is not connected to the engine yet, so there is nothing to read here.</p>}

      <section className="wall-top">
        <WallHub label="Brands" tone={coreTone} nodes={nodes} coreHref="#decisions">
          {attention > 0 ? (
            <>
              <strong>{attention}</strong>
              <span>{attention === 1 ? 'needs you' : 'need you'}</span>
            </>
          ) : read > 0 ? (
            <>
              <Icon name="check" size={32} />
              <span>Nothing waits</span>
            </>
          ) : (
            <>
              <strong>N/A</strong>
              <span>no ads read yet</span>
            </>
          )}
        </WallHub>

        <div className="wall-side">
          <dl className="wall-totals">
            {tiles.map((tile) => (
              <div key={tile.label} data-tone={tile.tone}>
                <dt>{tile.label}</dt>
                <dd>
                  {tile.value.split(' + ').map((part, i) => (
                    <span key={part}>
                      {i > 0 && ' + '}
                      {part}
                    </span>
                  ))}
                </dd>
                <dd className="wall-sub">{tile.sub}</dd>
              </div>
            ))}
          </dl>
          <section className="wall-mine" id="decisions" aria-labelledby="wall-mine">
            <h2 id="wall-mine">Waits for you {attention > 0 && <span>{attention}</span>}</h2>
            {rows.length > 0 ? <ul className="wall-list">{rows.slice(0, 5)}</ul> : <p>Nothing to decide right now.</p>}
            {rows.length > 5 && (
              <details className="wall-more">
                <summary>And {rows.length - 5} more</summary>
                <ul className="wall-list">{rows.slice(5)}</ul>
              </details>
            )}
            {readable && idle > 0 && (
              <p className="wall-quiet">
                <a href="#brands">{plural(idle, 'brand')}</a> {idle === 1 ? 'has' : 'have'} not started with ads here. {idle === 1 ? 'It is' : 'They are'} not counted above.
              </p>
            )}
          </section>
        </div>
        <section className="wall-how" aria-labelledby="wall-how">
          <h2 id="wall-how">How to read this</h2>
          <ul className="wall-key">
            <li data-tone="urgent"><span className="wall-dot" aria-hidden="true" /> Not working, or lost its connection</li>
            <li data-tone="waiting"><span className="wall-dot" aria-hidden="true" /> Waits for a decision or a set-up step</li>
            <li data-tone="clear"><span className="wall-dot" aria-hidden="true" /> Running, nothing to do</li>
            <li data-tone="info"><span className="wall-dot" aria-hidden="true" /> Connected, nothing running</li>
            <li data-tone="none"><span className="wall-dot" aria-hidden="true" /> Not started with ads here</li>
          </ul>
          <p>Your answers teach the agent. Agreeing changes nothing on the ad platform by itself: use the link to do it. New ads still need approval.</p>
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
      </section>

      <section id="brands" className="wall-brands" aria-labelledby="wall-brands">
        <h2 id="wall-brands">Brands</h2>
        <div className="wall-grid">
          {cards.map((b) => {
            const mine = view.ads.filter((ad) => ad.brandId === b.id);
            const loose = mine.filter((ad) => ad.unsorted).length;
            const n = (value: number) => (b.synced ? value : 'N/A');
            return (
              <details className="wall-card" key={b.id} id={`brand-${b.id}`} data-tone={b.tone} open={cards.length === 1}>
                <summary>
                  <span className="wall-icon" aria-hidden="true">
                    {initials(b.name)}
                  </span>
                  <span className="wall-row-text">
                    <strong>{b.name}</strong>
                    <small>{b.platforms.map(shortName).join(', ') || 'No ad account'}</small>
                  </span>
                  <span className="wall-chip">{b.label}</span>
                  <Icon name="chevron" size={16} className="wall-chevron" />
                </summary>
                <div className="wall-card-body">
                  <dl className="wall-numbers">
                    <div>
                      <dt>Running</dt>
                      <dd>{n(b.running)}</dd>
                    </div>
                    <div>
                      <dt>Working</dt>
                      <dd>{n(b.working)}</dd>
                    </div>
                    <div>
                      <dt>Not working</dt>
                      <dd>{n(b.notWorking)}</dd>
                    </div>
                    <div>
                      <dt>Off</dt>
                      <dd>{n(b.off)}</dd>
                    </div>
                  </dl>
                  {!b.synced && <p>Its ads have not been read yet, so there are no numbers to show.</p>}
                  {b.synced && b.facebook === false && <p>Facebook is not connected now. These numbers are from the last time they were read.</p>}
                  {loose > 0 && <p>{loose === 1 ? '1 ad here is' : `${loose} ads here are`} not sorted: the name does not say which brand.</p>}
                  <div className="wall-links">
                    {nextStep(b)}
                    {b.waiting > 0 && <a href="#decisions">{b.waiting} to decide</a>}
                    <a href={`#teach-${b.id}`}>Agent knows {b.taughtCount} of 5</a>
                    {view.brands.length > 1 && <a href={adHref('panel', { brand: b.id, platform })}>Show only this brand</a>}
                  </div>
                </div>
              </details>
            );
          })}
        </div>
      </section>

      <details className="wall-fold" id="ads" open={brandId !== null}>
        <summary>
          <span>All ads</span>
          <span className="wall-fold-count">{adsSummary}</span>
          <Icon name="chevron" size={18} className="wall-chevron" />
        </summary>
        <div className="wall-fold-body">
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
        </div>
      </details>

      <details className="wall-fold" id="teach">
        <summary>
          <span>Teach the agent</span>
          <span className="wall-fold-count">{plural(view.brands.length, 'brand')}</span>
          <Icon name="chevron" size={18} className="wall-chevron" />
        </summary>
        <div className="wall-fold-body">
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
        </div>
      </details>
    </div>
  );
}
