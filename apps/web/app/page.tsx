import type { Brand } from '@prisma/client';
import { prisma, socialConnectionService } from '@baza/api';
import { PLATFORMS } from '@baza/shared';
import { createBrand } from './actions';

export const dynamic = 'force-dynamic';

type BrandWithCounts = Brand & { contentItems: { status: string }[] };

export default async function BrandListPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;
  const brands = await prisma.brand.findMany({
    orderBy: { createdAt: 'asc' },
    include: { contentItems: { select: { status: true } } },
  });
  // The two content modes (schema.prisma's Brand.contentMode) work
  // completely differently day to day — one is AI end to end, the other
  // is "your own footage, AI just captions it" — so they get kept visibly
  // apart here instead of mixed into one list, matching how the operator
  // actually thinks about them.
  const aiBrands = brands.filter((b) => b.contentMode !== 'DRIVE_LIBRARY');
  const driveBrands = brands.filter((b) => b.contentMode === 'DRIVE_LIBRARY');

  return (
    <div className="wrap">
      <header>
        <div className="eyebrow">Baza Content Engine</div>
        <h1>Brands</h1>
        <p>Each brand runs its own engine — open one to see its moodboard, connections, pending approvals, and schedule.</p>
      </header>

      {error && <div className="error-banner">{error}</div>}
      {!socialConnectionService.isConfigured && (
        <div className="info-banner">
          Social connections aren&apos;t live yet — set <code>COMPOSIO_API_KEY</code> on this deployment.
        </div>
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
                <input type="radio" name="contentMode" value="AUTOMATED" defaultChecked />
                <span>
                  <strong>Automated</strong> — AI brainstorms ideas, writes the script, and renders the video from scratch.
                </span>
              </label>
              <label style={{ display: 'flex', gap: '0.4rem', alignItems: 'flex-start', textTransform: 'none', fontWeight: 400 }}>
                <input type="radio" name="contentMode" value="DRIVE_LIBRARY" />
                <span>
                  <strong>Drive library</strong> — your own real footage from Google Drive is the content; AI just writes a
                  title and caption for each clip. No brainstorming, no AI-generated video.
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
        <ChannelColumn
          icon="🤖"
          title="AI Channels"
          hint="Fully automated — AI brainstorms, writes, and renders the video from scratch. You only approve."
          brands={aiBrands}
          emptyHint='Add a brand above and pick "Automated" to start one.'
        />
        <ChannelColumn
          icon="📁"
          title="Drive Channels"
          hint="Your own real footage is the content — AI just captions, polishes, and schedules it."
          brands={driveBrands}
          emptyHint='Add a brand above and pick "Drive library" to start one.'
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
    <a className="brand-card" href={`/brands/${brand.slug}`}>
      <div className="brand-card-top">
        <h2>{brand.name}</h2>
        {pendingCount > 0 && <span className="pill status-PENDING_APPROVAL">{pendingCount} pending</span>}
      </div>
      <div className="brand-meta">
        {brand.niche} · {enabledPlatforms.join(', ')}
        {brand.audience === 'MADE_FOR_KIDS' ? ' · made for kids' : ''}
      </div>
      <div className="brand-card-open">Open brand engine →</div>
    </a>
  );
}
