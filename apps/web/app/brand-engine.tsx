import type { ConnectablePlatform, SocialConnectionView } from '@baza/api';
import { SKILL_PACKS, suggestPublishTime, toDatetimeLocalUtc } from '@baza/api';
import type { Platform } from '@baza/shared';
import { PLATFORMS } from '@baza/shared';
import type { ActivityLogEntry, Brand, ContentItem, Moodboard } from '@prisma/client';

type ContentItemWithTrail = ContentItem & { activityLog: ActivityLogEntry[] };

const ROLE_ICON: Record<string, string> = {
  'Content Creator': '✍️',
  Manager: '🔍',
  'Video Editor': '🎬',
  CFO: '💰',
  CEO: '✅',
  Publishing: '📤',
};
import {
  updateBrand,
  deleteBrand,
  createContent,
  decideApproval,
  publishContent,
  retryPublishContent,
  withdrawApproval,
  disconnectSocialConnection,
  saveMoodboard,
  brainstormIdeas,
  applySkillPack,
  editContent,
  renderContent,
  syncDriveNow,
  regenerateDriveClip,
  toggleAutoPostPaused,
} from './actions';
import { CONNECTION_LABEL, STATUS_LABEL } from './labels';
import { DriveFolderBrowser } from './drive-folder-browser';
import { EditInStudio } from './edit-in-studio';
import { ClipEditor } from './clip-editor';
import { parseClipEdit } from './clip-edit-types';

/**
 * One brand's whole "engine" — edit/delete, moodboard + brainstorm,
 * platform connections, manual content creation, and its own pending
 * approvals/content — rendered on its own page (/brands/[slug]) instead
 * of as a section of one giant shared dashboard. Each brand works this
 * the same way whether it's brand #1 or #30.
 */
