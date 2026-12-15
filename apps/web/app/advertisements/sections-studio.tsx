import {
  AD_PLATFORMS,
  STUDIO_GOALS,
  STUDIO_STEPS,
  STUDIO_STEP_INFO,
  adStudioBrand,
  adStudioDirectory,
  brandMetaLogin,
  can,
  launchesFor,
  type BrandMetaLoginView,
  type StudioBrandCard,
  type StudioFilter,
  type StudioStep,
} from '@baza/api/advertisements';
import { socialConnectionService } from '@baza/api';
import { linkMetaAdAccountAction, startAdAction, submitCampaignAction, syncBrandAdsAction } from './actions';
import { Back, StatusTag, adHref, day, money } from './ads-ui';
import { ContentPicker } from './sections-content';
import type { SectionProps } from './sections-core';
import { StudioWords } from './studio-words';
import { LaunchPanel } from './launch-ui';
import { CopyLink, SubmitButton } from '../ui';
import { Icon } from '../icons';

/**
 * The Ad Studio: the Advertisements home (every brand as a card) and one
 * brand's guided page, laid out like the Human Studio on a brand page.
 * Seven steps, each one plain: sign in with Facebook, pick the ad account,
 * pick a photo or video, write the words, set budget and dates, get it
 * approved by someone else, then watch it run.
 */

const STEP_ANCHOR: Record<StudioStep, string> = {
  FACEBOOK: 'step-facebook',
  ACCOUNT: 'step-account',
  CONTENT: 'step-content',
  WORDS: 'step-words',
  CAMPAIGN: 'step-budget',
  APPROVAL: 'step-approval',
  LIVE: 'step-live',
};

const STEP_ICON: Record<StudioStep, Parameters<typeof Icon>[0]['name']> = {
  FACEBOOK: 'link',
  ACCOUNT: 'users',
  CONTENT: 'film',
  WORDS: 'text',
  CAMPAIGN: 'calendar',
  APPROVAL: 'send',
  LIVE: 'chart',
};

function studioHref(brandId: string, step?: StudioStep | null, params: Record<string, string | undefined> = {}) {
  return `${adHref('studio', { brand: brandId, ...params })}${step ? `#${STEP_ANCHOR[step]}` : ''}`;
}

const FACEBOOK_TEXT: Record<StudioBrandCard['facebook'], string> = {
  CONNECTED: 'Facebook connected',
  PENDING: 'Facebook sign-in not finished',
  FAILED: 'Facebook sign-in failed',
  NOT_CONNECTED: 'Facebook not connected',
};

function cardStatus(c: StudioBrandCard): string {
  if (c.runningOnMeta > 0) return `${c.runningOnMeta} campaign${c.runningOnMeta === 1 ? '' : 's'} running on Meta`;
  if (c.waitingApproval > 0) return `${c.waitingApproval} waiting for approval`;
  if (c.nextStep === 'FACEBOOK') return 'Start by signing in with Facebook';
  if (c.nextStep === 'ACCOUNT') return 'Facebook connected. Choose the ad account next.';
  if (c.campaigns > 0) return `${c.campaigns} campaign${c.campaigns === 1 ? '' : 's'} saved`;
  return `${c.adAccounts} ad account${c.adAccounts === 1 ? '' : 's'} ready`;
}

function nextLabel(step: StudioStep | null): string {
  if (!step) return 'Open';
  if (step === 'FACEBOOK') return 'Sign in with Facebook';
  if (step === 'ACCOUNT') return 'Choose the ad account';
  if (step === 'CONTENT' || step === 'WORDS') return 'Make an ad';
  if (step === 'CAMPAIGN') return 'Set budget and dates';
  if (step === 'APPROVAL') return 'See approvals';
  return 'See running ads';
}

function Dots({ done, next }: { done: Record<StudioStep, boolean>; next: StudioStep | null }) {
  const count = STUDIO_STEPS.filter((s) => done[s]).length;
  return (
    <div className="adst-dots" aria-label={`${count} of ${STUDIO_STEPS.length} steps done`}>
      {STUDIO_STEPS.map((s) => (
        <span key={s} className={`adst-dot${done[s] ? ' is-done' : s === next ? ' is-next' : ''}`} title={STUDIO_STEP_INFO[s].label} />
      ))}
      <span className="ads-muted">
        {count} of {STUDIO_STEPS.length} done
      </span>
    </div>
  );
}

