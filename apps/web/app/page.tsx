import type { Brand } from '@prisma/client';
import { prisma, socialConnectionService, DRIVE_PULL_LIMIT, BRAND_LIST_ORDER, latestBrief, watchdogView } from '@baza/api';
import { ManagerBriefCard } from './manager-brief-card';
import { WatchdogCard } from './watchdog-card';
import { PLATFORMS } from '@baza/shared';
import { createBrand, renameBrand, deleteBrand } from './actions';
import { Dashboard, bucketCounts } from './dashboard';
import { SiteNav } from './site-nav';
import { adsEnabled } from '../lib/ad-flag';
import { Icon, PlatformMarks, BrandAvatar, type IconName } from './icons';
import { SubmitButton } from './ui';
import { SortableBrandGrid } from './brand-sort';
import { tenantLogout } from './login/actions';
import { ownerLogout } from './admin/login/actions';
import { resolveRequestAccountId, resolveTenantAccountId } from '../lib/account-context';

export const dynamic = 'force-dynamic';

type BrandWithCounts = Brand & { contentItems: { status: string; createdAt: Date; scheduledFor: Date | null }[] };

export default async function BrandListPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;
  const tenantAccountId = await resolveTenantAccountId();
  const accountId = await resolveRequestAccountId();
  const [brands, account, publishLogs, brief, watchdog] = await Promise.all([
    prisma.brand.findMany({
      where: { accountId },
      // The owner's own order from dragging the cards; brands not yet placed follow, oldest first.
      orderBy: [...BRAND_LIST_ORDER],
      include: { contentItems: { select: { status: true, createdAt: true, scheduledFor: true } } },
    }),
    tenantAccountId ? prisma.account.findUnique({ where: { id: tenantAccountId } }) : null,
    // Scoped through the brand to this account, like everything else on this
    // page — the dashboard only ever counts the requesting business's posts.
    prisma.publishLog.findMany({
      where: { contentItem: { brand: { accountId } } },
      select: { publishedAt: true },
    }),
    // The manager agent's latest morning brief for this business only.
    accountId ? latestBrief(accountId).catch(() => null) : null,
    // What the watchdog agent found on this business's brands only.
    accountId ? watchdogView(accountId).catch(() => null) : null,
  ]);
  // The three content modes (schema.prisma's Brand.contentMode) work
  // completely differently day to day — so they get kept visibly apart
  // here instead of mixed into one list, matching how the operator
  // actually thinks about them: Ai Studio (AI does everything), Human
  // Studio (your own raw footage, AI drafts + you finish + approve), and
  // Auto Post (your own ready-made footage, AI just captions it and it
  // posts immediately — no approval step).
  const aiStudioBrands = brands.filter((b) => b.contentMode === 'AUTOMATED');
  const humanStudioBrands = brands.filter((b) => b.contentMode === 'DRIVE_LIBRARY');
  const autoPostBrands = brands.filter((b) => b.contentMode === 'DRIVE_AUTO_POST');

  const waitingOf = (brand: BrandWithCounts) => brand.contentItems.filter((item) => item.status === 'PENDING_APPROVAL').length;
  const totalWaiting = brands.reduce((sum, brand) => sum + waitingOf(brand), 0);
  const totalVideos = brands.reduce((sum, brand) => sum + brand.contentItems.length, 0);
  // The one thing to do next: the brand with the most waiting on the owner.
  const busiest = [...brands].sort((x, y) => waitingOf(y) - waitingOf(x))[0];
  const review =
    busiest && waitingOf(busiest) > 0
      ? { href: `/brands/${busiest.slug}#review`, brandName: busiest.name, count: waitingOf(busiest) }
      : undefined;

  return (
    <div className="wrap">
      <SiteNav
        links={[
          { label: 'Dashboard', href: '#dashboard' },
          { label: 'Brands', href: '#brands', count: brands.length },
          { label: 'Photo editor', href: '/photo-editor' },
          ...(adsEnabled() ? [{ label: 'Advertisements', href: '/advertisements' }] : []),
          ...(account
            ? [
                { label: 'Billing', href: '/billing' },
                { label: 'Account', href: '/account' },
              ]
            : []),
          // No business account signed in means the owner is (everyone else
          // was sent to /login by resolveRequestAccountId): their admin panel.
          ...(!account ? [{ label: 'Admin', href: '/admin' }] : []),
        ]}
        right={
          account ? (
            <form action={tenantLogout} className="site-account">
              <span className="site-account-name">{account.name}</span>
              <button type="submit" className="secondary">
                Log out
              </button>
            </form>
          ) : (
            <form action={ownerLogout} className="site-account">
              <span className="site-account-name">Owner</span>
              <button type="submit" className="secondary">
                Log out
              </button>
            </form>
          )
        }
      />

      <header className="hero">
        <div className="hero-copy">
          <div className="eyebrow">Baza Content Engine</div>
          <h1>
            Your content studio<span className="hero-dot">.</span>
          </h1>
          <p>
            {brands.length === 0 ? (
              'Add your first brand below and its videos start to flow.'
            ) : (
              <>
                <strong>{brands.length}</strong> {brands.length === 1 ? 'brand' : 'brands'}, <strong>{totalVideos}</strong>{' '}
                {totalVideos === 1 ? 'video' : 'videos'} in the works
                {totalWaiting > 0 ? (
                  <>
                    , <strong>{totalWaiting}</strong> waiting for your yes or no.
                  </>
                ) : (
                  '. Nothing is waiting on you.'
                )}
              </>
            )}
          </p>
        </div>
        {review && (
          <a className="hero-next" href={review.href}>
            <span className="hero-next-label">Next up</span>
            <span className="hero-next-title">Review {review.brandName}</span>
            <span className="hero-next-sub">
              {review.count} {review.count === 1 ? 'video' : 'videos'} waiting
            </span>
            <span className="hero-next-go">
              <Icon name="arrow" size={18} />
            </span>
          </a>
        )}
      </header>

      {error && <div className="error-banner">{error}</div>}
      {!socialConnectionService.isConfigured && (
        <div className="info-banner">
          Social connections aren&apos;t live yet — set <code>COMPOSIO_API_KEY</code> on this deployment.
        </div>
      )}

      {brands.length > 0 && <ManagerBriefCard brief={brief} />}
      {brands.length > 0 && watchdog && <WatchdogCard view={watchdog} />}

      {brands.length > 0 && (
        <Dashboard
          brands={brands.map((brand) => ({ slug: brand.slug, name: brand.name, items: brand.contentItems }))}
          publishedAt={publishLogs.map((log) => log.publishedAt)}
          now={new Date()}
          review={review}
        />
      )}

      <details className="card add-brand">
        <summary>
          <span className="add-brand-plus">
            <Icon name="plus" size={16} />
          </span>
          Add a brand
        </summary>
        <form action={createBrand} className="form-row" style={{ marginTop: '0.9rem' }}>
          <div style={{ flex: 1, minWidth: 180 }}>
            <label htmlFor="brand-name">Name</label>
            <input type="text" name="name" id="brand-name" placeholder="e.g. Cosmic Crafts Co" required />
          </div>
          <div style={{ flex: 1, minWidth: 180 }}>
            <label htmlFor="brand-niche">Niche</label>
            <input type="text" name="niche" id="brand-niche" placeholder="e.g. DIY home decor" required />
          </div>
          <div>
            <label htmlFor="brand-audience">Audience</label>
            <select name="audience" id="brand-audience" defaultValue="GENERAL">
              <option value="GENERAL">General audience</option>
              <option value="MADE_FOR_KIDS">Made for kids</option>
            </select>
          </div>
          <div style={{ flex: '1 1 100%' }}>
            <label>How does this brand make content?</label>
            <div className="mode-options">
              <label className="mode-option">
                <input type="radio" name="contentMode" value="DRIVE_LIBRARY" />
                <span>
                  <strong>Human Studio</strong> — your own raw footage from Google Drive. AI drafts a title, caption and
                  on-screen hook; you open the finishing panel (music mood, trim, wording), regenerate, then one-click
                  approve before it posts.
                </span>
              </label>
              <label className="mode-option">
                <input type="radio" name="contentMode" value="AUTOMATED" defaultChecked />
                <span>
                  <strong>Ai Studio</strong> — AI brainstorms ideas, writes the script, and renders the video from scratch.
                  You only approve.
                </span>
              </label>
              <label className="mode-option">
                <input type="radio" name="contentMode" value="DRIVE_AUTO_POST" />
                <span>
                  <strong>Auto Post</strong> — your own footage is already fully edited and ready to post as-is. AI only
                  writes the caption, then it posts immediately to every platform below you&apos;ve connected —
                  <strong> no approval step at all.</strong> Only pick this for footage you trust completely; you can
                  pause it anytime from the brand page. Posts for real to YouTube, Instagram and Facebook once
                  connected; TikTok can connect but can&apos;t post publicly yet — their own API only allows private
                  posts until an app gets audited by TikTok.
                </span>
              </label>
            </div>
          </div>
          <div>
            <label>Platforms</label>
            <div style={{ display: 'flex', gap: '0.6rem', alignItems: 'center', paddingBlock: '0.3rem' }}>
              {PLATFORMS.map((platform) => (
                <label key={platform} style={{ display: 'flex', gap: '0.3rem', alignItems: 'center', textTransform: 'none', fontWeight: 400 }}>
                  <input type="checkbox" name={`platform-${platform}`} defaultChecked={platform === 'YOUTUBE'} />
                  {platform}
                </label>
              ))}
            </div>
          </div>
          <SubmitButton pendingLabel="Adding…">Add brand</SubmitButton>
        </form>
      </details>

      <div className="channel-columns" id="brands">
        {/* Human Studio first: it's the one worked in every day, so it's what a phone shows without scrolling. */}
        <ChannelColumn
          icon="film"
          title="Human Studio"
          hint="Your own raw footage — AI drafts it, you finish it in the panel (music, trim, wording), then approve."
          brands={humanStudioBrands}
          emptyHint='Add a brand above and pick "Human Studio" to start one.'
        />
        <ChannelColumn
          icon="sparkles"
          title="Ai Studio"
          hint="Fully automated — AI brainstorms, writes, and renders the video from scratch. You only approve."
          brands={aiStudioBrands}
          emptyHint='Add a brand above and pick "Ai Studio" to start one.'
        />
        <ChannelColumn
          icon="bolt"
          title="Auto Post"
          hint="Your own ready-made footage — AI just captions it and it posts immediately. No approval step."
          brands={autoPostBrands}
          emptyHint='Add a brand above and pick "Auto Post" to start one.'
        />
      </div>

      {brands.length === 0 && <div className="item-detail">No brands yet — add your first one above.</div>}
    </div>
  );
}

