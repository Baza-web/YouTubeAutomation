import {
  AD_PLATFORMS,
  AD_PLATFORM_KEYS,
  CONTENT_FOLDER_CATEGORIES,
  asStringArray,
  browseDriveFolder,
  can,
  listAssets,
  listContentSources,
  listCreatives,
  listMediaLibrary,
  listPostResolutions,
  listSocialPosts,
} from '@baza/api/advertisements';
import {
  addDriveFolderAction,
  createCreativeAction,
  pickAssetAction,
  removeDriveFolderAction,
  resolvePostUrlAction,
  updateCreativeAction,
} from './actions';
import { Back, StatusTag, adHref, day } from './ads-ui';
import type { SectionProps } from './sections-core';
import { SubmitButton } from '../ui';

const TABS = [
  { key: 'drive', label: 'Google Drive' },
  { key: 'instagram', label: 'Instagram posts' },
  { key: 'facebook', label: 'Facebook posts' },
  { key: 'url', label: 'Paste a post link' },
  { key: 'library', label: 'Content Engine videos' },
  { key: 'picked', label: 'Picked for ads' },
] as const;

export type LinkTo = (params: Record<string, string | undefined>) => string;

function PickButton({ back, brandId, sourceType, sourceRef, platform, then }: { back: string; brandId: string; sourceType: string; sourceRef: string; platform?: string; then?: string }) {
  return (
    <form action={pickAssetAction}>
      <Back value={back} />
      {then && <input type="hidden" name="then" value={then} />}
      <input type="hidden" name="brandId" value={brandId} />
      <input type="hidden" name="sourceType" value={sourceType} />
      <input type="hidden" name="sourceRef" value={sourceRef} />
      {platform && <input type="hidden" name="platform" value={platform} />}
      <SubmitButton className={then ? undefined : 'secondary'} pendingLabel="Adding…">
        {then ? 'Use this' : 'Use for ads'}
      </SubmitButton>
    </form>
  );
}

export async function ContentSection({ actor, brandId, back, sp }: SectionProps & { brandId: string }) {
  return <ContentPicker actor={actor} brandId={brandId} back={back} sp={sp} linkTo={(p) => adHref('content', { brand: brandId, ...p })} />;
}

/**
 * Browse a brand's own Drive folders, Instagram and Facebook posts and
 * Content Engine videos, and pick what to advertise. Used by the "All
 * photos & videos" page and inside the Ad Studio (with `then` set, a pick
 * goes straight on to writing the words).
 */
export async function ContentPicker({
  actor,
  brandId,
  back,
  sp,
  linkTo,
  then,
  tabs = TABS.map((t) => t.key),
}: {
  actor: SectionProps['actor'];
  brandId: string;
  back: string;
  sp: SectionProps['sp'];
  linkTo: LinkTo;
  then?: string;
  tabs?: ReadonlyArray<(typeof TABS)[number]['key']>;
}) {
  const shown = TABS.filter((t) => tabs.includes(t.key));
  const tab = shown.some((t) => t.key === sp.tab) ? (sp.tab as (typeof TABS)[number]['key']) : shown[0].key;
  const canPick = can(actor, 'creatives.edit');
  return (
    <>
      <nav className="ads-subtabs" aria-label="Content sources">
        {shown.map((t) => (
          <a key={t.key} href={linkTo({ tab: t.key })} className={t.key === tab ? 'is-current' : undefined}>
            {t.label}
          </a>
        ))}
      </nav>
      {tab === 'drive' && <DriveTab actor={actor} brandId={brandId} back={back} folder={sp.folder} canPick={canPick} linkTo={linkTo} then={then} />}
      {(tab === 'instagram' || tab === 'facebook') && (
        <SocialTab actor={actor} brandId={brandId} back={back} platform={tab === 'instagram' ? 'INSTAGRAM' : 'FACEBOOK'} canPick={canPick} then={then} />
      )}
      {tab === 'url' && <UrlTab actor={actor} brandId={brandId} back={back} />}
      {tab === 'library' && <LibraryTab actor={actor} brandId={brandId} back={back} canPick={canPick} then={then} />}
      {tab === 'picked' && <PickedTab actor={actor} brandId={brandId} />}
    </>
  );
}