// ── Home: every brand as a card ──────────────────────────────────────────
const FILTERS: { key: StudioFilter; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'attention', label: 'Needs you' },
  { key: 'live', label: 'Live' },
  { key: 'setup', label: 'Not set up' },
];

export async function StudioHome({ actor, sp }: SectionProps) {
  const show = (FILTERS.some((f) => f.key === sp.show) ? sp.show : 'all') as StudioFilter;
  const q = (sp.q ?? '').slice(0, 80);
  const { cards, totals } = await adStudioDirectory(actor, { q, show });
  const count: Record<StudioFilter, number> = { all: totals.brands, attention: totals.attention, live: totals.live, setup: totals.setup };
  return (
    <>
      <section className="card adst-find">
        <form method="GET" action="/advertisements" className="adst-search" role="search">
          <label className="sr-only" htmlFor="adst-q">
            Find a brand
          </label>
          <input id="adst-q" type="search" name="q" defaultValue={q} placeholder="Find a brand by name or niche" />
          {show !== 'all' && <input type="hidden" name="show" value={show} />}
          <button type="submit" className="secondary">
            Find
          </button>
        </form>
        <nav className="ads-subtabs" aria-label="Show">
          {FILTERS.map((f) => (
            <a key={f.key} href={adHref('home', { show: f.key === 'all' ? undefined : f.key, q: q || undefined })} className={f.key === show ? 'is-current' : undefined}>
              {f.label} <span className="ads-muted">{count[f.key]}</span>
            </a>
          ))}
        </nav>
      </section>

      {cards.length === 0 ? (
        <section className="card empty-state">
          <p>{q ? `No brand matches “${q}”.` : 'No brands here.'}</p>
          {(q || show !== 'all') && <a href="/advertisements">Show every brand</a>}
        </section>
      ) : (
        <div className="adst-grid">
          {cards.map((c) => (
            <article key={c.brandId} className={`card adst-card${c.needsAttention ? ' needs-you' : ''}`}>
              <div className="adst-card-head">
                <h2>
                  <a href={studioHref(c.brandId)}>{c.name}</a>
                </h2>
                {c.niche && <span className="ads-muted adst-niche">{c.niche}</span>}
              </div>
              <Dots done={c.done} next={c.nextStep} />
              <p className="adst-line">{cardStatus(c)}</p>
              <ul className="adst-facts">
                <li className={c.facebook === 'CONNECTED' ? 'is-good' : c.facebook === 'FAILED' ? 'is-bad' : undefined}>
                  <Icon name="link" size={13} /> {FACEBOOK_TEXT[c.facebook]}
                </li>
                <li>
                  <Icon name="users" size={13} /> {c.adAccounts} ad account{c.adAccounts === 1 ? '' : 's'}
                </li>
                {c.newTips > 0 && (
                  <li>
                    <Icon name="sparkles" size={13} /> {c.newTips} new AI tip{c.newTips === 1 ? '' : 's'}
                  </li>
                )}
              </ul>
              {c.attentionReasons.length > 0 && (
                <ul className="adst-attention" aria-label="Needs you">
                  {c.attentionReasons.map((r) => (
                    <li key={r}>
                      <Icon name="alert" size={13} /> {r}
                    </li>
                  ))}
                </ul>
              )}
              <a className={`button adst-next${c.nextStep ? '' : ' secondary'}`} href={studioHref(c.brandId, c.nextStep)}>
                {nextLabel(c.nextStep)} <Icon name="arrow" size={14} />
              </a>
            </article>
          ))}
        </div>
      )}
    </>
  );
}

// ── One brand's Ad Studio ────────────────────────────────────────────────
const CAMPAIGN_WORDS: Record<string, string> = {
  DRAFT: 'Saved, not sent yet',
  VALIDATION_REQUIRED: 'Needs fixing before it can be sent',
  PENDING_APPROVAL: 'Waiting for someone else to approve',
  APPROVED: 'Approved',
  SCHEDULED: 'Scheduled',
  ACTIVE: 'Running',
  PAUSED: 'Made on Meta, paused',
  REJECTED: 'Not approved',
  FAILED: 'Failed',
};

