import type { Brand } from '@prisma/client';
import { prisma, socialConnectionService } from '@baza/api';
import { PLATFORMS } from '@baza/shared';
import { createBrand, renameBrand, deleteBrand } from './actions';
import { Dashboard } from './dashboard';
import { tenantLogout } from './login/actions';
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
  const [brands, account, publishLogs] = await Promise.all([
    prisma.brand.findMany({
      where: { accountId },
      orderBy: { createdAt: 'asc' },
      include: { contentItems: { select: { status: true, createdAt: true, scheduledFor: true } } },
    }),
    tenantAccountId ? prisma.account.findUnique({ where: { id: tenantAccountId } }) : null,
    // Scoped through the brand to this account, like everything else on this
    // page — the dashboard only ever counts the requesting business's posts.
    prisma.publishLog.findMany({
      where: { contentItem: { brand: { accountId } } },
      select: { publishedAt: true },
    }),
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

  return (
    <div className="wrap">
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '0.8rem' }}>
        <div>
          <div className="eyebrow">Baza Content Engine</div>
          <h1>Brands</h1>
          <p>Each brand runs its own engine — open one to see its moodboard, connections, pending approvals, and schedule.</p>
        </div>
        {account && (
          <div style={{ textAlign: 'right' }}>
            <div className="section-hint">Logged in as</div>
            <div style={{ fontWeight: 600 }}>{account.name}</div>
            <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.4rem', justifyContent: 'flex-end' }}>
              <a className="pill" href="/billing">Billing</a>
              <form action={tenantLogout}>
                <button type="submit" className="secondary">Log out</button>
              </form>
            </div>
          </div>
        )}
      </header>

      {error && <div className="error-banner">{error}</div>}
      {!socialConnectionService.isConfigured && (
        <div className="info-banner">
          Social connections aren&apos;t live yet — set <code>COMPOSIO_API_KEY</code> on this deployment.
        </div>
      )}

      {brands.length > 0 && (
        <Dashboard
          brands={brands.map((brand) => ({ slug: brand.slug, name: brand.name, items: brand.contentItems }))}
          publishedAt={publishLogs.map((log) => log.publishedAt)}
          now={new Date()}
        />
      )}

      <details className="card">
        <summary>Add a brand ({brands.length} so far)</summary>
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
            <div style={{ display: 'flex', gap: '1rem', paddingBlock: '0.3rem' }}>
              <label style={{ display: 'flex', gap: '0.4rem', alignItems: 'flex-start', textTransform: 'none', fontWeight: 400 }}>
                <input type="radio" name="contentMode" value="DRIVE_LIBRARY" />
                <span>
                  <strong>Human Studio</strong> — your own raw footage from Google Drive. AI drafts a title, caption and
                  on-screen hook; you open the finishing panel (music mood, trim, wording), regenerate, then one-click
                  approve before it posts.
                </span>
              </label>
              <label style={{ display: 'flex', gap: '0.4rem', alignItems: 'flex-start', textTransform: 'none', fontWeight: 400 }}>
                <input type="radio" name="contentMode" value="AUTOMATED" defaultChecked />
                <span>
                  <strong>Ai Studio</strong> — AI brainstorms ideas, writes the script, and renders the video from scratch.
                  You only approve.
                </span>
              </label>
              <label style={{ display: 'flex', gap: '0.4rem', alignItems: 'flex-start', textTransform: 'none', fontWeight: 400 }}>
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
          <button type="submit">Add brand</button>
        </form>
      </details>

      <div className="channel-columns">
        {/* Human Studio first: it's the one worked in every day, so it's what a phone shows without scrolling. */}
        <ChannelColumn
          icon="🎬"
          title="Human Studio"
          hint="Your own raw footage — AI drafts it, you finish it in the panel (music, trim, wording), then approve."
          brands={humanStudioBrands}
          emptyHint='Add a brand above and pick "Human Studio" to start one.'
        />
        <ChannelColumn
          icon="🤖"
          title="Ai Studio"
          hint="Fully automated — AI brainstorms, writes, and renders the video from scratch. You only approve."
          brands={aiStudioBrands}
          emptyHint='Add a brand above and pick "Ai Studio" to start one.'
        />
        <ChannelColumn
          icon="⚡"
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
  icon: string;
  title: string;
  hint: string;
  brands: BrandWithCounts[];
  emptyHint: string;
}) {
  return (
    <section className="channel-column">
      <div className="channel-column-header">
        <h2>
          {icon} {title}
        </h2>
        <span className="pill" style={{ color: 'var(--muted)', background: 'var(--surface-2)' }}>
          {brands.length}
        </span>
      </div>
      <p className="section-hint">{hint}</p>

      {brands.length === 0 ? (
        <div className="channel-empty">{emptyHint}</div>
      ) : (
        <div className="brand-grid">
          {brands.map((brand) => (
            <BrandCard key={brand.id} brand={brand} />
          ))}
        </div>
      )}
    </section>
  );
}

function BrandCard({ brand }: { brand: BrandWithCounts }) {
  const enabledPlatforms: string[] = JSON.parse(brand.enabledPlatforms);
  const pendingCount = brand.contentItems.filter((item) => item.status === 'PENDING_APPROVAL').length;
  return (
    <div className="brand-card-wrap">
      <a className="brand-card" href={`/brands/${brand.slug}`}>
        <div className="brand-card-top">
          <h2>{brand.name}</h2>
          {pendingCount > 0 && <span className="pill status-PENDING_APPROVAL">{pendingCount} pending</span>}
          {brand.contentMode === 'DRIVE_AUTO_POST' && brand.autoPostPaused && <span className="pill">⏸ paused</span>}
        </div>
        <div className="brand-meta">
          {brand.niche} · {enabledPlatforms.join(', ')}
          {brand.audience === 'MADE_FOR_KIDS' ? ' · made for kids' : ''}
        </div>
        <div className="brand-card-open">Open brand engine →</div>
      </a>

      {/* Rename / edit / delete right on the card, so managing a brand doesn't mean opening it and hunting for the form. */}
      <details className="brand-card-manage">
        <summary>✏️ Rename · ⚙️ Edit · 🗑 Delete</summary>

        <form action={renameBrand} className="brand-card-manage-row">
          <input type="hidden" name="brandId" value={brand.id} />
          <div style={{ flex: 1, minWidth: 140 }}>
            <label htmlFor={`rename-${brand.id}`}>Name</label>
            <input type="text" name="name" id={`rename-${brand.id}`} defaultValue={brand.name} required maxLength={80} />
          </div>
          <button type="submit">Rename</button>
        </form>

        <a className="brand-card-manage-link" href={`/brands/${brand.slug}?manage=1#manage`}>
          ⚙️ Edit everything else — niche, audience, platforms, Drive folder →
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
          <button type="submit" className="danger">
            Delete
          </button>
        </form>
      </details>
    </div>
  );
}