export function BrandEngine({
  brand,
  connections,
  moodboard,
  driveFolders,
  manageOpen = false,
}: {
  brand: Brand & { contentItems: ContentItemWithTrail[] };
  connections: SocialConnectionView[];
  moodboard: Moodboard | null;
  driveFolders: { id: string; name: string }[];
  /** Arriving from a brand card's "Edit" link on the home page: start with the settings form already open. */
  manageOpen?: boolean;
}) {
  const enabledPlatforms: Platform[] = JSON.parse(brand.enabledPlatforms);
  const pillars = moodboard ? (JSON.parse(moodboard.contentPillars) as string[]) : [];
  const competitors = moodboard ? (JSON.parse(moodboard.competitorLinks) as string[]) : [];
  const images = moodboard ? (JSON.parse(moodboard.referenceImageUrls) as string[]) : [];
  const awaitingRender = brand.contentItems.filter((item) => item.status === 'SCRIPT_READY' || item.status === 'IDEA');
  const pending = brand.contentItems.filter((item) => item.status === 'PENDING_APPROVAL');
  const rest = brand.contentItems.filter(
    (item) => item.status !== 'PENDING_APPROVAL' && item.status !== 'SCRIPT_READY' && item.status !== 'IDEA',
  );

  return (
    <>
      <div className="brand-meta">
        {brand.niche} · {enabledPlatforms.join(', ')}
        {brand.renderStyle ? ` · render style: ${brand.renderStyle}` : ''}
      </div>

      <details className="brand-manage" id="manage" open={manageOpen}>
        <summary>⚙️ Rename / edit / delete this brand</summary>

        <form action={updateBrand} className="form-row" style={{ marginTop: '0.8rem' }}>
          <input type="hidden" name="brandId" value={brand.id} />
          <div style={{ flex: 1, minWidth: 180 }}>
            <label htmlFor="edit-name">Name</label>
            <input type="text" name="name" id="edit-name" defaultValue={brand.name} required />
          </div>
          <div style={{ flex: 1, minWidth: 180 }}>
            <label htmlFor="edit-niche">Niche</label>
            <input type="text" name="niche" id="edit-niche" defaultValue={brand.niche} required />
          </div>
          <div>
            <label htmlFor="edit-audience">Audience</label>
            <select name="audience" id="edit-audience" defaultValue={brand.audience}>
              <option value="GENERAL">General audience</option>
              <option value="MADE_FOR_KIDS">Made for kids</option>
            </select>
          </div>
          <div style={{ flex: 1, minWidth: 160 }}>
            <label htmlFor="edit-render">Render style</label>
            <input type="text" name="renderStyle" id="edit-render" defaultValue={brand.renderStyle ?? ''} placeholder="e.g. paper-popup" />
          </div>
          <div>
            <label style={{ display: 'flex', gap: '0.4rem', alignItems: 'center', textTransform: 'none', fontWeight: 400 }}>
              <input type="checkbox" name="useAiBackground" defaultChecked={brand.useAiBackground} />
              AI-generated background art (Gemini, ~$0.03/video — off uses free stock footage)
            </label>
          </div>
          <div style={{ flex: 1, minWidth: 220 }}>
            <label htmlFor="edit-drive-folder">Drive folder (optional)</label>
            {driveFolders.length > 0 ? (
              <select name="driveFolderId" id="edit-drive-folder" defaultValue={brand.driveFolderId ?? ''}>
                <option value="">— none (don&apos;t use Drive) —</option>
                {driveFolders.map((folder) => (
                  <option key={folder.id} value={folder.id}>
                    {folder.name}
                  </option>
                ))}
                {brand.driveFolderId && !driveFolders.some((f) => f.id === brand.driveFolderId) && (
                  <option value={brand.driveFolderId}>Current ({brand.driveFolderId}) — not in list below</option>
                )}
              </select>
            ) : (
              <input
                type="text"
                name="driveFolderId"
                id="edit-drive-folder"
                defaultValue={brand.driveFolderId ?? ''}
                placeholder="e.g. 1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms"
              />
            )}
            <div className="section-hint" style={{ marginTop: '0.2rem' }}>
              {driveFolders.length > 0
                ? "Pick the folder this brand's videos should come from — takes priority over AI/stock backgrounds."
                : 'Connect Google Drive below to pick a folder from a list, or paste its ID manually (the part of its Drive URL after /folders/).'}
            </div>
            {connections.some((c) => c.platform === 'GOOGLE_DRIVE' && c.status === 'CONNECTED') && (
              <div style={{ marginTop: '0.4rem' }}>
                <DriveFolderBrowser brandId={brand.id} currentFolderId={brand.driveFolderId} />
              </div>
            )}
          </div>

          {brand.driveFolderId && (
            <div>
              <label>&nbsp;</label>
              <button type="submit" formAction={syncDriveNow} className="secondary">
                📥 Sync Drive now
              </button>
              <div className="section-hint" style={{ marginTop: '0.2rem' }}>
                Pulls new videos from that folder right away, instead of waiting for the hourly auto-sync. Save the
                folder above first if you just changed it.
              </div>
            </div>
          )}
          <div>
            <label>Platforms</label>
            <div style={{ display: 'flex', gap: '0.6rem', alignItems: 'center', paddingBlock: '0.3rem' }}>
              {PLATFORMS.map((platform) => (
                <label key={platform} style={{ display: 'flex', gap: '0.3rem', alignItems: 'center', textTransform: 'none', fontWeight: 400 }}>
                  <input type="checkbox" name={`platform-${platform}`} defaultChecked={enabledPlatforms.includes(platform)} />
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
            <label htmlFor="delete-confirm">Type &quot;{brand.slug}&quot; to permanently delete this brand and all its content</label>
            <input type="text" name="confirmSlug" id="delete-confirm" placeholder={brand.slug} />
          </div>
          <button type="submit" className="danger">
            Delete brand
          </button>
        </form>
      </details>

      {brand.contentMode === 'DRIVE_LIBRARY' ? (
        <DriveLibrarySection
          brand={brand}
          pending={pending.length}
          driveConnected={connections.some((c) => c.platform === 'GOOGLE_DRIVE' && c.status === 'CONNECTED')}
        />
      ) : brand.contentMode === 'DRIVE_AUTO_POST' ? (
        <AutoPostSection
          brand={brand}
          driveConnected={connections.some((c) => c.platform === 'GOOGLE_DRIVE' && c.status === 'CONNECTED')}
        />
      ) : (
        <StudioSection brand={brand} moodboard={moodboard} pillars={pillars} competitors={competitors} images={images} pending={pending.length} />
      )}

      <section className="card">
        <h2>Connected accounts</h2>
        <div className="connections">
        {connections.map((conn) => (
          <div className="connection" key={conn.platform}>
            <span className={`pill conn-${conn.status}`}>
              {CONNECTION_LABEL[conn.platform as ConnectablePlatform]}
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

        {brand.contentMode !== 'DRIVE_LIBRARY' && (
          <form action={createContent} className="form-row" style={{ marginTop: '1rem' }}>
            <input type="hidden" name="brandSlug" value={brand.slug} />
            <div style={{ flex: 1, minWidth: 220 }}>
              <label htmlFor="topic">Or add one topic manually</label>
              <input type="text" name="topic" id="topic" placeholder="e.g. Five Little Ducks — counting song" required />
            </div>
            <button type="submit">Create</button>
          </form>
        )}
      </section>

      {awaitingRender.length > 0 && (
        <>
          <h3 className="section-title">Scripts ready to render ({awaitingRender.length})</h3>
          <p className="section-hint">
            Idea and script are written — rendering (real voice, captions, music) is its own quick step so it
            never blocks the next brainstorm.
          </p>
          {awaitingRender.map((item) => (
            <ContentItemCard key={item.id} item={item} />
          ))}
        </>
      )}

      <h3 className="section-title">Pending your approval ({pending.length})</h3>
      {pending.length === 0 && <div className="item-detail">Nothing waiting on you right now.</div>}
      {pending.map((item) => (
        <ContentItemCard key={item.id} item={item} />
      ))}

      <h3 className="section-title">Schedule &amp; history</h3>
      {rest.length === 0 && <div className="item-detail">No other content yet for this brand.</div>}
      {rest.map((item) => (
        <ContentItemCard key={item.id} item={item} />
      ))}
    </>
  );
}

const PIPELINE_STAGES: { icon: string; label: string }[] = [
  { icon: '🧠', label: 'Skill pack' },
  { icon: '💡', label: 'Idea' },
  { icon: '✍️', label: 'Script' },
  { icon: '🔍', label: 'Manager review' },
  { icon: '🎬', label: 'Render' },
  { icon: '✅', label: 'Your approval' },
];

const DRIVE_LIBRARY_STAGES: { icon: string; label: string }[] = [
  { icon: '📁', label: 'Your Drive clip' },
  { icon: '✍️', label: 'AI caption' },
  { icon: '🔍', label: 'Manager review' },
  { icon: '🎵', label: 'Music + POV text' },
  { icon: '✅', label: 'Your approval' },
  { icon: '⏱', label: 'Scheduled' },
];

/**
 * The "Drive library" brand's whole studio: no brainstorming, no AI
 * video generation — new clips from the connected Drive folder get a
 * title + caption written automatically and land straight in "Pending
 * your approval" below, where picking a schedule time and approving is
 * the only manual step left.
 */
function DriveLibrarySection({
  brand,
  pending,
  driveConnected,
}: {
  brand: Brand & { contentItems: ContentItemWithTrail[] };
  pending: number;
  driveConnected: boolean;
}) {
  const approved = brand.contentItems.filter((item) => item.status === 'APPROVED').length;
  const published = brand.contentItems.filter((item) => item.status === 'PUBLISHED').length;

  return (
    <section className="card studio-card">
      <h2>🎬 Human Studio</h2>
      <p className="section-hint">
        This brand posts your own real footage, not AI-generated video. New clips from the Drive folder you pick
        below get a title and caption written automatically, checked by an AI Manager before anything&apos;s
        burned in (it sends obviously broken or off-brief drafts back for one redo, automatically), then a
        royalty-free music bed mixed under the clip&apos;s own audio and a short &quot;POV: …&quot; hook burned
        onto the video — then they wait right here for your approval. Pick a schedule time and approve, and it
        goes out on its own. Open &quot;Who did what&quot; on any item below to see every step.
      </p>

      <div className="studio-pipeline" aria-label="Drive library pipeline">
        {DRIVE_LIBRARY_STAGES.map((stage, i) => (
          <span key={stage.label} className="studio-stage-wrap">
            <span className="studio-stage">
              <span aria-hidden="true">{stage.icon}</span> {stage.label}
            </span>
            {i < DRIVE_LIBRARY_STAGES.length - 1 && (
              <span className="studio-stage-arrow" aria-hidden="true">
                →
              </span>
            )}
          </span>
        ))}
      </div>

      <div className="studio-stats">
        <div className="stat-tile">
          <div className="stat-num">{pending}</div>
          <div className="stat-label">Waiting on you</div>
        </div>
        <div className="stat-tile">
          <div className="stat-num">{approved}</div>
          <div className="stat-label">Approved, ready</div>
        </div>
        <div className="stat-tile">
          <div className="stat-num">{published}</div>
          <div className="stat-label">Published</div>
        </div>
      </div>

      {driveConnected ? (
        <>
          <div className="section-hint">
            {brand.driveFolderId ? <>Currently pulling from folder ID <code>{brand.driveFolderId}</code>.</> : 'No folder picked yet.'}
          </div>
          <DriveFolderBrowser brandId={brand.id} currentFolderId={brand.driveFolderId} />
        </>
      ) : (
        <div className="section-hint">Connect Google Drive below first, then come back here to pick a folder.</div>
      )}

      {brand.driveFolderId && (
        <form action={syncDriveNow} className="brainstorm-bar" style={{ marginTop: '0.8rem' }}>
          <input type="hidden" name="brandId" value={brand.id} />
          <button type="submit" className="brainstorm-cta">
            📥 Check Drive for new videos now
          </button>
          <span className="section-hint" style={{ margin: 0 }}>
            Also checked automatically every hour — this just does it right now instead of waiting.
          </span>
        </form>
      )}
    </section>
  );
}

const AUTO_POST_STAGES: { icon: string; label: string }[] = [
  { icon: '📁', label: 'Your ready-made clip' },
  { icon: '✍️', label: 'AI caption' },
  { icon: '🔍', label: 'Manager review' },
  { icon: '⚡', label: 'Posted — no approval step' },
];

/**
 * "Auto Post" brands: for footage that's already fully edited and ready to
 * post as-is — no finishing pass, no human approval. The ONE control the
 * operator has over this is the pause toggle below, since otherwise
 * nothing here waits on a person at all before something goes out on a
 * real connected account.
 */
function AutoPostSection({
  brand,
  driveConnected,
}: {
  brand: Brand & { contentItems: ContentItemWithTrail[] };
  driveConnected: boolean;
}) {
  const published = brand.contentItems.filter((item) => item.status === 'PUBLISHED').length;
  const failed = brand.contentItems.filter((item) => item.status === 'FAILED').length;

  return (
    <section className="card studio-card">
      <h2>⚡ Auto Post</h2>
      <p className="section-hint">
        This brand posts your own already-edited footage exactly as uploaded — no hook text burned in, no music
        mixed in, nothing cropped or trimmed. New clips from the Drive folder you pick below get a title and caption
        written automatically, checked once by an AI Manager, and then <strong>post immediately — nobody reviews
        them first.</strong> Open &quot;Who did what&quot; on any item below to see every step, including the
        auto-approval.
      </p>

      <div className="studio-pipeline" aria-label="Auto Post pipeline">
        {AUTO_POST_STAGES.map((stage, i) => (
          <span key={stage.label} className="studio-stage-wrap">
            <span className="studio-stage">
              <span aria-hidden="true">{stage.icon}</span> {stage.label}
            </span>
            {i < AUTO_POST_STAGES.length - 1 && (
              <span className="studio-stage-arrow" aria-hidden="true">
                →
              </span>
            )}
          </span>
        ))}
      </div>

      <div className={brand.autoPostPaused ? 'notice-banner' : 'info-banner'} style={{ marginTop: '0.8rem' }}>
        {brand.autoPostPaused ? (
          <>⏸ Auto Post is <strong>paused</strong> for this brand — new clips won&apos;t post until you resume it.</>
        ) : (
          <>
            ⚡ Auto Post is <strong>live</strong> for this brand — new clips post immediately with no review. Pause it
            anytime below.
          </>
        )}
        <form action={toggleAutoPostPaused} style={{ marginTop: '0.5rem' }}>
          <input type="hidden" name="brandId" value={brand.id} />
          <button type="submit" className={brand.autoPostPaused ? undefined : 'danger'}>
            {brand.autoPostPaused ? '▶️ Resume Auto Post' : '⏸ Pause Auto Post'}
          </button>
        </form>
      </div>

      <div className="studio-stats">
        <div className="stat-tile">
          <div className="stat-num">{published}</div>
          <div className="stat-label">Posted</div>
        </div>
        <div className="stat-tile">
          <div className="stat-num">{failed}</div>
          <div className="stat-label">Failed to post</div>
        </div>
      </div>

      {driveConnected ? (
        <>
          <div className="section-hint">
            {brand.driveFolderId ? <>Currently pulling from folder ID <code>{brand.driveFolderId}</code>.</> : 'No folder picked yet.'}
          </div>
          <DriveFolderBrowser brandId={brand.id} currentFolderId={brand.driveFolderId} />
        </>
      ) : (
        <div className="section-hint">Connect Google Drive below first, then come back here to pick a folder.</div>
      )}

      {brand.driveFolderId && (
        <form action={syncDriveNow} className="brainstorm-bar" style={{ marginTop: '0.8rem' }}>
          <input type="hidden" name="brandId" value={brand.id} />
          <button type="submit" className="brainstorm-cta" disabled={brand.autoPostPaused}>
            📥 Check Drive for new videos now
          </button>
          <span className="section-hint" style={{ margin: 0 }}>
            Also checked automatically every hour — this just does it right now instead of waiting.
          </span>
        </form>
      )}
    </section>
  );
}

/**
 * Each brand's own AI Studio: pick a skill pack (sets tone + pillars + a
 * matching video accent color in one click), see the automated pipeline
 * at a glance, then run it. Everything from "Brainstorm" through a
 * rendered, captioned reel happens with no further input — the only
 * manual step left anywhere on this page is Approve/Reject below.
 */
function StudioSection({
  brand,
  moodboard,
  pillars,
  competitors,
  images,
  pending,
}: {
  brand: Brand & { contentItems: ContentItemWithTrail[] };
  moodboard: Moodboard | null;
  pillars: string[];
  competitors: string[];
  images: string[];
  pending: number;
}) {
  const approved = brand.contentItems.filter((item) => item.status === 'APPROVED').length;
  const published = brand.contentItems.filter((item) => item.status === 'PUBLISHED').length;
  const activePackId = SKILL_PACKS.find((pack) => pack.renderStyle === brand.renderStyle)?.id;

  return (
    <section className="card studio-card">
      <h2>🤖 Ai Studio</h2>
      <p className="section-hint">
        Fully automated: pick a skill pack below, hit brainstorm, and the AI writes the idea and the script, an AI
        Manager reviews the script before anything gets rendered (sending it back for one automatic redo if it&apos;s
        off-brief or broken), then it renders a free animated reel on its own. The only thing it ever waits on you
        for is the final approval. Open &quot;Who did what&quot; on any item below to see every step.
      </p>

      <div className="studio-pipeline" aria-label="Automated pipeline">
        {PIPELINE_STAGES.map((stage, i) => (
          <span key={stage.label} className="studio-stage-wrap">
            <span className="studio-stage">
              <span aria-hidden="true">{stage.icon}</span> {stage.label}
            </span>
            {i < PIPELINE_STAGES.length - 1 && (
              <span className="studio-stage-arrow" aria-hidden="true">
                →
              </span>
            )}
          </span>
        ))}
      </div>

      <div className="studio-stats">
        <div className="stat-tile">
          <div className="stat-num">{pending}</div>
          <div className="stat-label">Waiting on you</div>
        </div>
        <div className="stat-tile">
          <div className="stat-num">{approved}</div>
          <div className="stat-label">Approved, ready</div>
        </div>
        <div className="stat-tile">
          <div className="stat-num">{published}</div>
          <div className="stat-label">Published</div>
        </div>
      </div>

      <div className="skillpack-grid">
        {SKILL_PACKS.map((pack) => (
          <form action={applySkillPack} key={pack.id}>
            <input type="hidden" name="brandId" value={brand.id} />
            <input type="hidden" name="skillPackId" value={pack.id} />
            <button type="submit" className={`skillpack-card${pack.id === activePackId ? ' active' : ''}`}>
              <span className="skillpack-icon" aria-hidden="true">
                {pack.icon}
              </span>
              <span className="skillpack-name">{pack.name}</span>
              <span className="skillpack-tagline">{pack.tagline}</span>
              {pack.id === activePackId && <span className="skillpack-active-badge">Active</span>}
            </button>
          </form>
        ))}
      </div>

      <form action={brainstormIdeas} className="brainstorm-bar">
        <input type="hidden" name="brandId" value={brand.id} />
        <div>
          <label htmlFor="mb-count">Ideas to generate</label>
          <input type="number" name="count" id="mb-count" defaultValue={2} min={1} max={10} style={{ width: 70 }} />
        </div>
        <button type="submit" className="brainstorm-cta">
          ✨ Brainstorm ideas now
        </button>
        <span className="section-hint" style={{ margin: 0 }}>
          Each idea runs all the way to a rendered reel, waiting in &quot;Pending your approval&quot; below.
        </span>
      </form>

      <details className="studio-finetune">
        <summary>Fine-tune manually</summary>
        <p className="section-hint" style={{ marginTop: '0.6rem' }}>
          A skill pack is just a starting point — edit anything here and it sticks until you pick another pack.
          Competitor links are used as <strong>style and topic inspiration only</strong>; the AI never copies or
          reposts a competitor&apos;s actual content.
        </p>
        <form action={saveMoodboard} className="form-grid">
          <input type="hidden" name="brandId" value={brand.id} />
          <div>
            <label htmlFor="mb-tone">Tone notes</label>
            <input
              type="text"
              name="toneNotes"
              id="mb-tone"
              defaultValue={moodboard?.toneNotes ?? ''}
              placeholder="e.g. warm, playful, short punchy sentences"
            />
          </div>
          <div>
            <label htmlFor="mb-pillars">Content pillars (one per line)</label>
            <textarea name="contentPillars" id="mb-pillars" rows={3} defaultValue={pillars.join('\n')} placeholder={'e.g. morning routines\nbefore/after transformations'} />
          </div>
          <div>
            <label htmlFor="mb-competitors">Competitors to draw inspiration from (one link per line)</label>
            <textarea
              name="competitorLinks"
              id="mb-competitors"
              rows={3}
              defaultValue={competitors.join('\n')}
              placeholder={'https://youtube.com/@someaccount\nhttps://instagram.com/someaccount'}
            />
          </div>
          <div>
            <label htmlFor="mb-images">Reference image URLs (one per line)</label>
            <textarea name="referenceImageUrls" id="mb-images" rows={3} defaultValue={images.join('\n')} />
          </div>
          <button type="submit" style={{ justifySelf: 'start' }}>
            Save moodboard
          </button>
        </form>
      </details>
    </section>
  );
}

function ContentItemCard({ item }: { item: ContentItemWithTrail }) {
  const isPlayableVideo = !!item.assetPath && /^https?:\/\//.test(item.assetPath);
  const isLocalOnlyAsset = !!item.assetPath && !isPlayableVideo;
  // Set once the clip has been saved from the in-page editor — lets the
  // badge below name the actual song instead of a generic "music added".
  const editedTrackName = item.editorState ? parseClipEdit(item.editorState, '').musicTrackName : null;
  // Why the last publish attempt failed, in plain words, for the retry row
  // on a FAILED card. The newest "Publish failed" entry wins whichever way
  // the trail happens to be sorted.
  const lastFailure = item.activityLog
    .filter((entry) => entry.action === 'Publish failed' || entry.action === 'Uploaded, but needs attention')
    .reduce<ActivityLogEntry | null>((latest, entry) => (!latest || entry.createdAt > latest.createdAt ? entry : latest), null);
  const lastPublishError = lastFailure?.detail
    ? lastFailure.detail.includes('videoFile.s3key')
      ? "the video file never reached YouTube — a fault on our side, since fixed. It's safe to try again."
      : lastFailure.detail.slice(0, 220)
    : null;
  const canEditInPage =
    item.status === 'PENDING_APPROVAL' && !!item.rawAssetPath && /^https?:\/\//.test(item.rawAssetPath);

  return (
    <article className="item">
      <div className="item-top">
        <h3>{item.topic}</h3>
        <div style={{ display: 'flex', gap: '0.4rem' }}>
          {item.madeForKids && <span className="pill kids">Kids</span>}
          <span className={`pill status-${item.status}`}>{STATUS_LABEL[item.status] ?? item.status}</span>
        </div>
      </div>
      <div className="item-detail">
        {item.platform} · created {item.createdAt.toLocaleString()}
        {isLocalOnlyAsset && <> · local asset: {item.assetPath}</>}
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
      {item.rawAssetPath && (
        <div className="item-detail">
          {item.musicAdded
            ? editedTrackName
              ? `🎵 Music: ${editedTrackName}`
              : '🎵 Music added'
            : '🔈 Original sound only — no music added'}
          {item.hookOverlay ? <> · on-screen text: &quot;{item.hookOverlay}&quot;</> : <> · no on-screen text</>}
        </div>
      )}

      {item.activityLog.length > 0 && (
        <details style={{ marginTop: '0.3rem' }}>
          <summary style={{ cursor: 'pointer', fontSize: '0.82rem', color: 'var(--muted)' }}>
            Who did what ({item.activityLog.length})
          </summary>
          <ul className="activity-trail">
            {item.activityLog.map((entry) => (
              <li key={entry.id}>
                <span aria-hidden="true">{ROLE_ICON[entry.role] ?? '•'}</span> <strong>{entry.role}</strong> —{' '}
                {entry.action}
                {entry.detail && <span className="section-hint"> ({entry.detail})</span>}
                <span className="section-hint"> · {entry.createdAt.toLocaleString()}</span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {isPlayableVideo && (
        <div>
          {item.status === 'PENDING_APPROVAL' && (
            <div className="section-hint" style={{ marginBottom: '0.3rem' }}>
              ▶️ Preview — this is the exact file that gets posted if you approve
            </div>
          )}
          {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
          <video className="reel-preview" src={item.assetPath!} controls preload="metadata" />
          {canEditInPage && (
            <ClipEditor
              contentItemId={item.id}
              topic={item.topic}
              rawAssetPath={item.rawAssetPath!}
              hookOverlay={item.hookOverlay}
              editorState={item.editorState}
            />
          )}
        </div>
      )}

      {item.scriptText && (
        <details>
          <summary style={{ cursor: 'pointer', fontSize: '0.82rem', color: 'var(--muted)' }}>Script</summary>
          <div className="script-preview">{item.scriptText}</div>
        </details>
      )}

      {item.status === 'SCRIPT_READY' && (
        <div className="actions">
          <form action={renderContent}>
            <input type="hidden" name="id" value={item.id} />
            <button type="submit">🎬 Render video</button>
          </form>
        </div>
      )}

      {item.status === 'IDEA' && (
        <div className="item-detail">Script generation didn&apos;t finish — try brainstorming again.</div>
      )}

      {item.status === 'PENDING_APPROVAL' && (
        <details style={{ marginTop: '0.5rem' }}>
          <summary style={{ cursor: 'pointer', fontSize: '0.82rem', color: 'var(--muted)' }}>
            Make changes before you decide
          </summary>
          <form action={editContent} className="form-grid" style={{ marginTop: '0.6rem' }}>
            <input type="hidden" name="id" value={item.id} />
            <div>
              <label htmlFor={`edit-topic-${item.id}`}>Topic</label>
              <input type="text" id={`edit-topic-${item.id}`} name="topic" defaultValue={item.topic} required />
            </div>
            <div>
              <label htmlFor={`edit-caption-${item.id}`}>Caption (AI-generated — edit freely)</label>
              <textarea id={`edit-caption-${item.id}`} name="caption" rows={2} defaultValue={item.caption ?? ''} />
            </div>
            <div>
              <label htmlFor={`edit-script-${item.id}`}>
                Script {item.scriptText ? '(changing this re-renders the video)' : ''}
              </label>
              <textarea id={`edit-script-${item.id}`} name="scriptText" rows={5} defaultValue={item.scriptText ?? ''} />
            </div>
            <button type="submit" style={{ justifySelf: 'start' }}>
              Save changes
            </button>
          </form>

          {item.rawAssetPath && (
            <form action={regenerateDriveClip} className="form-grid" style={{ marginTop: '0.8rem' }}>
              <input type="hidden" name="id" value={item.id} />
              <div>
                <label htmlFor={`edit-hook-${item.id}`}>On-screen text (burned onto the video)</label>
                <input
                  type="text"
                  id={`edit-hook-${item.id}`}
                  name="hookOverlay"
                  defaultValue={item.hookOverlay ?? ''}
                  placeholder="POV: ..."
                  maxLength={80}
                  required
                />
              </div>
              <div>
                <label htmlFor={`edit-music-${item.id}`}>Music mood</label>
                <select
                  id={`edit-music-${item.id}`}
                  name="musicStyle"
                  defaultValue={item.musicAdded === false ? '' : '__default__'}
                >
                  <option value="">🔇 No music (clip already has its own sound)</option>
                  <option value="__default__">🎵 Default for this brand</option>
                  {SKILL_PACKS.map((pack) => (
                    <option key={pack.id} value={pack.renderStyle}>
                      {pack.icon} {pack.name}
                    </option>
                  ))}
                </select>
                <div className="section-hint" style={{ marginTop: '0.2rem' }}>
                  Picks a royalty-free chord bed mixed under the clip&apos;s own audio — not tied to this brand&apos;s
                  own look, so you can try any mood on any clip.
                </div>
              </div>
              <div style={{ display: 'flex', gap: '0.6rem' }}>
                <div>
                  <label htmlFor={`edit-trim-start-${item.id}`}>Trim start (seconds)</label>
                  <input type="number" id={`edit-trim-start-${item.id}`} name="trimStart" min={0} step={0.5} placeholder="0" />
                </div>
                <div>
                  <label htmlFor={`edit-trim-end-${item.id}`}>Trim end (seconds)</label>
                  <input type="number" id={`edit-trim-end-${item.id}`} name="trimEnd" min={0} step={0.5} placeholder="whole clip" />
                </div>
              </div>
              <div className="section-hint" style={{ marginTop: '-0.3rem' }}>
                Leave both blank to use the whole clip (up to 48s). Trim is always cut from your original footage, so
                you can re-trim differently any time — it never stacks on a previous trim.
              </div>
              <button type="submit" style={{ justifySelf: 'start' }}>
                🎬 Regenerate from original
              </button>
            </form>
          )}

          {item.rawAssetPath && <EditInStudio contentItemId={item.id} assetPath={item.assetPath ?? ''} />}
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
              <label htmlFor={`note-${item.id}`}>Compliance note{item.madeForKids ? ' (required — made for kids)' : ' (optional)'}</label>
              <input
                type="text"
                id={`note-${item.id}`}
                name="note"
                placeholder="Reviewed kids checklist, no ads/comments/cards."
                required={item.madeForKids}
              />
            </div>
            <div>
              <label htmlFor={`schedule-${item.id}`}>Schedule publish for (UTC)</label>
              <input
                type="datetime-local"
                id={`schedule-${item.id}`}
                name="scheduledFor"
                defaultValue={toDatetimeLocalUtc(suggestPublishTime(item.platform as Platform))}
              />
              <div className="section-hint" style={{ marginTop: '0.2rem' }}>
                Prefilled with a general best-time-to-post default for {item.platform} — not your channel&apos;s own
                analytics. Edit freely (e.g. next Monday 10:00), or clear it to publish manually instead.
              </div>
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
        <div className="actions" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: '0.4rem' }}>
          {item.scheduledFor && (
            <div className="item-detail">
              ⏱ Scheduled to auto-publish at {item.scheduledFor.toISOString().replace('T', ' ').slice(0, 16)} UTC
            </div>
          )}
          {item.platform === 'YOUTUBE' && (
            <div className="section-hint">
              Publish uploads as Public — visible on the channel straight away. (A schedule set before 6 Dec 2026
              03:30 UTC still uploads as Private.)
            </div>
          )}
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <form action={publishContent}>
              <input type="hidden" name="id" value={item.id} />
              <button type="submit">{item.scheduledFor ? 'Publish now instead' : 'Publish'}</button>
            </form>
            <form action={withdrawApproval}>
              <input type="hidden" name="id" value={item.id} />
              <button type="submit" className="danger">
                {item.scheduledFor ? 'Cancel schedule — back to review' : 'Cancel — back to review'}
              </button>
            </form>
          </div>
        </div>
      )}
      {item.status === 'FAILED' && (
        <div className="actions" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: '0.4rem' }}>
          {lastPublishError && <div className="item-detail">⚠️ Last attempt: {lastPublishError}</div>}
          {item.publishedUrl ? (
            // The video did upload — sending it again would only duplicate it.
            <div className="item-detail">
              The video is on the platform:{' '}
              <a href={item.publishedUrl} target="_blank" rel="noreferrer">
                open it
              </a>{' '}
              and finish the step above there.
            </div>
          ) : (
            <form action={retryPublishContent}>
              <input type="hidden" name="id" value={item.id} />
              <button type="submit">Try publishing again</button>
            </form>
          )}
        </div>
      )}
    </article>
  );
}