const COUNTRIES: { code: string; name: string }[] = [
  { code: 'LK', name: 'Sri Lanka' },
  { code: 'IN', name: 'India' },
  { code: 'AE', name: 'UAE' },
  { code: 'GB', name: 'United Kingdom' },
  { code: 'US', name: 'United States' },
  { code: 'AU', name: 'Australia' },
  { code: 'CA', name: 'Canada' },
  { code: 'SG', name: 'Singapore' },
];

type StudioData = Awaited<ReturnType<typeof adStudioBrand>>;
type Asset = StudioData['assets'][number];

function assetPreview(brandId: string, a: Asset): { kind: 'image' | 'video' | 'none'; src: string | null } {
  const meta = (a.metadata ?? {}) as { thumbnailUrl?: string | null };
  if (a.sourceType === 'DRIVE') return { kind: 'image', src: `/api/advertisements/drive-thumb?brand=${encodeURIComponent(brandId)}&file=${encodeURIComponent(a.sourceRef)}` };
  if (a.sourceType === 'SOCIAL_POST' && meta.thumbnailUrl) return { kind: 'image', src: meta.thumbnailUrl };
  if (a.sourceType === 'MEDIA_LIBRARY' && a.sourceUrl) return { kind: 'video', src: a.sourceUrl };
  return { kind: 'none', src: null };
}

function AssetThumb({ brandId, asset }: { brandId: string; asset: Asset }) {
  const p = assetPreview(brandId, asset);
  if (p.kind === 'video' && p.src) return <video src={p.src} muted playsInline preload="metadata" />;
  // eslint-disable-next-line @next/next/no-img-element
  if (p.kind === 'image' && p.src) return <img src={p.src} alt="" loading="lazy" referrerPolicy="no-referrer" />;
  return <div className="ads-tile-blank">{asset.mediaType.toLowerCase()}</div>;
}

function Step({ step, n, done, next, title, children }: { step: StudioStep; n: number; done: boolean; next: boolean; title?: string; children: React.ReactNode }) {
  return (
    <section className={`card adst-step${done ? ' is-done' : ''}${next ? ' is-next' : ''}`} id={STEP_ANCHOR[step]}>
      <div className="adst-step-head">
        <span className="adst-num" aria-hidden="true">
          {done ? <Icon name="check" size={14} /> : n}
        </span>
        <h2>{title ?? STUDIO_STEP_INFO[step].label}</h2>
        {done && <span className="tag ads-status ads-good">done</span>}
        {next && !done && <span className="tag ads-status ads-warn">next</span>}
      </div>
      {children}
    </section>
  );
}

async function facebookView(brandId: string, actor: SectionProps['actor']): Promise<BrandMetaLoginView | null> {
  // A sign-in finished on another device is only noticed when someone looks.
  await Promise.race([socialConnectionService.refreshPending(brandId).catch(() => undefined), new Promise((r) => setTimeout(r, 4000))]);
  try {
    return await brandMetaLogin(actor, brandId);
  } catch {
    return null;
  }
}