function ChannelColumn({
  icon,
  title,
  hint,
  brands,
  emptyHint,
}: {
  icon: IconName;
  title: string;
  hint: string;
  brands: BrandWithCounts[];
  emptyHint: string;
}) {
  return (
    <section className="channel-column">
      <div className="channel-column-header">
        <h2>
          <span className="channel-icon">
            <Icon name={icon} />
          </span>
          {title}
        </h2>
        <span className="channel-count">{brands.length}</span>
      </div>
      <p className="section-hint">{hint}</p>

      {brands.length === 0 ? (
        <div className="channel-empty">{emptyHint}</div>
      ) : (
        <SortableBrandGrid
          brands={brands.map((brand) => ({ id: brand.id, name: brand.name, card: <BrandCard brand={brand} /> }))}
        />
      )}
    </section>
  );
}

function BrandCard({ brand }: { brand: BrandWithCounts }) {
  const enabledPlatforms: string[] = JSON.parse(brand.enabledPlatforms);
  const count = (status: string) => brand.contentItems.filter((item) => item.status === status).length;
  const pendingCount = count('PENDING_APPROVAL');
  const scheduledCount = brand.contentItems.filter((item) => item.status === 'APPROVED').length;
  const publishedCount = count('PUBLISHED');
  const failedCount = count('FAILED');
  const parts = bucketCounts(brand.contentItems).filter((part) => part.value > 0);
  const isHumanStudio = brand.contentMode === 'DRIVE_LIBRARY';
  return (
    <div className="brand-card-wrap">
      <a className="brand-card" href={`/brands/${brand.slug}`}>
        <div className="brand-card-head">
          <BrandAvatar slug={brand.slug} name={brand.name} />
          <div className="brand-card-name">
            <h2>{brand.name}</h2>
            <div className="brand-card-niche">{brand.niche}</div>
          </div>
          <span className="brand-card-go">
            <Icon name="arrow" size={16} />
          </span>
        </div>

        <div className="brand-card-stats">
          <div className={pendingCount > 0 ? 'is-hot' : undefined}>
            <strong>{pendingCount}</strong>
            <span>waiting</span>
          </div>
          <div>
            <strong>{scheduledCount}</strong>
            <span>approved</span>
          </div>
          <div>
            <strong>{publishedCount}</strong>
            <span>published</span>
          </div>
        </div>

        {parts.length > 0 ? (
          <div className="dash-thin" role="img" aria-label={parts.map((part) => `${part.label}: ${part.value}`).join(', ')}>
            {parts.map((part) => (
              <i key={part.key} style={{ flex: `${part.value} 1 0`, background: part.color }} />
            ))}
          </div>
        ) : (
          <div className="dash-thin-empty" />
        )}

        <div className="brand-card-foot">
          <PlatformMarks platforms={enabledPlatforms} />
          <span className="brand-card-tags">
            {isHumanStudio && (
              <span className="tag">
                <Icon name="folder" size={13} /> {Math.min(pendingCount, DRIVE_PULL_LIMIT)}/{DRIVE_PULL_LIMIT} loaded
              </span>
            )}
            {failedCount > 0 && (
              <span className="tag is-crit">
                <Icon name="alert" size={13} /> {failedCount} failed
              </span>
            )}
            {brand.audience === 'MADE_FOR_KIDS' && <span className="tag">Made for kids</span>}
            {brand.contentMode === 'DRIVE_AUTO_POST' && brand.autoPostPaused && (
              <span className="tag">
                <Icon name="pause" size={13} /> Paused
              </span>
            )}
          </span>
        </div>
      </a>

      {/* Rename / edit / delete right on the card, so managing a brand doesn't mean opening it and hunting for the form. */}
      <details className="brand-card-manage">
        <summary>
          <Icon name="sliders" size={14} /> Rename, edit or delete
        </summary>

        <form action={renameBrand} className="brand-card-manage-row">
          <input type="hidden" name="brandId" value={brand.id} />
          <div style={{ flex: 1, minWidth: 140 }}>
            <label htmlFor={`rename-${brand.id}`}>Name</label>
            <input type="text" name="name" id={`rename-${brand.id}`} defaultValue={brand.name} required maxLength={80} />
          </div>
          <SubmitButton pendingLabel="Saving…">Rename</SubmitButton>
        </form>

        <a className="brand-card-manage-link" href={`/brands/${brand.slug}?manage=1#manage`}>
          Edit everything else — niche, audience, platforms, Drive folder <Icon name="arrow" size={14} />
        </a>

        <form action={deleteBrand} className="brand-card-manage-row">
          <input type="hidden" name="brandId" value={brand.id} />
          <div style={{ flex: 1, minWidth: 140 }}>
            <label htmlFor={`delete-${brand.id}`}>
              Type &quot;{brand.slug}&quot; to delete this brand and all its content for good
            </label>
            <input
              type="text"
              name="confirmSlug"
              id={`delete-${brand.id}`}
              placeholder={brand.slug}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
            />
          </div>
          <SubmitButton className="danger" pendingLabel="Deleting…">
            Delete
          </SubmitButton>
        </form>
      </details>
    </div>
  );
}
