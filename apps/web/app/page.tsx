import { prisma, socialConnectionService, moodboardService } from '@baza/api';
import type { ConnectablePlatform } from '@baza/api';
import type { Platform } from '@baza/shared';
import { PLATFORMS } from '@baza/shared';
import {
  createBrand,
  updateBrand,
  deleteBrand,
  createContent,
  decideApproval,
  publishContent,
  disconnectSocialConnection,
  saveMoodboard,
  brainstormIdeas,
} from './actions';

export const dynamic = 'force-dynamic';

const CONNECTION_LABEL: Record<ConnectablePlatform, string> = {
  YOUTUBE: 'YouTube',
  INSTAGRAM: 'Instagram',
  FACEBOOK: 'Facebook',
  TIKTOK: 'TikTok',
};

const STATUS_LABEL: Record<string, string> = {
  IDEA: 'Idea',
  SCRIPT_READY: 'Script ready',
  RENDERED: 'Rendered',
  PENDING_APPROVAL: 'Pending approval',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  PUBLISHED: 'Published',
  FAILED: 'Failed',
};

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;
  const brands = await prisma.brand.findMany({
    orderBy: { createdAt: 'asc' },
    include: { contentItems: { orderBy: { createdAt: 'desc' } } },
  });
  const connectionsByBrand = new Map(
    await Promise.all(
      brands.map(async (brand) => [brand.id, await socialConnectionService.listForBrand(brand.id)] as const),
    ),
  );
  const moodboardByBrand = new Map(
    await Promise.all(brands.map(async (brand) => [brand.id, await moodboardService.get(brand.id)] as const)),
  );

  return (
    <div className="wrap">
      <header>
        <div className="eyebrow">Baza Content Engine</div>
        <h1>Content dashboard</h1>
        <p>One instruction runs intake → script → render → approval. Approving and publishing are the two steps a human runs on purpose.</p>
      </header>

      {error && <div className="error-banner">{error}</div>}
      {!socialConnectionService.isConfigured && (
        <div className="info-banner">
          Social connections aren&apos;t live yet — set <code>COMPOSIO_API_KEY</code> on this deployment. Until
          then, Connect buttons below will show an error.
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

      <section className="card">
        <h2>New content</h2>
        <form action={createContent} className="form-row">
          <div>
            <label htmlFor="brandSlug">Brand</label>
            <select name="brandSlug" id="brandSlug" required>
              {brands.map((brand) => (
                <option key={brand.id} value={brand.slug}>
                  {brand.name}
                </option>
              ))}
            </select>
          </div>
          <div style={{ flex: 1, minWidth: 220 }}>
            <label htmlFor="topic">Topic</label>
            <input type="text" name="topic" id="topic" placeholder="e.g. Five Little Ducks — counting song" required />
          </div>
          <button type="submit">Create</button>
        </form>
      </section>

      {brands.length > 3 && (
        <nav className="brand-jump" aria-label="Jump to brand">
          {brands.map((brand) => (
            <a key={brand.id} href={`#brand-${brand.slug}`}>
              {brand.name}
            </a>
          ))}
        </nav>
      )}

      {brands.map((brand) => {
        const enabledPlatforms: Platform[] = JSON.parse(brand.enabledPlatforms);
        return (
          <section className="brand-section" key={brand.id} id={`brand-${brand.slug}`}>
            <h2>
              {brand.name}
              <span className="pill" style={{ color: 'var(--muted)', background: 'var(--surface-2)' }}>
                {brand.audience === 'MADE_FOR_KIDS' ? 'Made for kids' : 'General audience'}
              </span>
            </h2>
            <div className="brand-meta">
              {brand.niche} · {enabledPlatforms.join(', ')}
              {brand.renderStyle ? ` · render style: ${brand.renderStyle}` : ''}
            </div>

            <details className="brand-manage">
              <summary>Edit / delete this brand</summary>

              <form action={updateBrand} className="form-row" style={{ marginTop: '0.8rem' }}>
                <input type="hidden" name="brandId" value={brand.id} />
                <div style={{ flex: 1, minWidth: 180 }}>
                  <label htmlFor={`edit-name-${brand.id}`}>Name</label>
                  <input type="text" name="name" id={`edit-name-${brand.id}`} defaultValue={brand.name} required />
                </div>
                <div style={{ flex: 1, minWidth: 180 }}>
                  <label htmlFor={`edit-niche-${brand.id}`}>Niche</label>
                  <input type="text" name="niche" id={`edit-niche-${brand.id}`} defaultValue={brand.niche} required />
                </div>
                <div>
                  <label htmlFor={`edit-audience-${brand.id}`}>Audience</label>
                  <select name="audience" id={`edit-audience-${brand.id}`} defaultValue={brand.audience}>
                    <option value="GENERAL">General audience</option>
                    <option value="MADE_FOR_KIDS">Made for kids</option>
                  </select>
                </div>
                <div style={{ flex: 1, minWidth: 160 }}>
                  <label htmlFor={`edit-render-${brand.id}`}>Render style</label>
                  <input
                    type="text"
                    name="renderStyle"
                    id={`edit-render-${brand.id}`}
                    defaultValue={brand.renderStyle ?? ''}
                    placeholder="e.g. paper-popup"
                  />
                </div>
                <div>
                  <label>Platforms</label>
                  <div style={{ display: 'flex', gap: '0.6rem', alignItems: 'center', paddingBlock: '0.3rem' }}>
                    {PLATFORMS.map((platform) => (
                      <label
                        key={platform}
                        style={{ display: 'flex', gap: '0.3rem', alignItems: 'center', textTransform: 'none', fontWeight: 400 }}
                      >
                        <input
                          type="checkbox"
                          name={`platform-${platform}`}
                          defaultChecked={enabledPlatforms.includes(platform)}
                        />
                        {platform}
                      </label>
                    ))}
                  </div>
                </div>
                <button type="submit">Save changes</button>
              </form>

              <form action={deleteBrand} className="form-row" style={{ marginTop: '0.6rem' }}>
                <input type="hidden" name="brandId" value={brand.id} />
                <div style={{ flex: 1, minWidth: 220 }}>
                  <label htmlFor={`delete-confirm-${brand.id}`}>
                    Type &quot;{brand.slug}&quot; to permanently delete this brand and all its content
                  </label>
                  <input type="text" name="confirmSlug" id={`delete-confirm-${brand.id}`} placeholder={brand.slug} />
                </div>
                <button type="submit" className="danger">
                  Delete brand
                </button>
              </form>
            </details>

            {(() => {
              const moodboard = moodboardByBrand.get(brand.id);
              const pillars = moodboard ? (JSON.parse(moodboard.contentPillars) as string[]) : [];
              const competitors = moodboard ? (JSON.parse(moodboard.competitorLinks) as string[]) : [];
              const images = moodboard ? (JSON.parse(moodboard.referenceImageUrls) as string[]) : [];
              return (
                <details className="brand-manage">
                  <summary>Moodboard {moodboard ? '' : '(not set up yet)'}</summary>

                  <form action={saveMoodboard} className="form-row" style={{ marginTop: '0.8rem', alignItems: 'flex-start' }}>
                    <input type="hidden" name="brandId" value={brand.id} />
                    <div style={{ flex: 1, minWidth: 220 }}>
                      <label htmlFor={`mb-tone-${brand.id}`}>Tone notes</label>
                      <input
                        type="text"
                        name="toneNotes"
                        id={`mb-tone-${brand.id}`}
                        defaultValue={moodboard?.toneNotes ?? ''}
                        placeholder="e.g. warm, playful, short punchy sentences"
                      />
                    </div>
                    <div style={{ flex: 1, minWidth: 220 }}>
                      <label htmlFor={`mb-pillars-${brand.id}`}>Content pillars (one per line)</label>
                      <textarea
                        name="contentPillars"
                        id={`mb-pillars-${brand.id}`}
                        rows={3}
                        defaultValue={pillars.join('\n')}
                        placeholder={'e.g. morning routines\nbefore/after transformations'}
                      />
                    </div>
                    <div style={{ flex: 1, minWidth: 220 }}>
                      <label htmlFor={`mb-competitors-${brand.id}`}>Competitor links (one per line)</label>
                      <textarea
                        name="competitorLinks"
                        id={`mb-competitors-${brand.id}`}
                        rows={3}
                        defaultValue={competitors.join('\n')}
                        placeholder={'https://youtube.com/@someaccount\nhttps://instagram.com/someaccount'}
                      />
                    </div>
                    <div style={{ flex: 1, minWidth: 220 }}>
                      <label htmlFor={`mb-images-${brand.id}`}>Reference image URLs (one per line)</label>
                      <textarea
                        name="referenceImageUrls"
                        id={`mb-images-${brand.id}`}
                        rows={3}
                        defaultValue={images.join('\n')}
                      />
                    </div>
                    <button type="submit">Save moodboard</button>
                  </form>

                  <form action={brainstormIdeas} className="form-row" style={{ marginTop: '0.6rem' }}>
                    <input type="hidden" name="brandId" value={brand.id} />
                    <div>
                      <label htmlFor={`mb-count-${brand.id}`}>How many ideas</label>
                      <input type="number" name="count" id={`mb-count-${brand.id}`} defaultValue={3} min={1} max={10} style={{ width: 70 }} />
                    </div>
                    <button type="submit">Brainstorm ideas now</button>
                  </form>
                </details>
              );
            })()}

            <div className="connections">
              {(connectionsByBrand.get(brand.id) ?? []).map((conn) => (
                <div className="connection" key={conn.platform}>
                  <span className={`pill conn-${conn.status}`}>
                    {CONNECTION_LABEL[conn.platform]}
                    {conn.status === 'CONNECTED' && ` · ${conn.externalLabel ?? 'connected'}`}
                    {conn.status === 'PENDING' && ' · connecting…'}
                    {conn.status === 'FAILED' && ' · failed'}
                    {conn.status === 'NOT_CONNECTED' && ' · not connected'}
                  </span>
                  {conn.status === 'CONNECTED' ? (
                    <form action={disconnectSocialConnection}>
                      <input type="hidden" name="brandId" value={brand.id} />
                      <input type="hidden" name="platform" value={conn.platform} />
                      <button type="submit" className="secondary">
                        Disconnect
                      </button>
                    </form>
                  ) : (
                    <form action="/api/connections/start" method="GET">
                      <input type="hidden" name="brandSlug" value={brand.slug} />
                      <input type="hidden" name="platform" value={conn.platform} />
                      <button type="submit" className="secondary">
                        {conn.status === 'FAILED' ? 'Retry' : conn.status === 'PENDING' ? 'Reconnect' : 'Connect'}
                      </button>
                    </form>
                  )}
                </div>
              ))}
            </div>

            {brand.contentItems.length === 0 && (
              <div className="item-detail">No content yet for this brand.</div>
            )}

            {brand.contentItems.map((item) => (
              <article className="item" key={item.id}>
                <div className="item-top">
                  <h3>{item.topic}</h3>
                  <div style={{ display: 'flex', gap: '0.4rem' }}>
                    {item.madeForKids && <span className="pill kids">Kids</span>}
                    <span className={`pill status-${item.status}`}>{STATUS_LABEL[item.status] ?? item.status}</span>
                  </div>
                </div>
                <div className="item-detail">
                  {item.platform} · created {item.createdAt.toLocaleString()}
                  {item.assetPath && <> · asset: {item.assetPath}</>}
                  {item.publishedUrl && (
                    <>
                      {' '}
                      ·{' '}
                      <a href={item.publishedUrl} target="_blank" rel="noreferrer">
                        view published
                      </a>
                    </>
                  )}
                </div>

                {item.caption && <div className="item-detail">Caption: {item.caption}</div>}

                {item.scriptText && (
                  <details>
                    <summary style={{ cursor: 'pointer', fontSize: '0.82rem', color: 'var(--muted)' }}>Script</summary>
                    <div className="script-preview">{item.scriptText}</div>
                  </details>
                )}

                {item.status === 'PENDING_APPROVAL' && (
                  <div className="actions">
                    <form action={decideApproval}>
                      <input type="hidden" name="id" value={item.id} />
                      <div>
                        <label htmlFor={`by-${item.id}`}>Decided by</label>
                        <input type="text" id={`by-${item.id}`} name="decidedBy" placeholder="your name" required />
                      </div>
                      <div style={{ flex: 1, minWidth: 220 }}>
                        <label htmlFor={`note-${item.id}`}>
                          Compliance note{item.madeForKids ? ' (required — made for kids)' : ' (optional)'}
                        </label>
                        <input
                          type="text"
                          id={`note-${item.id}`}
                          name="note"
                          placeholder="Reviewed kids checklist, no ads/comments/cards."
                          required={item.madeForKids}
                        />
                      </div>
                      <button type="submit">Approve</button>
                    </form>
                    <form action={decideApproval}>
                      <input type="hidden" name="id" value={item.id} />
                      <input type="hidden" name="reject" value="true" />
                      <input type="hidden" name="decidedBy" value="operator" />
                      <button type="submit" className="danger">
                        Reject
                      </button>
                    </form>
                  </div>
                )}

                {item.status === 'APPROVED' && (
                  <div className="actions">
                    <form action={publishContent}>
                      <input type="hidden" name="id" value={item.id} />
                      <button type="submit">Publish</button>
                    </form>
                  </div>
                )}
              </article>
            ))}
          </section>
        );
      })}

      <footer>
        Real vs. mock per run is logged server-side (script writer needs <code>ANTHROPIC_API_KEY</code>, publish needs{' '}
        <code>COMPOSIO_USER_ID</code>) — see <code>docs/phase1-publishing.md</code>. Render is still mocked pending real ffmpeg.
        Connecting a brand&apos;s YouTube/Instagram/Facebook account goes through Composio&apos;s own OAuth login — this app
        never sees or stores a password.
      </footer>
    </div>
  );
}