export async function StudioBrand({ actor, brandId, sp }: SectionProps & { brandId: string }) {
  const [data, fb] = await Promise.all([adStudioBrand(actor, brandId), facebookView(brandId, actor)]);
  const launches = await launchesFor(data.campaigns);
  const canLaunch = can(actor, 'campaigns.launch') && actor.kind === 'USER';
  const { card, brand } = data;
  const base = adHref('studio', { brand: brand.id });
  const backTo = (step: StudioStep, extra: Record<string, string | undefined> = {}) => `${adHref('studio', { brand: brand.id, ...extra })}#${STEP_ANCHOR[step]}`;
  const next = card.nextStep;
  const metaAccounts = data.accounts.filter((a) => a.platform === 'META' && a.status !== 'DISABLED');
  const primary = metaAccounts.find((a) => a.isPrimary) ?? metaAccounts[0] ?? null;
  const asset = data.assets.find((a) => a.id === sp.asset) ?? null;
  const metaCreatives = data.creatives.filter((c) => c.platform === 'META');
  const chosenAd = metaCreatives.find((c) => c.id === sp.ad) ?? metaCreatives[0] ?? null;
  const fbStatus = fb?.status ?? card.facebook;
  const roomFor = (currency: string) => data.room.find((r) => r.currency === currency);
  const meta = AD_PLATFORMS.META;

  return (
    <>
      <section className="card studio-card adst-hero">
        <h2>
          <Icon name="sparkles" size={18} /> Ad Studio
        </h2>
        <p className="section-hint">
          Make a Facebook and Instagram ad for {brand.name} in seven short steps. Nothing is spent and nothing goes live from here: every ad and every
          budget is approved by a second person first.
        </p>
        <div className="studio-pipeline adst-pipeline" aria-label="Ad Studio steps">
          {STUDIO_STEPS.map((s, i) => (
            <span key={s} className="studio-stage-wrap">
              <a href={`#${STEP_ANCHOR[s]}`} className={`studio-stage${card.done[s] ? ' is-done' : ''}${s === next ? ' is-next' : ''}`}>
                <Icon name={card.done[s] ? 'check' : STEP_ICON[s]} size={14} /> {STUDIO_STEP_INFO[s].short}
              </a>
              {i < STUDIO_STEPS.length - 1 && (
                <span className="studio-stage-arrow" aria-hidden="true">
                  <Icon name="arrow" size={13} />
                </span>
              )}
            </span>
          ))}
        </div>
        <div className="studio-stats">
          <div className="stat-tile">
            <div className="stat-num">{card.runningOnMeta}</div>
            <div className="stat-label">Running on Meta</div>
          </div>
          <div className="stat-tile">
            <div className="stat-num">{card.waitingApproval}</div>
            <div className="stat-label">Waiting for approval</div>
          </div>
          <div className="stat-tile">
            <div className="stat-num">{card.savedAds}</div>
            <div className="stat-label">Saved ads</div>
          </div>
          <div className="stat-tile">
            <div className="stat-num">{card.newTips}</div>
            <div className="stat-label">New AI tips</div>
          </div>
        </div>
        {card.attentionReasons.length > 0 && (
          <div className="info-banner" role="status">
            {card.attentionReasons.map((r) => (
              <div key={r}>
                <Icon name="alert" size={14} /> {r}
              </div>
            ))}
          </div>
        )}
        {next && (
          <a className="button adst-next" href={`#${STEP_ANCHOR[next]}`}>
            Next: {STUDIO_STEP_INFO[next].label} <Icon name="arrow" size={14} />
          </a>
        )}
      </section>

      {/* 1. Facebook */}
      <Step step="FACEBOOK" n={1} done={card.done.FACEBOOK} next={next === 'FACEBOOK'}>
        {fb && !fb.configured ? (
          <p className="section-hint">Connections are not set up on this server yet, so Facebook cannot be connected here.</p>
        ) : fbStatus === 'CONNECTED' ? (
          <p className="section-hint">
            Signed in{fb?.label ? <> as <strong>{fb.label}</strong></> : null}. This sign-in can only list ad accounts: it cannot change, launch or pay for
            anything on Facebook.
          </p>
        ) : (
          <p className="section-hint">
            Press the button and sign in on Facebook&apos;s own page with the Facebook account that runs {brand.name}&apos;s ads. This site never sees the
            password. If someone else looks after the ads, send them a sign-in link instead.
            {fbStatus === 'PENDING' && ' A sign-in was started but not finished.'}
            {fbStatus === 'FAILED' && ' The last sign-in did not work; try again.'}
          </p>
        )}
        {data.canManageAccounts && fb?.configured !== false && (
          <div className="ads-actions">
            <form action="/api/connections/start" method="GET">
              <input type="hidden" name="brandSlug" value={brand.slug} />
              <input type="hidden" name="platform" value="META_ADS" />
              <input type="hidden" name="return" value="ads" />
              <button type="submit" className={fbStatus === 'CONNECTED' ? 'secondary' : 'adst-fb'}>
                {fbStatus === 'CONNECTED' ? 'Use a different Facebook login' : 'Sign in with Facebook'}
              </button>
            </form>
            {fbStatus !== 'CONNECTED' && (
              <form action="/api/connections/start" method="GET">
                <input type="hidden" name="brandSlug" value={brand.slug} />
                <input type="hidden" name="platform" value="META_ADS" />
                <input type="hidden" name="mode" value="link" />
                <button type="submit" className="secondary">
                  Get a sign-in link to send
                </button>
              </form>
            )}
          </div>
        )}
        {sp.connectLink && /^https:\/\//.test(sp.connectLink) && (
          <div className="info-banner">
            Send this link to the person who owns the ad account. It opens Facebook&apos;s sign-in on their own phone or computer:
            <CopyLink url={sp.connectLink} />
          </div>
        )}
        {!data.canManageAccounts && fbStatus !== 'CONNECTED' && <p className="ads-muted">Ask an owner to sign in with Facebook for this brand.</p>}
      </Step>

      {/* 2. Ad account */}
      <Step step="ACCOUNT" n={2} done={card.done.ACCOUNT} next={next === 'ACCOUNT'}>
        {metaAccounts.length > 0 && (
          <ul className="adst-accounts">
            {metaAccounts.map((a) => (
              <li key={a.id}>
                <strong>{a.name}</strong> <span className="ads-mono ads-muted">act_{a.externalAccountId}</span> <span className="tag">{a.currency}</span>
                {a.isPrimary && <span className="tag ads-status ads-good">main</span>}
                <StatusTag status={a.status} />
              </li>
            ))}
          </ul>
        )}
        {fbStatus !== 'CONNECTED' ? (
          metaAccounts.length === 0 && <p className="section-hint">Sign in with Facebook first. Its ad accounts then show here to choose from.</p>
        ) : fb && fb.accounts.length > 0 ? (
          <>
            <p className="section-hint">These are the ad accounts this Facebook login can use. Press “Use this” on the ones that belong to {brand.name}.</p>
            <ul className="adst-pick-accounts">
              {fb.accounts.map((a) => (
                <li key={a.externalAccountId}>
                  <span className="adst-acc-name">
                    <strong>{a.name}</strong>
                    <span className="ads-muted">
                      {a.businessName ?? 'No business name'} · {a.currency ?? 'N/A'} · act_{a.externalAccountId}
                    </span>
                  </span>
                  {a.linked === 'THIS_BRAND' ? (
                    <span className="tag ads-status ads-good">in use</span>
                  ) : a.linked === 'OTHER_BRAND' ? (
                    <span className="tag">another brand&apos;s</span>
                  ) : data.canManageAccounts ? (
                    <form action={linkMetaAdAccountAction}>
                      <Back value={backTo('ACCOUNT')} />
                      <input type="hidden" name="brandId" value={brand.id} />
                      <input type="hidden" name="externalAccountId" value={a.externalAccountId} />
                      <SubmitButton className="secondary" pendingLabel="Adding…">
                        Use this
                      </SubmitButton>
                    </form>
                  ) : null}
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="section-hint">
            {fb?.note ?? 'This Facebook login has no ad accounts.'} In Meta Business Settings, give this Facebook account access to the ad account, then come
            back here.
          </p>
        )}
        <p className="ads-muted">
          <a href={adHref('accounts', { brand: brand.id })}>All ad account settings →</a>
        </p>
      </Step>

      {/* 3. Content */}
      <Step step="CONTENT" n={3} done={card.done.CONTENT} next={next === 'CONTENT'}>
        <p className="section-hint">
          Pick a photo or video from {brand.name}&apos;s Google Drive folders, its Instagram or Facebook posts, or the Content Engine. Videos are used as they
          are; trim them in the Human Studio first if needed. Nothing in Drive is moved or changed.
        </p>
        {data.assets.length > 0 && (
          <>
            <h3 className="adst-sub">Already picked</h3>
            <div className="ads-grid adst-picked">
              {data.assets.slice(0, 12).map((a) => (
                <a key={a.id} className={`ads-tile${asset?.id === a.id ? ' is-current' : ''}`} href={backTo('WORDS', { asset: a.id })}>
                  <AssetThumb brandId={brand.id} asset={a} />
                  <span className="ads-ellipsis">{a.name}</span>
                  <span className="ads-muted">Write words →</span>
                </a>
              ))}
            </div>
          </>
        )}
        <details className="ads-more adst-pick-more" open={data.assets.length === 0 || !!sp.tab || !!sp.folder}>
          <summary>{data.assets.length ? 'Pick something new' : 'Choose a photo or video'}</summary>
          <ContentPicker
            actor={actor}
            brandId={brand.id}
            back={backTo('CONTENT', { tab: sp.tab, folder: sp.folder })}
            sp={sp}
            then="words"
            tabs={['drive', 'instagram', 'facebook', 'library']}
            linkTo={(p) => `${adHref('studio', { brand: brand.id, ...p })}#step-content`}
          />
        </details>
      </Step>

      {/* 4. Words */}
      <Step step="WORDS" n={4} done={card.done.WORDS} next={next === 'WORDS'}>
        {!data.canEdit ? (
          <p className="section-hint">Your sign-in can look but not make ads.</p>
        ) : asset ? (
          <>
            <p className="section-hint">
              Writing the ad for <strong>{asset.name}</strong>. Ask the AI for ideas, pick one, change anything you like, and check the preview.
            </p>
            <StudioWords
              brandId={brand.id}
              brandName={brand.name}
              asset={{ id: asset.id, name: asset.name, mediaType: asset.mediaType }}
              preview={assetPreview(brand.id, asset)}
              back={backTo('WORDS', { asset: asset.id })}
              callToActions={meta.callToActions.filter((c) => c !== 'SEND_MESSAGE' && c !== 'WHATSAPP_MESSAGE')}
              canSuggest
            />
          </>
        ) : data.assets.length > 0 ? (
          <p className="section-hint">Press a photo or video under step 3 to write its ad.</p>
        ) : (
          <p className="section-hint">Pick a photo or video in step 3 first.</p>
        )}
        {metaCreatives.length > 0 && (
          <p className="ads-muted">
            {metaCreatives.length} saved ad{metaCreatives.length === 1 ? '' : 's'}. <a href={adHref('creatives', { brand: brand.id })}>See or edit saved ads →</a>
          </p>
        )}
      </Step>

      {/* 5. Budget and dates */}
      <Step step="CAMPAIGN" n={5} done={card.done.CAMPAIGN} next={next === 'CAMPAIGN'}>
        {!data.canStart ? (
          <p className="section-hint">Your sign-in cannot start campaigns or ask for budgets.</p>
        ) : metaAccounts.length === 0 ? (
          <p className="section-hint">Choose the ad account in step 2 first.</p>
        ) : !chosenAd ? (
          <p className="section-hint">Save an ad in step 4 first.</p>
        ) : (
          <form action={startAdAction} className="form-grid adst-budget">
            <Back value={backTo('CAMPAIGN', { ad: chosenAd.id })} />
            <input type="hidden" name="brandId" value={brand.id} />
            <label>
              Which ad
              <select name="creativeId" defaultValue={chosenAd.id}>
                {metaCreatives.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Ad account
              <select name="adAccountId" defaultValue={primary?.id}>
                {metaAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} ({a.currency})
                  </option>
                ))}
              </select>
            </label>
            <fieldset className="ads-wide adst-goals">
              <legend>What do you want most?</legend>
              {STUDIO_GOALS.map((g, i) => (
                <label key={g.objective} className="adst-goal">
                  <input type="radio" name="objective" value={g.objective} defaultChecked={i === 0} required /> {g.label}
                  {(g.objective === 'SALES' || g.objective === 'LEADS') && <span className="ads-muted"> (needs a Meta pixel or lead form; not made on Meta from here yet)</span>}
                </label>
              ))}
            </fieldset>
            <label>
              Spend per day ({primary?.currency ?? 'USD'})
              <input type="text" name="daily" inputMode="decimal" required placeholder={`at least ${money(data.minDailyCents, primary?.currency ?? 'USD')}`} />
            </label>
            <label>
              For how many days
              <input type="number" name="days" min={1} max={90} defaultValue={7} required />
            </label>
            <label>
              Start day (empty = tomorrow)
              <input type="date" name="startDay" />
            </label>
            <fieldset className="ads-wide ads-checks">
              <legend>Show it to people in</legend>
              {COUNTRIES.map((c) => (
                <label key={c.code} className="ads-check">
                  <input type="checkbox" name="country" value={c.code} defaultChecked={c.code === 'LK'} /> {c.name}
                </label>
              ))}
              <label className="adst-other">
                Other countries (two-letter codes)
                <input type="text" name="otherCountries" placeholder="e.g. QA, DE" maxLength={80} />
              </label>
            </fieldset>
            <label>
              Age from (optional)
              <input type="number" name="ageMin" min={18} max={65} placeholder="18" />
            </label>
            <label>
              Age to (optional)
              <input type="number" name="ageMax" min={18} max={65} placeholder="65" />
            </label>
            <div className="ads-wide section-hint">
              {(() => {
                const room = primary ? roomFor(primary.currency) : undefined;
                if (room?.ok) return <>This month {brand.name} has {money(room.remaining, room.currency)} of approved budget left.</>;
                return (
                  <>
                    There is no approved budget for {data.period} yet. Saving asks for it at the same time; someone other than you approves the budget, then
                    the ad.
                  </>
                );
              })()}{' '}
              The total is the daily amount times the days. Nothing is spent until the ad is approved and created on Meta.
            </div>
            <SubmitButton pendingLabel="Saving…">Save and send for approval</SubmitButton>
          </form>
        )}
      </Step>

      {/* 6. Approval */}
      <Step step="APPROVAL" n={6} done={card.done.APPROVAL} next={next === 'APPROVAL'}>
        {data.campaigns.length === 0 ? (
          <p className="section-hint">Nothing sent yet. Campaigns you save in step 5 show here.</p>
        ) : (
          <ul className="adst-campaigns">
            {data.campaigns.map((c) => {
              const issues = Array.isArray(c.validationIssues) ? (c.validationIssues as Array<string | { message?: string }>) : [];
              return (
                <li key={c.id} className="adst-campaign">
                  <div className="adst-campaign-head">
                    <strong>{c.name}</strong>
                    <StatusTag status={c.status} label={c.status === 'APPROVED' && launches.has(c.id) ? 'Approved · being made on Meta' : CAMPAIGN_WORDS[c.status] ?? c.status.toLowerCase()} />
                  </div>
                  <span className="ads-muted">
                    {money(c.dailyBudgetCents, c.currency)} a day · {money(c.totalBudgetCents, c.currency)} in total · {day(c.startAt)} to {day(c.endAt)} ·{' '}
                    {c.adAccount.name}
                  </span>
                  {issues.length > 0 && (
                    <ul className="adst-issues">
                      {issues.map((i, k) => (
                        <li key={k}>{typeof i === 'string' ? i : i.message ?? ''}</li>
                      ))}
                    </ul>
                  )}
                  {c.status === 'PENDING_APPROVAL' && <span className="ads-muted">Someone other than the person who made it approves it on the Approvals page.</span>}
                  <LaunchPanel campaign={c} launch={launches.get(c.id) ?? null} canLaunch={canLaunch} back={backTo('APPROVAL')} />
                  {data.canStart && ['DRAFT', 'VALIDATION_REQUIRED', 'REJECTED'].includes(c.status) && (
                    <form action={submitCampaignAction}>
                      <Back value={backTo('APPROVAL')} />
                      <input type="hidden" name="id" value={c.id} />
                      <SubmitButton className="secondary" pendingLabel="Sending…">
                        Send for approval
                      </SubmitButton>
                    </form>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {data.budgetsWaiting > 0 && (
          <p className="section-hint">
            {data.budgetsWaiting} budget request{data.budgetsWaiting === 1 ? ' is' : 's are'} waiting for approval too.
          </p>
        )}
        <p className="ads-muted">
          <a href={adHref('approvals', { brand: brand.id })}>Open Approvals →</a> · <a href={adHref('campaigns', { brand: brand.id })}>All campaigns →</a>
        </p>
      </Step>

      {/* 7. Live */}
      <Step step="LIVE" n={7} done={card.done.LIVE} next={next === 'LIVE'}>
        <p className="section-hint">
          {card.runningOnMeta > 0
            ? `${card.runningOnMeta} campaign${card.runningOnMeta === 1 ? ' is' : 's are'} running on Meta for ${brand.name}.`
            : `Nothing is running on Meta for ${brand.name} right now.`}{' '}
          {card.adsWithIssues > 0 && `${card.adsWithIssues} ad${card.adsWithIssues === 1 ? ' was' : 's were'} rejected or ha${card.adsWithIssues === 1 ? 's' : 've'} issues on Meta. `}
          This is read from Meta every hour; nothing here changes the ads on Meta.
        </p>
        <div className="ads-actions">
          {fbStatus === 'CONNECTED' && metaAccounts.length > 0 && actor.kind === 'USER' && (
            <form action={syncBrandAdsAction}>
              <Back value={`${base}#step-live`} />
              <input type="hidden" name="brandId" value={brand.id} />
              <SubmitButton className="secondary" pendingLabel="Reading from Meta…">
                Sync now
              </SubmitButton>
            </form>
          )}
          <a className="button secondary" href={adHref('running', { brand: brand.id })}>
            See running ads
          </a>
          <a className="button secondary" href={adHref('agents', { brand: brand.id })}>
            AI tips{card.newTips ? ` (${card.newTips})` : ''}
          </a>
        </div>
      </Step>
    </>
  );
}