async function DriveTab({ actor, brandId, back, folder, canPick, linkTo, then }: { actor: SectionProps['actor']; brandId: string; back: string; folder?: string; canPick: boolean; linkTo: LinkTo; then?: string }) {
  const sources = await listContentSources(actor, brandId);
  let browse: Awaited<ReturnType<typeof browseDriveFolder>> | null = null;
  let browseError: string | null = null;
  if (folder) {
    try {
      browse = await browseDriveFolder(actor, brandId, folder);
    } catch (e) {
      browseError = (e as Error).name === 'AdRuleError' ? (e as Error).message : 'That folder is not one of this brand’s folders.';
    }
  }
  return (
    <>
      <section className="card">
        <h2>Drive folders for ads</h2>
        <p className="section-hint">
          Uses this brand’s own Google Drive connection. Only files inside these folders can be used. Removing a folder here
          never changes anything in Drive.
        </p>
        {sources.length === 0 ? (
          <p className="section-hint">No folders yet.</p>
        ) : (
          <ul className="ads-list">
            {sources.map((s) => (
              <li key={s.id} className="ads-li-row">
                <a href={linkTo({ tab: 'drive', folder: s.externalId })}>{s.name}</a>
                {s.category && <span className="tag">{s.category}</span>}
                <StatusTag status={s.status === 'ACTIVE' ? 'VERIFIED' : s.status} label={s.status.toLowerCase()} />
                {can(actor, 'sources.manage') && (
                  <form action={removeDriveFolderAction}>
                    <Back value={back} />
                    <input type="hidden" name="id" value={s.id} />
                    <SubmitButton className="ghost">Stop using</SubmitButton>
                  </form>
                )}
              </li>
            ))}
          </ul>
        )}
        {can(actor, 'sources.manage') && (
          <form action={addDriveFolderAction} className="form-grid">
            <Back value={back} />
            <input type="hidden" name="brandId" value={brandId} />
            <label className="ads-wide">
              Drive folder link
              <input type="text" name="folder" required placeholder="https://drive.google.com/drive/folders/…" />
            </label>
            <label>
              Name (optional)
              <input type="text" name="name" />
            </label>
            <label>
              Category
              <select name="category" defaultValue="">
                <option value="">None</option>
                {CONTENT_FOLDER_CATEGORIES.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </label>
            <SubmitButton pendingLabel="Checking the folder…">Add folder</SubmitButton>
          </form>
        )}
      </section>
      {browseError && <div className="error-banner">{browseError}</div>}
      {browse && (
        <section className="card">
          <div className="ads-row-head">
            <h2>{browse.folder.name}</h2>
            {!browse.folder.isRoot && browse.folder.parentId && (
              <a className="pill" href={linkTo({ tab: 'drive', folder: browse.folder.parentId })}>
                ↑ Up
              </a>
            )}
          </div>
          {browse.folders.length > 0 && (
            <div className="ads-chips">
              {browse.folders.map((f) => (
                <a key={f.id} className="pill" href={linkTo({ tab: 'drive', folder: f.id })}>
                  {f.name}
                </a>
              ))}
            </div>
          )}
          {browse.files.length === 0 ? (
            <p className="section-hint">No photos or videos in this folder.</p>
          ) : (
            <div className="ads-grid">
              {browse.files.map((f) => (
                <figure key={f.id} className="ads-tile">
                  {f.thumbnailLink ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={`/api/advertisements/drive-thumb?brand=${brandId}&file=${f.id}`} alt="" loading="lazy" />
                  ) : (
                    <div className="ads-tile-blank">{f.mimeType.startsWith('video/') ? 'Video' : 'Image'}</div>
                  )}
                  <figcaption>{f.name}</figcaption>
                  {canPick && <PickButton back={back} brandId={brandId} sourceType="DRIVE" sourceRef={f.id} then={then} />}
                </figure>
              ))}
            </div>
          )}
        </section>
      )}
    </>
  );
}

