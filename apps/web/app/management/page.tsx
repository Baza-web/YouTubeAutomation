import { Suspense } from 'react';
import type { Metadata } from 'next';
import { managementView, type AdsHealth, type AgentHealth, type BrandRoom, type ManagementTask, type ManagementTone } from '@baza/api';
import { requirePermission, viewerCan } from '../../lib/account-context';
import { tryAdActor } from '../../lib/ad-actor';
import { Icon } from '../icons';
import { MainNav } from '../main-nav';
import { OpenCards } from '../open-cards';
import { RING, WallHub, initials } from '../wall-hub';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Management Panel · Baza' };

/**
 * The Management Panel: what waits, then every brand with its videos,
 * accounts, ads and agents. It only looks and links. The facts, and who may
 * see which, come from management/control-room.service.ts.
 */

const ADS: Record<AdsHealth, { tone: ManagementTone; label: string }> = {
  OFF: { tone: 'none', label: 'N/A' },
  NOT_CONNECTED: { tone: 'none', label: 'Not connected' },
  SIGN_IN_FAILED: { tone: 'urgent', label: 'Sign-in failed' },
  NO_ACCOUNT: { tone: 'waiting', label: 'No ad account chosen' },
  SWITCHED_OFF: { tone: 'none', label: 'Ad account switched off' },
  NO_ACCESS: { tone: 'urgent', label: 'No access' },
  NOT_READ: { tone: 'waiting', label: 'Not read yet' },
  READ_FAILED: { tone: 'urgent', label: 'Last read failed' },
  STALE: { tone: 'urgent', label: 'Old numbers' },
  // Not green: the sync does not store whether it reached the last page.
  RECENT: { tone: 'info', label: 'Read lately, coverage unknown' },
};
const AGENT: Record<AgentHealth, { tone: ManagementTone; label: string }> = {
  ON_TIME: { tone: 'clear', label: 'On time' },
  LATE: { tone: 'waiting', label: 'Running late' },
  FAILED: { tone: 'urgent', label: 'Had a problem' },
  WORKING: { tone: 'info', label: 'Working now' },
  OFF: { tone: 'none', label: 'Switched off' },
  NO_ROUND: { tone: 'none', label: 'No round yet' },
  UNKNOWN: { tone: 'none', label: 'N/A' },
  // It only writes when something changed, so nothing here can say whether it is late.
  NO_SCHEDULE: { tone: 'info', label: 'Works when needed' },
};
const SIGN_IN: Record<string, { tone: ManagementTone; label: string }> = {
  // Stored when the person signed in. Nobody asked the platform again, so this is not green.
  CONNECTED: { tone: 'info', label: 'Signed in' },
  NOT_CONNECTED: { tone: 'none', label: 'Not connected' },
  PENDING: { tone: 'waiting', label: 'Sign-in not finished' },
  FAILED: { tone: 'urgent', label: 'Needs a new sign-in' },
  CHOOSE_PAGE: { tone: 'waiting', label: 'Page not chosen' },
  BY_HAND: { tone: 'info', label: 'Posted by hand' },
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const time = (d: Date) => `${new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }).format(d)} UTC`;
function ago(d: Date, now: Date): string {
  const minutes = Math.max(0, Math.round((now.getTime() - d.getTime()) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${plural(hours, 'hour')} ago` : `${Math.round(hours / 24)} days ago`;
}

/** A count from a read that may not hold everything: zero means none were seen. */
const seen = (n: number | null) => (n === null ? 'N/A' : n === 0 ? 'None seen' : n);

function Row({ task }: { task: ManagementTask }) {
  return (
    <li className="wall-row wall-line" data-tone={task.tone}>
      <span className="wall-dot" aria-hidden="true" />
      <span className="wall-row-text">
        <strong>{task.title}</strong>
        <small>
          {task.brandName} · {task.detail}
        </small>
      </span>
      <em>{task.tone === 'urgent' ? 'Urgent' : 'Waiting'}</em>
      <a href={task.href} aria-label={`${task.allowed ? task.action : 'Look'}: ${task.brandName}, ${task.title}`}>
        {task.allowed ? task.action : 'Look'}
      </a>
    </li>
  );
}

function Line({ tone, name, state, sub, href }: { tone: ManagementTone; name: string; state: string; sub?: string | null; href?: string }) {
  return (
    <li className="wall-state" data-tone={tone}>
      <span className="wall-dot" aria-hidden="true" />
      <span className="wall-row-text">
        <strong>{href ? <a href={href}>{name}</a> : name}</strong>
        {sub && <small>{sub}</small>}
      </span>
      <em>{state}</em>
    </li>
  );
}

function BrandCard({ b, now, adsOn, canApprove }: { b: BrandRoom; now: Date; adsOn: boolean; canApprove: boolean }) {
  const page = `/brands/${b.slug}`;
  const v = b.videos;
  const late = b.agents.filter((a) => a.health === 'LATE' || a.health === 'FAILED').length;
  const unknown = b.agents.filter((a) => a.health === 'UNKNOWN').length;
  const fresh = b.agents.reduce((sum, a) => sum + (a.fresh ?? 0), 0);
  const ads = b.ads ? ADS[b.ads.health] : ADS.OFF;
  return (
    <details className="wall-card" id={`brand-${b.id}`} data-tone={b.tone}>
      <summary>
        <span className="wall-icon" aria-hidden="true">
          {initials(b.name)}
        </span>
        <span className="wall-row-text">
          <strong>{b.name}</strong>
          <small>{v ? `${v.waiting} to approve · ${v.scheduled} scheduled` : 'Videos: N/A'}</small>
          {b.partial.length > 0 && <span className="wall-partial">Partial data: {b.partial.join(', ')} N/A</span>}
        </span>
        <span className="wall-chip">{b.label}</span>
        <Icon name="chevron" size={16} className="wall-chevron" />
      </summary>
      <div className="wall-card-body">
        <dl className="wall-numbers">
          {(
            [
              ['To approve', v?.waiting],
              ['Scheduled', v?.scheduled],
              ['Did not post', v && v.failed + v.late],
              ['Posted, 7d', v?.posted7d],
            ] as const
          ).map(([name, value]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>{value ?? 'N/A'}</dd>
            </div>
          ))}
        </dl>
        {v?.nextAt && <p>Next post: {time(v.nextAt)}</p>}
        {!!v?.unscheduled && <p>{plural(v.unscheduled, 'approved video has', 'approved videos have')} no time yet.</p>}
        {b.autoPostPaused && <p>Automatic posting is paused.</p>}
        <div className="wall-links">
          <a href={`${page}#review`}>{!canApprove ? 'Open brand' : v?.waiting ? 'Review videos' : 'Open brand'}</a>
          <a href={`${page}#schedule`}>Schedule</a>
          {adsOn && <a href={`/advertisements/panel?brand=${encodeURIComponent(b.id)}`}>Ads panel</a>}
        </div>

        <details className="wall-more" id={`accounts-${b.id}`}>
          <summary>
            Accounts and Drive
            <Icon name="chevron" size={14} className="wall-chevron" />
          </summary>
          <ul>
            {b.accounts === null && <Line tone="none" name="Accounts" state="N/A" sub="Could not be read just now." />}
            {b.accounts?.length === 0 && <Line tone="none" name="Accounts" state="None chosen" />}
            {b.accounts?.map((c) => (
              <Line key={c.platform} name={c.label} tone={SIGN_IN[c.status]!.tone} state={SIGN_IN[c.status]!.label} sub={c.status !== 'CONNECTED' ? null : c.since ? `Since ${time(c.since)}` : 'Date not recorded'} />
            ))}
            {b.drive.needed && <Line name="Drive folder" tone={b.drive.folder ? 'info' : 'none'} state={b.drive.folder ? 'Chosen' : 'Not chosen'} sub={b.drive.folder} />}
          </ul>
        </details>

        <details className="wall-more" id={`ads-${b.id}`}>
          <summary>
            Ads <small>{ads.label}</small>
            <Icon name="chevron" size={14} className="wall-chevron" />
          </summary>
          {!b.ads && (adsOn ? <p>Its ad records could not be read just now, so nothing here says whether its ads are fine. Reload to try again, or <a href={`/advertisements/running?brand=${encodeURIComponent(b.id)}`}>open its running ads</a>.</p> : <p>Ads are not switched on for this site.</p>)}
          {b.ads && (
            <>
              <dl className="wall-numbers">
                <div>
                  <dt>Running</dt>
                  <dd>{seen(b.ads.running)}</dd>
                </div>
                <div>
                  <dt>Not working</dt>
                  <dd>{seen(b.ads.notWorking)}</dd>
                </div>
                <div>
                  <dt>To answer</dt>
                  <dd>{b.ads.toDecide}</dd>
                </div>
                <div>
                  <dt>To approve</dt>
                  <dd>{b.ads.approvals + (b.ads.budgetRequests ?? 0)}</dd>
                </div>
              </dl>
              <ul>
                {b.ads.accounts.map((a) => (
                  <Line key={a.id} name={a.name} tone={a.readAt ? 'info' : 'none'} state={a.readAt ? `Last recorded read ${ago(a.readAt, now)}` : 'Never read'} sub={`${a.platform}${a.shared ? ' · shared: only this brand’s sorted ads are counted' : ''}`} />
                ))}
              </ul>
              {b.ads.readAt && <p>Coverage unknown: a read can stop before the last ad, so there may be more than is shown.</p>}
              {b.ads.accounts.length === 0 && <p>No ad account yet, so there are no numbers to show.</p>}
            </>
          )}
        </details>

        <details className="wall-more" id={`agents-${b.id}`}>
          <summary>
            Agents <small>{[late > 0 && `${late} need${late === 1 ? 's' : ''} a look`, fresh > 0 && `${fresh} new ${fresh === 1 ? 'tip' : 'tips'}`, unknown > 0 && `${unknown} N/A`].filter(Boolean).join(' · ') || `${b.agents.length}`}</small>
            <Icon name="chevron" size={14} className="wall-chevron" />
          </summary>
          {unknown > 0 && <p>{plural(unknown, 'agent')} could not be read just now. The rest is as recorded.</p>}
          <ul>
            {b.agents.map((a) => (
              <Line key={a.key} name={a.label} href={a.href} tone={AGENT[a.health].tone} state={AGENT[a.health].label} sub={[a.lastAt ? `Last round ${ago(a.lastAt, now)}` : null, a.fresh ? plural(a.fresh, 'new tip') : null, a.note && (a.note.length > 140 ? `${a.note.slice(0, 139)}…` : a.note)].filter(Boolean).join(' · ')} />
            ))}
          </ul>
        </details>
      </div>
    </details>
  );
}

export default async function ManagementPage() {
  const viewer = await requirePermission('view');
  const canApprove = viewerCan(viewer, 'approve');
  // A sign-in sees every brand of its own business: there are no brand-only sign-ins yet (docs/management-panel.md).
  const view = await managementView({ accountId: viewer.accountId, brandIds: 'ALL', canApprove, canSetUp: viewerCan(viewer, 'setup'), ads: await tryAdActor() });
  const { tasks, brands, at: now } = view;
  const { adsOn } = view.scope;

  const known = brands.filter((b) => b.videos !== null);
  const sum = (pick: (v: NonNullable<BrandRoom['videos']>) => number) => (known.length ? String(known.reduce((n, b) => n + pick(b.videos!), 0)) : 'N/A');
  const nextAt = view.next?.[0]?.at ?? null;
  const readAds = brands.filter((b) => b.ads?.running != null);
  const running = readAds.reduce((n, b) => n + b.ads!.running!, 0);
  const oldest = readAds.flatMap((b) => b.ads!.accounts.flatMap((a) => (a.readAt ? [a.readAt] : []))).sort((x, y) => x.getTime() - y.getTime())[0];
  const unsorted = (view.shared ?? []).reduce((n, a) => n + (a.unsorted ?? 0), 0);
  const tone = (value: string, bad: ManagementTone): ManagementTone => (value === 'N/A' ? 'none' : value === '0' ? 'info' : bad);
  const waiting = sum((v) => v.waiting);
  const stuck = sum((v) => v.failed + v.late);
  const tiles: { label: string; value: string; sub: string; tone: ManagementTone }[] = [
    { label: 'To approve', value: waiting, sub: 'videos waiting for a yes', tone: tone(waiting, 'waiting') },
    { label: 'Did not post', value: stuck, sub: 'failed, or past their time', tone: tone(stuck, 'urgent') },
    { label: 'Scheduled', value: sum((v) => v.scheduled), sub: nextAt ? `next: ${time(nextAt)}` : 'nothing booked ahead', tone: tone(sum((v) => v.scheduled), 'info') },
    { label: 'Posted, 7 days', value: sum((v) => v.posted7d), sub: 'on all platforms', tone: tone(sum((v) => v.posted7d), 'info') },
    {
      label: 'Ad campaigns seen running',
      value: readAds.length ? String(seen(running)) : 'N/A',
      sub: !adsOn ? 'ads are not switched on' : view.failed.includes('ads') ? 'could not be read just now' : readAds.length === 0 ? 'no ads have been read yet' : `last recorded reads, for ${readAds.length} of ${plural(brands.length, 'brand')}${oldest ? `, oldest ${ago(oldest, now)}` : ''} · coverage unknown, there may be more${unsorted ? ` · ${unsorted} not sorted, not counted` : ''}`,
      tone: readAds.length ? 'info' : 'none',
    },
  ];

  const mine = tasks.filter((t) => t.allowed);
  const others = canApprove ? tasks.length - mine.length : 0;
  const list = canApprove ? [...mine, ...tasks.filter((t) => !t.allowed)] : tasks;
  const attention = canApprove ? mine.length : tasks.length;
  const sure = view.failed.length === 0 && brands.some((b) => b.tone !== 'none');
  // Ads that were never seen could still need somebody: no green over a business that has ad accounts.
  const adsUnproven = brands.some((b) => b.ads && b.ads.accounts.length > 0) || !!view.shared?.length;
  const coreTone: ManagementTone = tasks.some((t) => t.tone === 'urgent') ? 'urgent' : attention > 0 ? 'waiting' : sure ? (adsUnproven ? 'info' : 'clear') : 'none';

  const inRing = brands.length > RING ? brands.slice(0, RING - 1) : brands;
  const rest = brands.length - inRing.length;
  const nodes = [
    ...inRing.map((b) => ({ key: b.id, href: `#brand-${b.id}`, mark: initials(b.name), name: b.name, tone: b.tone, badge: b.tasks, say: `${b.name}: ${b.label}${b.partial.length > 0 ? `. Partial data: ${b.partial.join(', ')} not available` : ''}` })),
    ...(rest > 0 ? [{ key: 'rest', href: '#brands', mark: `+${rest}`, name: 'More brands', tone: brands[inRing.length]!.tone, badge: 0, say: `${rest} more brands, in the list below` }] : []),
  ];

  // One line per agent over every brand; the brand cards hold each one's own record.
  const agents = [...new Map(brands.flatMap((b) => b.agents.map((a) => [a.key, a.label] as const)))].map(([key, label]) => {
    const all = brands.flatMap((b) => b.agents.filter((a) => a.key === key));
    const n = (health: AgentHealth) => all.filter((a) => a.health === health).length;
    const last = all.flatMap((a) => (a.lastAt ? [a.lastAt] : [])).sort((x, y) => y.getTime() - x.getTime())[0];
    const worst = (['FAILED', 'LATE', 'UNKNOWN', 'WORKING', 'ON_TIME', 'NO_SCHEDULE', 'OFF', 'NO_ROUND'] as const).find((h) => n(h) > 0)!;
    const parts = (['FAILED', 'LATE', 'UNKNOWN', 'WORKING', 'ON_TIME', 'NO_SCHEDULE', 'OFF', 'NO_ROUND'] as const).filter((h) => n(h) > 0).map((h) => `${n(h)} ${h === 'UNKNOWN' ? 'N/A' : AGENT[h].label.toLowerCase()}`);
    const tips = all.reduce((total, a) => total + (a.fresh ?? 0), 0);
    // Green only when it is on time for every brand it works for.
    const partly = worst === 'ON_TIME' && n('NO_ROUND') > 0;
    return { key, label, worst, tone: partly ? ('info' as const) : AGENT[worst].tone, state: partly ? 'On time where it ran' : AGENT[worst].label, sub: [`${parts.join(', ')} (of ${plural(all.length, 'brand')})`, last && `last round ${ago(last, now)}`, tips > 0 && plural(tips, 'new tip')].filter(Boolean).join(' · ') };
  });
  const agentTrouble = agents.filter((a) => a.worst === 'FAILED' || a.worst === 'LATE').length;
  const agentUnknown = agents.filter((a) => a.worst === 'UNKNOWN').length;

  return (
    <div className="wrap ads-wrap">
      <MainNav crumb="Management Panel" management />
      <main className="ads-wall">
        <Suspense>
          <OpenCards />
        </Suspense>
        <header className="wall-head">
          <div>
            <h1>Management Panel</h1>
            <p>
              Every brand of {viewer.companyName} on one screen: videos, accounts, ads and agents. It only shows and links; nothing is changed from here.
            </p>
          </div>
        </header>
        {view.failed.length > 0 && <p className="wall-note" role="status"><strong>Partial data.</strong> Could not be read just now: {view.failed.join(', ')}. Only those parts say N/A; the rest is as recorded. Reload to try again{view.failed.includes('ads') && <>, or <a href="/advertisements/running">open the running ads</a></>}.</p>}

        <section className="wall-top">
          <WallHub label="Brands" tone={coreTone} nodes={nodes} coreHref="#waits">
            {attention > 0 ? (
              <>
                <strong>{attention}</strong>
                <span>{!canApprove ? 'waiting' : attention === 1 ? 'needs you' : 'need you'}</span>
              </>
            ) : sure ? (
              <>
                {!adsUnproven && <Icon name="check" size={32} />}
                <span>{adsUnproven ? 'No known tasks' : 'Nothing waits'}</span>
              </>
            ) : (
              <>
                <strong>N/A</strong>
                <span>nothing to go by yet</span>
              </>
            )}
          </WallHub>

          <div className="wall-side">
            <dl className="wall-totals">
              {tiles.map((tile) => (
                <div key={tile.label} data-tone={tile.tone}>
                  <dt>{tile.label}</dt>
                  <dd>{tile.value}</dd>
                  <dd className="wall-sub">{tile.sub}</dd>
                </div>
              ))}
            </dl>
            <section className="wall-mine" id="waits" aria-labelledby="wall-waits">
              <h2 id="wall-waits">
                {canApprove ? 'Waits for you' : 'Waiting in this business'} {attention > 0 && <span>{attention}</span>}
              </h2>
              {list.length > 0 ? (
                <ul className="wall-list">
                  {list.slice(0, 5).map((t) => (
                    <Row key={t.key} task={t} />
                  ))}
                </ul>
              ) : (
                <p>{!sure ? 'Nothing recorded yet.' : adsUnproven ? 'No known tasks. Not every ad may have been read.' : 'Nothing to do right now.'}</p>
              )}
              {list.length > 5 && (
                <details className="wall-more" id="waits-more">
                  <summary>And {list.length - 5} more</summary>
                  <ul className="wall-list">
                    {list.slice(5).map((t) => (
                      <Row key={t.key} task={t} />
                    ))}
                  </ul>
                </details>
              )}
              {view.failed.length > 0 && <p className="wall-quiet">Not a full list: tasks from {view.failed.join(', ')} are missing.</p>}
              {!canApprove && list.length > 0 && <p className="wall-quiet">Your sign-in can look but not approve. A manager or the owner does these.</p>}
              {others > 0 && <p className="wall-quiet">{others === 1 ? '1 of these is' : `${others} of these are`} for somebody else in your business.</p>}
            </section>
          </div>
          <section className="wall-how" aria-labelledby="wall-how">
            <h2 id="wall-how">How to read this</h2>
            <ul className="wall-key">
              <li data-tone="urgent"><span className="wall-dot" aria-hidden="true" /> Broken, or did not happen</li>
              <li data-tone="waiting"><span className="wall-dot" aria-hidden="true" /> Waits for somebody</li>
              <li data-tone="clear"><span className="wall-dot" aria-hidden="true" /> Checked lately, nothing to do</li>
              <li data-tone="info"><span className="wall-dot" aria-hidden="true" /> A fact, not a check</li>
              <li data-tone="none"><span className="wall-dot" aria-hidden="true" /> Not started, or not known</li>
            </ul>
            <p>
              From the engine&apos;s own records at {time(now)}. Watchdog&apos;s last check: {view.watchdogAt ? ago(view.watchdogAt, now) : 'N/A'}. &quot;Signed in&quot; means somebody signed in on that date; it is not tested when you open this page.
            </p>
          </section>
        </section>

        <section id="brands" className="wall-brands" aria-labelledby="wall-brands">
          <h2 id="wall-brands">Brands</h2>
          {brands.length === 0 && <p>No brands yet. {viewerCan(viewer, 'setup') && <a href="/#brands">Add the first one on the Dashboard.</a>}</p>}
          <div className="wall-grid">
            {brands.map((b) => (
              <BrandCard key={b.id} b={b} now={now} adsOn={adsOn} canApprove={canApprove} />
            ))}
          </div>
        </section>

        <details className="wall-fold" id="next">
          <summary>
            <span>Next posts</span>
            <span className="wall-fold-count">{view.next === null ? 'N/A' : view.next.length === 0 ? 'Nothing booked' : `next ${view.next.length}`}</span>
            <Icon name="chevron" size={18} className="wall-chevron" />
          </summary>
          <div className="wall-fold-body">
            {!view.next?.length && <p>{view.next === null ? 'Could not be read just now.' : 'No approved video has a time ahead.'}</p>}
            <ul>
              {view.next?.map((item) => (
                <Line key={item.id} tone="info" name={item.title} href={item.href} state={time(item.at)} sub={`${item.brandName} · ${item.platform}`} />
              ))}
            </ul>
          </div>
        </details>

        <details className="wall-fold" id="agents">
          <summary>
            <span>Agents</span>
            <span className="wall-fold-count">{agents.length === 0 ? 'N/A' : [agentTrouble > 0 ? `${agentTrouble} of ${agents.length} need a look` : `${agents.length} agents`, agentUnknown > 0 && `${agentUnknown} N/A`].filter(Boolean).join(' · ')}</span>
            <Icon name="chevron" size={18} className="wall-chevron" />
          </summary>
          <div className="wall-fold-body">
            <ul>
              {agents.map((a) => (
                <Line key={a.key} name={a.label} tone={a.tone} state={a.state} sub={a.sub} />
              ))}
            </ul>
            {adsOn && (
              <div className="wall-links">
                <a href="/advertisements/agents">Open the ad agents</a>
              </div>
            )}
          </div>
        </details>

        {adsOn && (
          <details className="wall-fold" id="shared">
            <summary>
              <span>Shared and unsorted ad accounts</span>
              <span className="wall-fold-count">{view.shared === null ? 'N/A' : view.shared.length === 0 ? 'None' : view.shared.length}</span>
              <Icon name="chevron" size={18} className="wall-chevron" />
            </summary>
            <div className="wall-fold-body">
              {!view.shared?.length && <p>{view.shared === null ? 'Could not be read just now.' : 'Every ad account belongs to one brand, or none is set up.'}</p>}
              <ul>
                {view.shared?.map((a) => (
                  <Line
                    key={a.id}
                    name={a.name}
                    href={a.href}
                    tone={a.kind === 'NO_BRAND' || a.unsorted ? 'waiting' : 'info'}
                    state={a.kind === 'NO_BRAND' ? 'No brand chosen' : a.unsorted === null ? 'Unsorted: N/A' : a.unsorted === 0 ? 'No unsorted ads seen' : `${a.unsorted} not sorted`}
                    sub={[a.platform, a.kind === 'SHARED' && `used by ${a.brands.join(', ')}${a.others ? ' and others' : ''}`, a.readAt ? `last recorded read ${ago(a.readAt, now)}, coverage unknown` : 'never read'].filter(Boolean).join(' · ')}
                  />
                ))}
              </ul>
              {!!view.shared?.length && <p>Ads whose name does not say which brand are not given to any brand on this page.</p>}
            </div>
          </details>
        )}
        {adsOn && (
          <div className="wall-links wall-drill">
            <a href="/advertisements/panel">Open the Ads panel</a>
            <a href="/advertisements/approvals">Ad approvals</a>
          </div>
        )}
      </main>
    </div>
  );
}