async function SocialTab({ actor, brandId, back, platform, canPick, then }: { actor: SectionProps['actor']; brandId: string; back: string; platform: 'INSTAGRAM' | 'FACEBOOK'; canPick: boolean; then?: string }) {
  const result = await listSocialPosts(actor, brandId, platform);
  return (
    <section className="card">
      <h2>{platform === 'INSTAGRAM' ? 'Instagram' : 'Facebook'} posts</h2>
      <p className="section-hint">
        Read from this brand’s own connected account. Nothing is posted, edited or deleted. {result.note}
      </p>
      {!result.connected ? (
        <p className="section-hint">
          Connect {platform === 'INSTAGRAM' ? 'Instagram' : 'Facebook'} on the brand’s Setup tab first.
        </p>
      ) : (
        <div className="ads-grid">
          {result.posts.map((p) => (
            <figure key={p.id} className="ads-tile">
              {p.thumbnailUrl || (p.mediaType === 'IMAGE' && p.mediaUrl) ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={(p.thumbnailUrl || p.mediaUrl)!} alt="" loading="lazy" referrerPolicy="no-referrer" />
              ) : (
                <div className="ads-tile-blank">{p.mediaType.toLowerCase()}</div>
              )}
              <figcaption>
                {(p.caption || 'No caption').slice(0, 90)}
                <span className="ads-muted">
                  {day(p.publishedAt)} · {p.productType ?? p.mediaType}
                  {p.likes !== null ? ` · ${p.likes} likes` : ''}
                </span>
              </figcaption>
              {canPick && <PickButton back={back} brandId={brandId} sourceType="SOCIAL_POST" sourceRef={p.id} platform={platform} then={then} />}
            </figure>
          ))}
        </div>
      )}
    </section>
  );
}

async function UrlTab({ actor, brandId, back }: { actor: SectionProps['actor']; brandId: string; back: string }) {
  const recent = await listPostResolutions(actor, brandId);
  return (
    <>
      <section className="card">
        <h2>Promote an existing post</h2>
        <p className="section-hint">
          Paste the link to a post on this brand’s own Instagram or Facebook. It is looked up on the brand’s connected account;
          the post itself is never changed, and its likes and comments stay with it when promoted.
        </p>
        <form action={resolvePostUrlAction} className="form-row">
          <Back value={back} />
          <input type="hidden" name="brandId" value={brandId} />
          <input type="text" name="url" required placeholder="https://www.instagram.com/p/…" aria-label="Post link" />
          <SubmitButton pendingLabel="Looking it up…">Check post</SubmitButton>
        </form>
      </section>
      {recent.length > 0 && (
        <section className="card">
          <h2>Checked posts</h2>
          <ul className="ads-list">
            {recent.map((r) => {
              const details = (r.details ?? {}) as { caption?: string; productType?: string; mediaType?: string };
              const ref = r.promotionRef as { field?: string; value?: string } | null;
              return (
                <li key={r.id} className="ads-resolution">
                  <div className="ads-li-row">
                    <StatusTag status={r.status} />
                    {r.status === 'RESOLVED' && <StatusTag status={r.eligible ? 'APPROVED' : 'REJECTED'} label={r.eligible ? 'can be promoted' : 'cannot be promoted'} />}
                    <span className="ads-mono ads-ellipsis">{r.url}</span>
                  </div>
                  {details.caption && <p className="section-hint">“{details.caption.slice(0, 140)}” · {details.productType ?? details.mediaType}</p>}
                  {asStringArray(r.reasons).map((reason) => (
                    <p key={reason} className="section-hint">
                      {reason}
                    </p>
                  ))}
                  {ref?.field && (
                    <p className="section-hint ads-mono">
                      Promoted through {ref.field} = {ref.value}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </>
  );
}

async function LibraryTab({ actor, brandId, back, canPick, then }: { actor: SectionProps['actor']; brandId: string; back: string; canPick: boolean; then?: string }) {
  const items = await listMediaLibrary(actor, brandId);
  return (
    <section className="card">
      <h2>Videos made by the Content Engine</h2>
      <p className="section-hint">Finished videos for this brand. Used by reference; nothing is copied.</p>
      {items.length === 0 ? (
        <p className="section-hint">No finished videos yet.</p>
      ) : (
        <ul className="ads-list">
          {items.map((i) => (
            <li key={i.id} className="ads-li-row">
              <span className="ads-ellipsis">{i.topic}</span>
              <StatusTag status={i.status} />
              <span className="ads-muted">{day(i.createdAt)}</span>
              {canPick && <PickButton back={back} brandId={brandId} sourceType="MEDIA_LIBRARY" sourceRef={i.id} then={then} />}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

async function PickedTab({ actor, brandId }: { actor: SectionProps['actor']; brandId: string }) {
  const assets = await listAssets(actor, brandId);
  return (
    <section className="card">
      <h2>Picked for ads</h2>
      {assets.length === 0 ? (
        <p className="section-hint">Nothing picked yet. Use “Use for ads” on any of the other tabs.</p>
      ) : (
        <ul className="ads-list">
          {assets.map((a) => (
            <li key={a.id} className="ads-li-row">
              <span className="tag">{a.sourceType.replace('_', ' ').toLowerCase()}</span>
              <span className="ads-ellipsis">{a.name}</span>
              <span className="ads-muted">{a.mediaType.toLowerCase()}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="section-hint">
        <a href={adHref('creatives', { brand: brandId })}>Make a creative from these →</a>
      </p>
    </section>
  );
}

// ── Creative studio ─────────────────────────────────────────────────────
export async function CreativesSection({ actor, brandId, back }: SectionProps & { brandId: string }) {
  const [creatives, assets, posts] = await Promise.all([listCreatives(actor, brandId), listAssets(actor, brandId), listPostResolutions(actor, brandId)]);
  const promotable = posts.filter((p) => p.status === 'RESOLVED' && p.eligible);
  const canEdit = can(actor, 'creatives.edit');
  const meta = AD_PLATFORMS.META;
  return (
    <>
      {creatives.length === 0 ? (
        <section className="card empty-state">
          <p>No creatives yet.</p>
        </section>
      ) : (
        creatives.map((c) => {
          const spec = AD_PLATFORMS[c.platform as keyof typeof AD_PLATFORMS];
          const isPost = !!c.postResolutionId;
          return (
            <section className="card" key={c.id}>
              <div className="ads-row-head">
                <h2>{c.name}</h2>
                <span className="tag">{spec?.label ?? c.platform}</span>
                <span className="tag">{isPost ? 'existing post' : c.assetRef ? `${c.assetRef.sourceType.toLowerCase()} asset` : 'asset'}</span>
              </div>
              <dl className="ads-dl">
                {isPost ? (
                  <>
                    <dt>Post</dt>
                    <dd className="ads-ellipsis">{c.postResolution?.url}</dd>
                    <dt>Text</dt>
                    <dd>The post’s own caption, unchanged.</dd>
                  </>
                ) : (
                  <>
                    <dt>Asset</dt>
                    <dd>{c.assetRef?.name}</dd>
                    <dt>Text</dt>
                    <dd>{c.primaryText || '–'}</dd>
                    <dt>Headline</dt>
                    <dd>{c.headline || '–'}</dd>
                  </>
                )}
                <dt>Button</dt>
                <dd>{c.callToAction.replace(/_/g, ' ').toLowerCase()}</dd>
                <dt>Goes to</dt>
                <dd className="ads-ellipsis">{c.destinationUrl ?? '–'}</dd>
                <dt>Placements</dt>
                <dd>{asStringArray(c.placements).join(', ') || 'Automatic'}</dd>
              </dl>
              {canEdit && (
                <details className="ads-more">
                  <summary>Edit</summary>
                  <form action={updateCreativeAction} className="form-grid">
                    <Back value={back} />
                    <input type="hidden" name="id" value={c.id} />
                    <label>
                      Name
                      <input type="text" name="name" defaultValue={c.name} />
                    </label>
                    {!isPost && (
                      <>
                        <label className="ads-wide">
                          Ad text
                          <textarea name="primaryText" rows={3} defaultValue={c.primaryText} />
                        </label>
                        <label>
                          Headline
                          <input type="text" name="headline" defaultValue={c.headline} />
                        </label>
                        <label>
                          Description
                          <input type="text" name="description" defaultValue={c.description} />
                        </label>
                      </>
                    )}
                    <label>
                      Button
                      <select name="callToAction" defaultValue={c.callToAction}>
                        {(spec?.callToActions ?? meta.callToActions).map((x) => (
                          <option key={x} value={x}>
                            {x.replace(/_/g, ' ').toLowerCase()}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Landing page
                      <input type="text" name="destinationUrl" defaultValue={c.destinationUrl ?? ''} />
                    </label>
                    <fieldset className="ads-wide ads-checks">
                      <legend>Placements (none = automatic)</legend>
                      {(spec?.placements ?? meta.placements).map((p) => (
                        <label key={p} className="ads-check">
                          <input type="checkbox" name="placements" value={p} defaultChecked={asStringArray(c.placements).includes(p)} /> {p.replace(/_/g, ' ').toLowerCase()}
                        </label>
                      ))}
                    </fieldset>
                    <p className="section-hint ads-wide">Saving changes means any campaign using this creative needs approving again.</p>
                    <SubmitButton pendingLabel="Saving…">Save creative</SubmitButton>
                  </form>
                </details>
              )}
            </section>
          );
        })
      )}

      {canEdit && (
        <section className="card">
          <h2>New creative</h2>
          {assets.length === 0 && promotable.length === 0 ? (
            <p className="section-hint">
              Pick some content first in the <a href={adHref('content', { brand: brandId })}>Content library</a>, or check a post link
              there.
            </p>
          ) : (
            <form action={createCreativeAction} className="form-grid">
              <Back value={back} />
              <input type="hidden" name="brandId" value={brandId} />
              <label>
                Platform
                <select name="platform" defaultValue="META">
                  {AD_PLATFORM_KEYS.map((p) => (
                    <option key={p} value={p}>
                      {AD_PLATFORMS[p].label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Name
                <input type="text" name="name" required />
              </label>
              <label className="ads-wide">
                Content
                <select name="source" required defaultValue="">
                  <option value="" disabled>
                    Choose…
                  </option>
                  {promotable.length > 0 && (
                    <optgroup label="Promote an existing post (caption stays as posted)">
                      {promotable.map((p) => (
                        <option key={p.id} value={`post:${p.id}`}>
                          {p.platform} · {p.url.slice(0, 70)}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {assets.length > 0 && (
                    <optgroup label="New ad from picked content">
                      {assets.map((a) => (
                        <option key={a.id} value={`asset:${a.id}`}>
                          {a.sourceType.toLowerCase()} · {a.name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
              </label>
              <label className="ads-wide">
                Ad text (leave empty when promoting an existing post)
                <textarea name="primaryText" rows={3} />
              </label>
              <label>
                Headline
                <input type="text" name="headline" />
              </label>
              <label>
                Description
                <input type="text" name="description" />
              </label>
              <label>
                Button
                <select name="callToAction" defaultValue="LEARN_MORE">
                  {meta.callToActions.map((x) => (
                    <option key={x} value={x}>
                      {x.replace(/_/g, ' ').toLowerCase()}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Landing page (https://)
                <input type="text" name="destinationUrl" />
              </label>
              <label>
                utm_source
                <input type="text" name="utm_source" placeholder="meta" />
              </label>
              <label>
                utm_campaign
                <input type="text" name="utm_campaign" />
              </label>
              <input type="hidden" name="utm_medium" value="paid_social" />
              <fieldset className="ads-wide ads-checks">
                <legend>Placements (none = automatic)</legend>
                {meta.placements.map((p) => (
                  <label key={p} className="ads-check">
                    <input type="checkbox" name="placements" value={p} /> {p.replace(/_/g, ' ').toLowerCase()}
                  </label>
                ))}
              </fieldset>
              <SubmitButton pendingLabel="Saving…">Save creative</SubmitButton>
            </form>
          )}
        </section>
      )}
    </>
  );
}
