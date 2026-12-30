'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { after } from 'next/server';
import type { Platform, Audience, ContentMode, ContentStatus } from '@baza/shared';
import { PLATFORMS, PLACEMENT_OPTIONS, cleanPlacements, platformHasPlacements } from '@baza/shared';
import {
  prisma,
  isAiVideoConfigured,
  brandService,
  moodboardService,
  buildAgentPipelineForBrand,
  socialConnectionService,
  syncDriveQueue,
  polishDriveClip,
  uploadDriveLibraryClip,
  logActivity,
  topUpDriveLibrary,
  pickTrendClip,
  noteRejectedDriveClip,
  reshuffleDriveLibrary,
  reshuffleAiStudio,
  fillAiStudioForBrand,
  AI_STUDIO_LIMIT,
  endReshuffleFill,
  refreshClipTaste,
  recordOwnerEdit,
  refreshOwnerVoice,
  loadVoiceBrief,
  loadGuideBrief,
  draftGuide,
  saveGuide,
  toGuide,
  parseReachCheck,
  requeueOffTopicDriveClip,
  postEngagementTask,
  reviewAndPostForBrand,
  settleEngagementTask,
  dismissWatchdogIssue,
  confirmFoundPost,
  draftOutreachForLink,
  EngagementRefusedError,
  markDriveClipOwnerRemoved,
  driveFileForItem,
  ensureRulingsMatchNiche,
  rewriteCaption,
  alertScheduledPost,
  withFolderTag,
  folderTagForItem,
  extractPreviewFrames,
  MAX_CAPTION_CHARS,
  MAX_CAPTION_NOTES_CHARS,
  DRIVE_PULL_LIMIT,
  driveScanProgress,
  brandDriveFolders,
  changeDriveFolders,
  changePriorityFolders,
  parseExtraDriveFolders,
  CONNECTABLE_PLATFORMS,
  SKILL_PACKS,
  bestTimeService,
  suggestPublishTime,
  formatLocal,
  localTextToUtc,
  movePostToDay,
  movePosts,
  isValidTimeZone,
  timeZoneLabel,
  accountErasureService,
  brandOrderUpdates,
  analyzeClipColor,
  coverFromImage,
  coverFromVideo,
  resolveFfmpegPath,
  uploadCoverPhoto,
  renderListingPhotoVideo,
} from '@baza/api';
import type { MoveResult, ApprovalDestination, ConnectablePlatform, MoodboardContext, OverlayPlacementInput, Permission } from '@baza/api';
import { currentViewer, refusal, requirePermission, resolveRequestAccountId } from '../lib/account-context';
import { sanitizeClipEdit, parseClipEdit, finishedTime, MAX_CLIP_SECONDS, type ClipEdit, type MusicTrackView } from './clip-edit-types';
import { TIKTOK_HAND_POSTED, TIKTOK_HAND_STATUSES, TIKTOK_HAND_UNDONE } from './tiktok-hand-mark';

function brandArgs(brand: {
  id: string;
  slug: string;
  niche: string;
  audience: string;
  renderStyle: string | null;
  useAiBackground: boolean;
  driveFolderId: string | null;
  enabledPlatforms: string;
}) {
  return {
    id: brand.id,
    slug: brand.slug,
    niche: brand.niche,
    audience: brand.audience as Audience,
    renderStyle: brand.renderStyle,
    useAiBackground: brand.useAiBackground,
    driveFolderId: brand.driveFolderId,
    enabledPlatforms: JSON.parse(brand.enabledPlatforms) as Platform[],
  };
}

/**
 * Every action below takes a brandId/brandSlug/contentItem id straight from
 * form data — none of that is secret (slugs are derived from a brand's own
 * name), so without this check any tenant could act on another business's
 * brand by posting a guessed id directly, bypassing the UI entirely. Redirects
 * with the same generic message a missing id gets, so it doesn't confirm the
 * brand exists for someone who doesn't own it.
 */
async function assertOwnsBrand(brand: { accountId: string }, permission: Permission): Promise<void> {
  const viewer = await requirePermission(permission);
  if (brand.accountId !== viewer.accountId) {
    redirect(`/?error=${encodeURIComponent('Brand not found')}`);
  }
}

function slugify(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Self-serve brand onboarding — the dashboard's own path to brand #3 through #30, no CLI/seed script needed. */
export async function createBrand(formData: FormData) {
  const name = String(formData.get('name') ?? '').trim();
  const niche = String(formData.get('niche') ?? '').trim();
  const audience = String(formData.get('audience') ?? 'GENERAL') as Audience;
  const contentModeRaw = String(formData.get('contentMode') ?? 'AUTOMATED');
  const contentMode = (
    contentModeRaw === 'DRIVE_LIBRARY' || contentModeRaw === 'DRIVE_AUTO_POST' ? contentModeRaw : 'AUTOMATED'
  ) as ContentMode;
  const enabledPlatforms = PLATFORMS.filter((p) => formData.get(`platform-${p}`) === 'on');
  if (!name || !niche) redirect(`/?error=${encodeURIComponent('Brand name and niche are required')}`);
  if (enabledPlatforms.length === 0) redirect(`/?error=${encodeURIComponent('Pick at least one platform')}`);

  const slug = slugify(name);
  if (!slug) redirect(`/?error=${encodeURIComponent('Brand name must contain at least one letter or number')}`);

  const existing = await prisma.brand.findUnique({ where: { slug } });
  if (existing) redirect(`/?error=${encodeURIComponent(`A brand named "${name}" (slug "${slug}") already exists`)}`);

  const { accountId } = await requirePermission('setup');
  try {
    await brandService.register({ accountId, slug, name, niche, audience, contentMode, enabledPlatforms });
  } catch (err) {
    redirect(`/?error=${encodeURIComponent(err instanceof Error ? err.message : String(err))}`);
  }
  revalidatePath('/');
}

/** Edits a brand's details. Slug is immutable — see UpdateBrandInput's doc comment for why. */
export async function updateBrand(formData: FormData) {
  const brandId = String(formData.get('brandId') ?? '');
  const name = String(formData.get('name') ?? '').trim();
  const niche = String(formData.get('niche') ?? '').trim();
  const audience = String(formData.get('audience') ?? 'GENERAL') as Audience;
  const renderStyle = String(formData.get('renderStyle') ?? '').trim() || undefined;
  const useAiBackground = formData.get('useAiBackground') === 'on';
  const driveFolderId = String(formData.get('driveFolderId') ?? '').trim() || undefined;
  const enabledPlatforms = PLATFORMS.filter((p) => formData.get(`platform-${p}`) === 'on');
  if (!brandId || !name || !niche) redirect(`/?error=${encodeURIComponent('Brand name and niche are required')}`);
  if (enabledPlatforms.length === 0) redirect(`/?error=${encodeURIComponent('Pick at least one platform')}`);

  await assertOwnsBrand(await brandService.getById(brandId), 'setup');
  await brandService.update(brandId, { name, niche, audience, renderStyle, useAiBackground, driveFolderId, enabledPlatforms });
  // A new niche makes every earlier niche ruling wrong for this brand —
  // clear them now, so the page never shows a flag from the old niche.
  await ensureRulingsMatchNiche(brandId).catch((err) => console.error('[updateBrand] could not clear old niche rulings', brandId, err));
  revalidatePath('/');
}

/**
 * Rename only — the quick form on each brand card on the home page. Every
 * other setting is carried over untouched. The slug (and so the brand's
 * URL and its connected accounts) deliberately stays the same: see
 * UpdateBrandInput's doc comment.
 */
export async function renameBrand(formData: FormData) {
  const brandId = String(formData.get('brandId') ?? '');
  const name = String(formData.get('name') ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!brandId) redirect(`/?error=${encodeURIComponent('Missing brand id')}`);
  if (!name) redirect(`/?error=${encodeURIComponent('A brand needs a name')}`);

  const brand = await brandService.getById(brandId);
  await assertOwnsBrand(brand, 'setup');
  await brandService.update(brandId, {
    name,
    niche: brand.niche,
    audience: brand.audience as Audience,
    renderStyle: brand.renderStyle ?? undefined,
    useAiBackground: brand.useAiBackground,
    driveFolderId: brand.driveFolderId ?? undefined,
    enabledPlatforms: JSON.parse(brand.enabledPlatforms),
  });
  revalidatePath('/');
  revalidatePath(`/brands/${brand.slug}`);
}

/**
 * Saves the order of one dashboard column after the owner drags a brand
 * card. Called from the page with the column's brand ids in their new
 * order; every id must be one of this business's own brands, or nothing is
 * saved. Returns a short message on a refusal instead of leaving the page.
 */
export async function reorderBrands(brandIds: string[]): Promise<{ ok: true } | { ok: false; error: string }> {
  const refused = await refusal('setup');
  if (refused) return { ok: false, error: refused };
  const accountId = await resolveRequestAccountId();
  const owned = await prisma.brand.findMany({ where: { accountId }, select: { id: true } });
  const plan = brandOrderUpdates(
    owned.map((brand) => brand.id),
    Array.isArray(brandIds) ? brandIds : [],
  );
  if ('error' in plan) return { ok: false, error: plan.error };
  await prisma.$transaction(
    plan.updates.map((entry) =>
      prisma.brand.updateMany({ where: { id: entry.id, accountId }, data: { sortOrder: entry.sortOrder } }),
    ),
  );
  revalidatePath('/');
  return { ok: true };
}

/**
 * Deletes a brand: best-effort revokes its upstream Composio connections,
 * then removes the brand and everything that belongs to it in every table,
 * and its stored files (AccountErasureService). Nothing in the brand's
 * Google Drive is touched. Irreversible, so the form requires typing the
 * brand's slug back to confirm before this runs.
 */
export async function deleteBrand(formData: FormData) {
  const brandId = String(formData.get('brandId') ?? '');
  const confirmSlug = String(formData.get('confirmSlug') ?? '').trim();
  if (!brandId) redirect(`/?error=${encodeURIComponent('Missing brand id')}`);

  const brand = await prisma.brand.findUnique({ where: { id: brandId } });
  if (!brand) redirect(`/?error=${encodeURIComponent('Brand not found')}`);
  await assertOwnsBrand(brand!, 'own');
  if (confirmSlug !== brand!.slug) {
    redirect(`/?error=${encodeURIComponent(`Type "${brand!.slug}" exactly to confirm deleting "${brand!.name}"`)}`);
  }

  if (socialConnectionService.isConfigured) {
    for (const platform of CONNECTABLE_PLATFORMS) {
      await socialConnectionService.disconnect(brandId, platform).catch(() => undefined);
    }
  }

  await brandService.delete(brandId);
  // The brand's stored files (and any sign-in the step above could not end)
  // are removed now where there is time; the hourly clean-up does the rest.
  await accountErasureService.processPending(10_000).catch(() => undefined);
  revalidatePath('/');
  // Back to the brand list: when this runs from the brand's own page, that
  // page no longer exists.
  redirect('/');
}

/**
 * Saves a change made in the Drive folder picker (DriveFolderBrowser)
 * without the full "Edit this brand" form. `mode` says what the button was:
 *  - "use"    — use only this folder (replaces the folders in use);
 *  - "add"    — use this folder as well (a brand can use several);
 *  - "remove" — stop using this one folder;
 *  - "clear"  — stop using Drive.
 * Only the brand's folder fields change — nothing in the user's Drive is
 * touched, moved or removed.
 */
export async function setDriveFolder(formData: FormData) {
  const brandId = String(formData.get('brandId') ?? '');
  const folderId = String(formData.get('driveFolderId') ?? '').trim();
  const folderName = String(formData.get('folderName') ?? '').trim();
  const asked = String(formData.get('mode') ?? '');
  // An empty folder from the old single-folder form meant "stop using Drive".
  const mode = (['use', 'add', 'remove', 'clear'] as const).find((m) => m === asked) ?? (folderId ? 'use' : 'clear');
  if (!brandId) redirect(`/?error=${encodeURIComponent('Missing brand id')}`);

  const brand = await brandService.getById(brandId);
  await assertOwnsBrand(brand, 'setup');
  if (formData.get('list') === 'priority') return savePriorityFolder(brand, mode, { id: folderId, name: folderName });
  if (folderId === 'root' && mode === 'use' && parseExtraDriveFolders(brand.priorityDriveFolders).length > 0) {
    redirect(`/brands/${brand.slug}?error=${encodeURIComponent('Remove the priority folders first, then pick the whole of My Drive.')}#studio`);
  }
  const current = brandDriveFolders(brand);
  const changed = changeDriveFolders(current, { mode, folder: folderId ? { id: folderId, name: folderName } : undefined });
  if ('error' in changed) {
    redirect(`/brands/${brand.slug}?error=${encodeURIComponent(changed.error)}#setup`);
  }
  const folders = (changed as { folders: typeof current }).folders;
  await brandService.setDriveFolders(brandId, folders);
  revalidatePath(`/brands/${brand.slug}`);
  const label = folderName || 'that folder';
  const message =
    folders.length === 0
      ? 'Drive folder cleared.'
      : mode === 'add'
        ? `Added "${label}". This brand now pulls from ${folders.length} folders.`
        : mode === 'remove'
          ? `Stopped using "${label}". Nothing in your Drive was changed.${folders.length > 1 ? ` Still pulling from ${folders.length} folders.` : ''}`
          : `Now pulling from "${label}".`;
  redirect(`/brands/${brand.slug}?notice=${encodeURIComponent(message)}`);
}

/** The same picker, for the brand's priority folders: their videos are loaded before any general one. */
async function savePriorityFolder(
  brand: { id: string; slug: string; contentMode: string; driveFolderId: string | null; priorityDriveFolders: string },
  mode: string,
  folder: { id: string; name: string },
): Promise<never> {
  const back = (kind: 'error' | 'notice', text: string): never => redirect(`/brands/${brand.slug}?${kind}=${encodeURIComponent(text)}#studio`);
  if (brand.contentMode !== 'DRIVE_LIBRARY') return back('error', 'Priority folders are for Human Studio brands.');
  if (!brand.driveFolderId || brand.driveFolderId === 'root') return back('error', 'Pick a general folder first (not the whole of My Drive), then add a priority one.');
  const changed = changePriorityFolders(parseExtraDriveFolders(brand.priorityDriveFolders), { mode: mode === 'remove' ? 'remove' : 'add', folder });
  if ('error' in changed) return back('error', changed.error);
  await brandService.setPriorityDriveFolders(brand.id, changed.folders);
  revalidatePath(`/brands/${brand.slug}`);
  const label = folder.name || 'that folder';
  return back(
    'notice',
    mode === 'remove'
      ? `"${label}" is no longer a priority folder. Nothing in your Drive was changed.`
      : `"${label}" is now a priority folder. Its videos go first, before the general ones.`,
  );
}

/**
 * Auto Post ingestion is capped per manual sync so one click can't run
 * long enough to hit the route's time budget.
 */
const MAX_AUTO_POST_INGEST_PER_SYNC = 2;

/**
 * How long one "Pull from Drive" click keeps starting new Human Studio
 * clips. Each takes 30–60 seconds and one already under way is allowed to
 * finish, so this sits well inside the brand page's 180-second ceiling.
 */
const MANUAL_PULL_BUDGET_MS = 100_000;

/**
 * Manual "pull from Drive now" — the only other path that queues Drive
 * clips is the hourly drive-sync cron (apps/web/app/api/cron/drive-sync),
 * which can leave someone who just connected Drive and picked a folder
 * waiting up to an hour before anything shows up. Same syncDriveQueue call
 * the cron makes, just triggered on demand — and for a DRIVE_LIBRARY brand
 * (see schema.prisma), goes one step further and actually turns each new
 * clip into a ready-for-approval content item (caption written, no
 * brainstorm/script/render needed — the clip itself is the content).
 */
export async function syncDriveNow(formData: FormData) {
  const brandId = String(formData.get('brandId') ?? '');
  if (!brandId) redirect(`/?error=${encodeURIComponent('Missing brand id')}`);

  const brand = await brandService.getById(brandId);
  // On an Auto Post brand pulling a clip also posts it, so it takes the right to approve.
  await assertOwnsBrand(brand, brand.contentMode === 'DRIVE_AUTO_POST' ? 'approve' : 'edit');
  if (!brand.driveFolderId) {
    redirect(`/brands/${brand.slug}?error=${encodeURIComponent('Pick a Drive folder in Setup first, then pull.')}`);
  }

  const connected = socialConnectionService.isConfigured
    ? await socialConnectionService.getConnectedAccount(brandId, 'GOOGLE_DRIVE')
    : null;
  if (!connected) {
    redirect(`/brands/${brand.slug}?error=${encodeURIComponent('Connect Google Drive first, then sync.')}`);
  }

  // Human Studio: the shared routine keeps to the owner's cap — never more
  // than 20 clips waiting for approval per brand, never more than 20 loaded
  // by one pull — and stops starting new clips once the time budget is
  // used, leaving the rest queued for the next pull or the hourly check.
  if (brand.contentMode === 'DRIVE_LIBRARY') {
    let result;
    try {
      result = await topUpDriveLibrary(brand, { budgetMs: MANUAL_PULL_BUDGET_MS });
    } catch (err) {
      redirect(`/brands/${brand.slug}?error=${encodeURIComponent(err instanceof Error ? err.message : String(err))}`);
    }
    const { loaded, setAside, waiting, full } = result!;
    const stillQueued = await prisma.driveSourceClip.count({ where: { brandId: brand.id, status: 'QUEUED' } });
    const plural = (n: number) => `${n} video${n === 1 ? '' : 's'}`;
    // A big Drive is searched a part at a time (drive-deep-scan.ts): "nothing found" may only mean "not reached yet".
    const scan = await driveScanProgress(brand.id).catch(() => null);
    const stillSearching = !!scan && !scan.finished;
    // Clips the niche check kept out of the queue this pull (drive-library-ingest.service.ts).
    const asideNote = setAside > 0 ? ` ${plural(setAside)} set aside as not on topic — see "Not on topic" in the Studio section.` : '';
    const message =
      loaded > 0
        ? `Loaded ${plural(loaded)} from Drive — ${waiting} of ${DRIVE_PULL_LIMIT} now waiting for you.${
            !full && stillQueued > 0 ? ` ${plural(stillQueued)} more queued; pull again, or they load on the hourly check.` : ''
          }${asideNote}`
        : full
          ? `You already have ${waiting} waiting — the limit is ${DRIVE_PULL_LIMIT} per brand. Approve or reject some and more will load.`
          : setAside > 0
            ? `Nothing loaded this time.${asideNote}${stillQueued > 0 ? ' Pull again to check more.' : ''}`
            : stillQueued > 0
              ? `Found ${plural(stillQueued)} — still processing, check back in a moment.`
              : stillSearching
                ? 'Nothing new to load yet. The search through the folders inside your main folder is still going — it carries on by itself every hour, or pull again in a minute.'
                : 'No new videos found in that Drive folder or the folders inside it (already loaded, or none there yet).';
    revalidatePath('/');
    redirect(`/brands/${brand.slug}?notice=${encodeURIComponent(message)}#review`);
  }

  const added = await syncDriveQueue(
    { id: brand.id, slug: brand.slug, driveFolderId: brand.driveFolderId! },
    connected!.composioConnectedAccountId,
  );

  if (brand.contentMode !== 'DRIVE_AUTO_POST') {
    redirect(
      `/brands/${brand.slug}?notice=${encodeURIComponent(
        added > 0
          ? `Found ${added} new video${added === 1 ? '' : 's'} in your Drive folder — queued for rendering.`
          : 'No new videos found in that Drive folder (already queued, or none there yet).',
      )}`,
    );
  }

  if (brand.autoPostPaused) {
    redirect(
      `/brands/${brand.slug}?notice=${encodeURIComponent(
        `Found ${added} new video${added === 1 ? '' : 's'} — Auto Post is paused for this brand, so nothing was ingested. Resume it in Studio first.`,
      )}`,
    );
  }

  const { driveAutoPost } = await buildAgentPipelineForBrand(brandArgs(brand));

  let ingested = 0;
  try {
    for (let i = 0; i < MAX_AUTO_POST_INGEST_PER_SYNC; i++) {
      const item = await driveAutoPost.ingestNext();
      if (!item) break;
      ingested++;
    }
  } catch (err) {
    redirect(`/brands/${brand.slug}?error=${encodeURIComponent(err instanceof Error ? err.message : String(err))}`);
  }

  revalidatePath('/');
  redirect(
    `/brands/${brand.slug}?notice=${encodeURIComponent(
      ingested > 0
        ? `${ingested} new video${ingested === 1 ? '' : 's'} captioned and posted automatically — see History.`
        : added > 0
          ? `Found ${added} new video${added === 1 ? '' : 's'} — still processing, check back in a moment.`
          : 'No new videos found in that Drive folder (already processed, or none there yet).',
    )}`,
  );
}

/** Per-brand kill switch for DRIVE_AUTO_POST brands — the one control the operator has over a mode that otherwise posts with no human review at all. */
export async function toggleAutoPostPaused(formData: FormData) {
  const brandId = String(formData.get('brandId') ?? '');
  if (!brandId) redirect(`/?error=${encodeURIComponent('Missing brand id')}`);

  const brand = await brandService.getById(brandId);
  await assertOwnsBrand(brand, 'approve');
  await prisma.brand.update({ where: { id: brandId }, data: { autoPostPaused: !brand.autoPostPaused } });

  revalidatePath(`/brands/${brand.slug}`);
  redirect(
    `/brands/${brand.slug}?notice=${encodeURIComponent(
      brand.autoPostPaused ? 'Auto Post resumed for this brand.' : 'Auto Post paused for this brand — nothing will post until you resume it.',
    )}`,
  );
}

/**
 * Lets the operator type their own on-screen hook wording, pick a music
 * mood (or none), and trim to a start/end range, then re-renders from the
 * pristine original clip (ContentItem.rawAssetPath) — never from the
 * already-polished assetPath, which would stack a second music bed/hook line
 * (and a second trim) on top of the first one. Drive Library pending items
 * only; items ingested before rawAssetPath existed have nothing to
 * regenerate from.
 *
 * musicStyle: "" = no music, "__default__" = brand's own renderStyle (the
 * original behavior), or one of SKILL_PACKS' renderStyle slugs to pick a
 * specific mood regardless of the brand's own style — see brand-engine.tsx.
 */
export async function regenerateDriveClip(formData: FormData) {
  const id = String(formData.get('id') ?? '');
  const hookOverlay = String(formData.get('hookOverlay') ?? '').trim();
  const musicStyle = String(formData.get('musicStyle') ?? '');
  const addMusic = musicStyle !== '';
  const trimStartSeconds = numberOrUndefined(formData.get('trimStart'));
  const trimEndSeconds = numberOrUndefined(formData.get('trimEnd'));
  if (!id || !hookOverlay) redirect(`/?error=${encodeURIComponent('On-screen hook text is required')}`);

  const contentItem = await prisma.contentItem.findUnique({ where: { id } });
  if (!contentItem) redirect(`/?error=${encodeURIComponent(`No content item "${id}"`)}`);

  const brand = await brandService.getById(contentItem!.brandId);
  await assertOwnsBrand(brand, 'edit');
  // What goes out must be what was approved, so a decided video can no longer be changed.
  if (contentItem!.status !== 'PENDING_APPROVAL') {
    redirect(`/brands/${brand.slug}?error=${encodeURIComponent('Only a video that is still waiting for approval can be changed.')}#review`);
  }
  if (!contentItem!.rawAssetPath) {
    redirect(
      `/brands/${brand.slug}?error=${encodeURIComponent(
        'This clip was ingested before "Regenerate" existed, so there’s no original to re-render from. Re-sync it from Drive to get a regenerate-able copy.',
      )}`,
    );
  }

  try {
    const rawResponse = await fetch(contentItem!.rawAssetPath!);
    if (!rawResponse.ok) throw new Error(`Could not fetch the original clip (HTTP ${rawResponse.status})`);
    const rawBytes = Buffer.from(await rawResponse.arrayBuffer());

    const renderStyle = musicStyle === '__default__' || musicStyle === '' ? brand.renderStyle : musicStyle;
    const { bytes: polishedBytes, musicAdded } = await polishDriveClip(
      rawBytes,
      renderStyle,
      hookOverlay,
      addMusic,
      { startSeconds: trimStartSeconds, endSeconds: trimEndSeconds },
    );
    const assetPath = await uploadDriveLibraryClip(brand.slug, `${id}-regen-${Date.now()}`, polishedBytes);

    const { contentRepo } = await buildAgentPipelineForBrand(brandArgs(brand));
    await contentRepo.setStatus(id, contentItem!.status as ContentStatus, { assetPath, hookOverlay, musicAdded });
    const trimNote =
      trimStartSeconds || trimEndSeconds
        ? ` · trimmed to ${trimStartSeconds ?? 0}s–${trimEndSeconds ?? 'end'}`
        : '';
    await learnWording(contentItem!, { hook: hookOverlay });
    await logActivity(
      id,
      'Video Editor',
      'Regenerated from the original with your wording',
      (musicAdded ? 'burned in the new hook text and mixed in music' : 'burned in the new hook text (no music)') + trimNote,
    );
  } catch (err) {
    redirect(`/brands/${brand.slug}?error=${encodeURIComponent(err instanceof Error ? err.message : String(err))}`);
  }

  revalidatePath(`/brands/${brand.slug}`);
  redirect(`/brands/${brand.slug}?notice=${encodeURIComponent('Regenerated with your wording — check the preview before you approve.')}`);
}

/**
 * Second half of "Upload edited clip" (Human Studio → Edit in Studio): the
 * browser has already put the exported file straight into Blob storage
 * (api/drive-library/upload/route.ts — a real export is too big for a
 * server action's own request body), so this just swaps the pending
 * item's assetPath to that URL. Takes plain args, not FormData — called
 * directly from the client component after its upload() call resolves,
 * not from a <form>.
 */
export async function attachEditedDriveClip(id: string, assetPath: string): Promise<{ error?: string }> {
  const refused = await refusal('edit');
  if (refused) return { error: refused };
  if (!id || !assetPath) return { error: 'Missing content item or uploaded file' };

  const contentItem = await prisma.contentItem.findUnique({ where: { id } });
  if (!contentItem) return { error: `No content item "${id}"` };

  const brand = await brandService.getById(contentItem.brandId);
  const requestAccountId = await resolveRequestAccountId();
  if (brand.accountId !== requestAccountId) return { error: 'Brand not found' };

  // Same rule as saveClipEdit: once a clip is approved or scheduled, what
  // goes out must be what was approved — its video can no longer be swapped.
  if (contentItem.status !== 'PENDING_APPROVAL') {
    return { error: 'Only clips that are still waiting for approval can be replaced.' };
  }
  // The publishers later fetch this address from the server, so it may only
  // ever be a file in this app's own storage — never an arbitrary address
  // or a path on the server.
  if (!isOwnBlobUrl(assetPath)) return { error: 'That upload could not be verified — please try uploading again.' };

  const { contentRepo } = await buildAgentPipelineForBrand(brandArgs(brand));
  await contentRepo.setStatus(id, contentItem.status as ContentStatus, { assetPath });
  await logActivity(id, 'Video Editor', 'Replaced with a manually edited export', 'Uploaded from FreeCut (Human Studio editor)');

  revalidatePath(`/brands/${brand.slug}`);
  return {};
}

/** Where this app's own Blob store serves public files from — the only host a music track may live on (see registerMusicTrack). */
const BLOB_HOST_SUFFIX = '.public.blob.vercel-storage.com';

/** True only for an https file in this app's own Blob store. */
function isOwnBlobUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    return url.protocol === 'https:' && url.hostname.endsWith(BLOB_HOST_SUFFIX);
  } catch {
    return false;
  }
}

/** True only for a file inside the given account's own music/<accountId>/ folder in this app's Blob store. */
/** True only for a file inside the given account's own <folder>/<accountId>/ folder in this app's Blob store. */
function isOwnUploadUrl(rawUrl: string, folder: 'cover-uploads' | 'overlays', accountId: string): boolean {
  try {
    const url = new URL(rawUrl);
    return (
      url.protocol === 'https:' &&
      url.hostname.endsWith(BLOB_HOST_SUFFIX) &&
      decodeURIComponent(url.pathname).startsWith(`/${folder}/${accountId}/`)
    );
  } catch {
    return false;
  }
}

function describeParts(edit: ClipEdit): string | null {
  if (!edit.cuts.length) return null;
  const end = edit.trimEnd ?? Number.POSITIVE_INFINITY;
  const removed = edit.cuts.filter((cut) => cut.end > edit.trimStart && cut.start < end);
  if (!removed.length) return null;
  return `${removed.length} part${removed.length === 1 ? '' : 's'} deleted (${removed
    .map((cut) => `${cut.start.toFixed(1)}\u2013${cut.end.toFixed(1)}s`)
    .join(', ')})`;
}

function describeColor(edit: ClipEdit): string | null {
  const values = [edit.brightness, edit.contrast, edit.saturation, edit.warmth, edit.sharpen];
  if (values.every((v) => Math.abs(v) < 0.005)) return null;
  const named = edit.look !== 'none' && edit.look !== 'custom' ? `"${edit.look}" colour look` : 'colour adjusted';
  return named;
}

/**
 * "AI touch up" in the clip editor's Colour tool: looks at the light and
 * colour of the clip (a few small frames, read straight from storage — the
 * clip isn't downloaded in full) and suggests gentle slider settings. Free:
 * it measures the picture itself, no paid AI service is called. Nothing is
 * saved — the editor just moves its sliders; the owner still presses Save.
 */
export async function suggestClipTouchUp(
  id: string,
): Promise<{ color?: { brightness: number; contrast: number; saturation: number; warmth: number; sharpen: number }; notes?: string[]; error?: string }> {
  const refused = await refusal('edit');
  if (refused) return { error: refused };
  if (!id) return { error: 'Missing clip' };
  const contentItem = await prisma.contentItem.findUnique({ where: { id }, select: { brandId: true, rawAssetPath: true, editorState: true } });
  if (!contentItem) return { error: 'Clip not found' };
  const brand = await brandService.getById(contentItem.brandId);
  if (brand.accountId !== (await resolveRequestAccountId())) return { error: 'Brand not found' };
  const source = contentItem.rawAssetPath;
  // Only this app's own stored files are handed to the video tool (or any
  // address when running locally without Blob storage).
  if (!source || (process.env.VERCEL && !isOwnBlobUrl(source))) return { error: 'This clip has no original footage saved to look at.' };
  try {
    const start = parseClipEdit(contentItem.editorState, '').trimStart;
    const suggestion = await analyzeClipColor(await resolveFfmpegPath(), source, start);
    return { color: suggestion.color, notes: suggestion.notes };
  } catch (err) {
    console.error('[suggestClipTouchUp] failed', err);
    return { error: 'Could not look at the clip just now — try again.' };
  }
}

function isOwnMusicUrl(rawUrl: string, accountId: string): boolean {
  try {
    const url = new URL(rawUrl);
    return (
      url.protocol === 'https:' &&
      url.hostname.endsWith(BLOB_HOST_SUFFIX) &&
      decodeURIComponent(url.pathname).startsWith(`/music/${accountId}/`)
    );
  } catch {
    return false;
  }
}

/**
 * The requesting account's music library for the clip editor, newest first,
 * plus the Blob folder the browser must upload new songs into
 * (api/music/upload only issues a token for that exact prefix).
 */
export async function listMusicTracks(): Promise<{
  tracks: MusicTrackView[];
  uploadPrefix: string;
  coverUploadPrefix: string;
  overlayUploadPrefix: string;
}> {
  const accountId = await resolveRequestAccountId();
  const tracks = await prisma.musicTrack.findMany({
    where: { accountId },
    orderBy: { createdAt: 'desc' },
    select: { id: true, name: true, url: true },
  });
  return {
    tracks,
    uploadPrefix: `music/${accountId}`,
    coverUploadPrefix: `cover-uploads/${accountId}`,
    overlayUploadPrefix: `overlays/${accountId}`,
  };
}

/**
 * Second half of "Upload a song": the browser already put the file in Blob
 * storage, this records it in the account's library. The URL is checked,
 * not trusted — the render step later fetches it from the server, so it
 * must be a file in this account's own music folder and nothing else.
 */
export async function registerMusicTrack(name: string, url: string): Promise<{ track?: MusicTrackView; error?: string }> {
  const refused = await refusal('edit');
  if (refused) return { error: refused };
  const accountId = await resolveRequestAccountId();
  if (!isOwnMusicUrl(url, accountId)) return { error: 'That upload could not be verified — please try uploading again.' };

  const cleanName = name.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Untitled track';
  const track = await prisma.musicTrack.create({
    data: { accountId, name: cleanName, url },
    select: { id: true, name: true, url: true },
  });
  return { track };
}

/** Removes a track from the account's library (and its file). Clips already rendered with it are untouched — the music is baked into their video. */
export async function deleteMusicTrack(id: string): Promise<{ error?: string }> {
  const refused = await refusal('edit');
  if (refused) return { error: refused };
  const accountId = await resolveRequestAccountId();
  const track = await prisma.musicTrack.findFirst({ where: { id, accountId } });
  if (!track) return { error: 'Track not found' };

  await prisma.musicTrack.delete({ where: { id: track.id } });
  try {
    const { del } = await import('@vercel/blob');
    await del(track.url);
  } catch (err) {
    // The library entry is already gone, which is what the person asked
    // for; a leftover file is storage clutter, not a reason to fail.
    console.error('[deleteMusicTrack] could not delete the blob', err);
  }
  return {};
}

/**
 * Save from the in-page clip editor (clip-editor.tsx): re-renders the
 * pending item from its pristine original (rawAssetPath — never the
 * already-polished assetPath, same rule as regenerateDriveClip) with the
 * editor's trim, text and — if one was picked — a real music track from the
 * account's own library, at the volumes the person set.
 *
 * Only ever touches a PENDING_APPROVAL item and never changes its status:
 * this produces the file the human then approves (or doesn't) with the
 * normal approval form. An item that's already approved can't be edited
 * here — that would swap the video out from under a decision already made.
 *
 * Unlike ingestion's best-effort polish, this is strict: if the render
 * fails, the item is left exactly as it was and the error is returned, so
 * "Saved" always means the preview really has the chosen music and text.
 */
export async function saveClipEdit(id: string, input: ClipEdit): Promise<{ error?: string }> {
  const refused = await refusal('edit');
  if (refused) return { error: refused };
  if (!id) return { error: 'Missing content item' };
  const edit = sanitizeClipEdit(input);

  const contentItem = await prisma.contentItem.findUnique({ where: { id } });
  if (!contentItem) return { error: 'This clip no longer exists.' };

  const brand = await brandService.getById(contentItem.brandId);
  const requestAccountId = await resolveRequestAccountId();
  if (brand.accountId !== requestAccountId) return { error: 'Brand not found' };
  if (contentItem.status !== 'PENDING_APPROVAL') {
    return { error: 'Only clips that are still waiting for approval can be edited.' };
  }
  if (!contentItem.rawAssetPath) {
    return { error: 'This clip has no original footage saved to edit from. Re-sync it from Drive first.' };
  }

  try {
    let music: { bytes: Buffer; extension: string; volume: number; startSeconds: number } | undefined;
    let trackName: string | null = null;
    if (edit.musicTrackId) {
      // Scoped by account in the query itself — a track id from another
      // business's library simply isn't found.
      const track = await prisma.musicTrack.findFirst({ where: { id: edit.musicTrackId, accountId: requestAccountId } });
      if (!track) return { error: 'That song is no longer in your library — pick another one.' };
      if (!isOwnMusicUrl(track.url, requestAccountId)) return { error: 'That song\u2019s file could not be verified.' };
      const musicResponse = await fetch(track.url);
      if (!musicResponse.ok) throw new Error(`Could not load the song (HTTP ${musicResponse.status})`);
      music = {
        bytes: Buffer.from(await musicResponse.arrayBuffer()),
        extension: new URL(track.url).pathname.split('.').pop() ?? 'mp3',
        volume: edit.musicVolume,
        startSeconds: edit.musicStart,
      };
      trackName = track.name;
    }

    let overlay: OverlayPlacementInput | undefined;
    if (edit.overlayUrl && edit.overlayKind) {
      if (!isOwnUploadUrl(edit.overlayUrl, 'overlays', requestAccountId)) {
        return { error: 'The overlay file could not be verified \u2014 please add it again.' };
      }
      const overlayResponse = await fetch(edit.overlayUrl);
      if (!overlayResponse.ok) throw new Error(`Could not load the overlay (HTTP ${overlayResponse.status})`);
      overlay = {
        bytes: Buffer.from(await overlayResponse.arrayBuffer()),
        extension: new URL(edit.overlayUrl).pathname.split('.').pop() ?? (edit.overlayKind === 'image' ? 'png' : 'mp4'),
        kind: edit.overlayKind,
        x: edit.overlayX,
        y: edit.overlayY,
        width: edit.overlayWidth,
        start: edit.overlayStart,
        end: edit.overlayEnd,
      };
    }

    const rawResponse = await fetch(contentItem.rawAssetPath);
    if (!rawResponse.ok) throw new Error(`Could not load the original clip (HTTP ${rawResponse.status})`);
    const rawBytes = Buffer.from(await rawResponse.arrayBuffer());

    const { bytes: editedBytes, musicAdded } = await polishDriveClip(
      rawBytes,
      brand.renderStyle,
      edit.text,
      false,
      { startSeconds: edit.trimStart, endSeconds: edit.trimEnd ?? undefined },
      {
        strict: true,
        maxSeconds: MAX_CLIP_SECONDS,
        music,
        originalVolume: edit.originalVolume,
        text: { position: edit.textPosition, size: edit.textSize, wholeClip: edit.textWholeClip },
        framing: {
          frame: edit.frame,
          zoom: edit.zoom,
          offsetX: edit.offsetX,
          offsetY: edit.offsetY,
          background: edit.background,
        },
        color: { brightness: edit.brightness, contrast: edit.contrast, saturation: edit.saturation, warmth: edit.warmth, sharpen: edit.sharpen },
        cuts: edit.cuts,
        overlay,
      },
    );
    const assetPath = await uploadDriveLibraryClip(brand.slug, `${id}-edit-${Date.now()}`, editedBytes);

    // Cover photo: a moment from the finished video (so it matches what is
    // posted — size, colour and text), or the owner's uploaded picture.
    // A cover that can't be made never fails the save; the video is what matters.
    let coverPath: string | null = null;
    let coverNote: string | null = null;
    if (edit.coverMode !== 'none') {
      try {
        const ffmpegPath = await resolveFfmpegPath();
        let coverBytes: Buffer;
        if (edit.coverMode === 'frame') {
          coverBytes = await coverFromVideo(ffmpegPath, editedBytes, finishedTime(edit.coverTime, edit.trimStart, edit.cuts));
        } else {
          if (!edit.coverUploadUrl || !isOwnUploadUrl(edit.coverUploadUrl, 'cover-uploads', requestAccountId)) throw new Error('cover upload not verified');
          const pictureResponse = await fetch(edit.coverUploadUrl);
          if (!pictureResponse.ok) throw new Error(`HTTP ${pictureResponse.status}`);
          coverBytes = await coverFromImage(ffmpegPath, Buffer.from(await pictureResponse.arrayBuffer()));
        }
        coverPath = await uploadCoverPhoto(brand.slug, `${id}-cover-${Date.now()}`, coverBytes);
        coverNote = edit.coverMode === 'frame' ? `cover photo from ${edit.coverTime.toFixed(1)}s` : 'your own cover photo';
      } catch (err) {
        console.error('[saveClipEdit] cover photo failed', err);
        coverNote = 'the cover photo could not be made, so each platform will pick its own';
      }
    }

    const saved: ClipEdit = { ...edit, musicTrackName: trackName };
    const { contentRepo } = await buildAgentPipelineForBrand(brandArgs(brand));
    await contentRepo.setStatus(id, 'PENDING_APPROVAL', {
      assetPath,
      hookOverlay: edit.text || null,
      musicAdded,
      editorState: JSON.stringify(saved),
      coverPath,
    });

    const detail = [
      trackName ? `music: "${trackName}" at ${Math.round(edit.musicVolume * 100)}%` : 'no added music',
      edit.originalVolume === 0 ? 'original sound muted' : `original sound at ${Math.round(edit.originalVolume * 100)}%`,
      edit.text ? `text at the ${edit.textPosition}${edit.textWholeClip ? ' for the whole clip' : ''}` : 'no on-screen text',
      edit.trimStart > 0 || edit.trimEnd != null ? `trimmed to ${edit.trimStart}s\u2013${edit.trimEnd ?? 'end'}${edit.trimEnd == null ? '' : 's'}` : null,
      describeParts(edit),
      describeFraming(edit),
      describeColor(edit),
      overlay ? `${overlay.kind === 'image' ? 'photo' : 'video'} on top` : null,
      coverNote,
    ]
      .filter(Boolean)
      .join(' \u00b7 ');
    await learnWording(contentItem, { hook: edit.text });
    await logActivity(id, 'Video Editor', 'Edited by hand in the clip editor', detail);
  } catch (err) {
    console.error('[saveClipEdit] render failed', err);
    return {
      error: `The video couldn\u2019t be rendered, so nothing was changed. ${
        err instanceof Error && /timed out|ETIMEDOUT|SIGTERM/i.test(err.message)
          ? `It took too long \u2014 try a shorter trim (the limit is ${MAX_CLIP_SECONDS}s).`
          : 'Please try again; if a song was just uploaded, it may be a format that can\u2019t be read.'
      }`,
    };
  }

  // No revalidatePath here on purpose: the editor reloads the page itself
  // once this returns, and refreshing the (large) brand page inside this
  // same request made a long save run past the time limit after the video
  // was already saved — the phone then showed "Saving didn't finish" for a
  // save that had worked.
  return {};
}

/** One line for the activity log about the Frame tool, or null when it wasn't used. */
function describeFraming(edit: ClipEdit): string | null {
  if (edit.frame === 'original' && edit.zoom === 1 && edit.offsetX === 0 && edit.offsetY === 0) return null;
  const shape =
    edit.frame === 'original' ? 'as filmed' : edit.frame === '9:16' ? 'Story size (9:16)' : edit.frame === '4:5' ? 'Post size (4:5)' : 'Square (1:1)';
  const moved = edit.offsetX !== 0 || edit.offsetY !== 0 ? ', moved off centre' : '';
  return `${shape} at ${Math.round(edit.zoom * 100)}% zoom${moved}`;
}

/**
 * Asked by the editor when the reply to saveClipEdit never arrived (phone
 * locked, connection dropped, or the request ran long): has that save
 * actually landed? True when this clip's stored edit matches what was sent
 * and it was saved by hand in the last 10 minutes. Same ownership check as
 * saveClipEdit.
 */
export async function checkClipEditLanded(id: string, input: ClipEdit): Promise<{ landed: boolean }> {
  if (!id) return { landed: false };
  const contentItem = await prisma.contentItem.findUnique({ where: { id }, select: { brandId: true, editorState: true } });
  if (!contentItem) return { landed: false };
  const brand = await brandService.getById(contentItem.brandId);
  if (brand.accountId !== (await resolveRequestAccountId())) return { landed: false };

  const strip = (edit: ClipEdit) => JSON.stringify({ ...edit, musicTrackName: null });
  const sent = sanitizeClipEdit(input);
  const stored = parseClipEdit(contentItem.editorState, '');
  if (!contentItem.editorState || strip(stored) !== strip(sent)) return { landed: false };

  const recent = await prisma.activityLogEntry.findFirst({
    where: {
      contentItemId: id,
      role: 'Video Editor',
      action: 'Edited by hand in the clip editor',
      createdAt: { gte: new Date(Date.now() - 10 * 60 * 1000) },
    },
    select: { id: true },
  });
  return { landed: !!recent };
}

function numberOrUndefined(raw: FormDataEntryValue | null): number | undefined {
  const n = Number(raw);
  return raw && Number.isFinite(n) && n >= 0 ? n : undefined;
}

function splitLines(raw: FormDataEntryValue | null): string[] {
  return String(raw ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

/** Upserts a brand's moodboard — the only input the brainstorm step needs besides the brand itself. */
export async function saveMoodboard(formData: FormData) {
  const brandId = String(formData.get('brandId') ?? '');
  if (!brandId) redirect(`/?error=${encodeURIComponent('Missing brand id')}`);

  const toneNotes = String(formData.get('toneNotes') ?? '').trim() || undefined;
  const contentPillars = splitLines(formData.get('contentPillars'));
  const competitorLinks = splitLines(formData.get('competitorLinks'));
  const referenceImageUrls = splitLines(formData.get('referenceImageUrls'));

  await assertOwnsBrand(await brandService.getById(brandId), 'setup');
  await moodboardService.upsert(brandId, { toneNotes, contentPillars, competitorLinks, referenceImageUrls });
  revalidatePath('/');
}

/**
 * Turns AI-generated video clips on or off for one brand (AI Studio's
 * "AI generated video" card). Its own action rather than a field on the
 * settings form, so saving unrelated settings can never flip a switch
 * that spends money. Turning it on is refused until the service key is
 * configured — otherwise the switch would say "on" and do nothing.
 */
export async function setAiVideo(formData: FormData) {
  const brandId = String(formData.get('brandId') ?? '');
  const enable = formData.get('enable') === 'true';
  const brand = await brandService.getById(brandId);
  await assertOwnsBrand(brand, 'setup');
  if (enable && !isAiVideoConfigured()) {
    redirect(`/brands/${brand.slug}?error=${encodeURIComponent('AI video is not set up yet — no video service key (Higgsfield or MuAPI) has been added to this site.')}#studio`);
  }
  await prisma.brand.update({ where: { id: brand.id }, data: { useAiVideo: enable } });
  revalidatePath('/');
  redirect(
    `/brands/${brand.slug}?notice=${encodeURIComponent(
      enable ? 'AI generated video is on for this brand. Each new video will use one paid AI clip.' : 'AI generated video is off for this brand.',
    )}#studio`,
  );
}

/**
 * One-click studio starting point: overwrites the brand's tone/content
 * pillars and its renderStyle (which the real ffmpeg renderer maps to a
 * matching accent color — see ffmpeg-video-renderer.ts) from a named skill
 * pack. Existing competitor links / reference images are preserved; this
 * is a starting point for the moodboard form below it, not a lock — any
 * field can still be hand-edited afterward.
 */
export async function applySkillPack(formData: FormData) {
  const brandId = String(formData.get('brandId') ?? '');
  const skillPackId = String(formData.get('skillPackId') ?? '');
  if (!brandId || !skillPackId) redirect(`/?error=${encodeURIComponent('Missing brand or skill pack')}`);

  const pack = SKILL_PACKS.find((p) => p.id === skillPackId);
  if (!pack) redirect(`/?error=${encodeURIComponent(`Unknown skill pack "${skillPackId}"`)}`);

  const brand = await brandService.getById(brandId);
  await assertOwnsBrand(brand, 'setup');
  const existing = await moodboardService.get(brandId);

  await moodboardService.upsert(brandId, {
    toneNotes: pack!.toneNotes,
    contentPillars: pack!.contentPillars,
    competitorLinks: existing ? (JSON.parse(existing.competitorLinks) as string[]) : [],
    referenceImageUrls: existing ? (JSON.parse(existing.referenceImageUrls) as string[]) : [],
  });

  await brandService.update(brandId, {
    name: brand.name,
    niche: brand.niche,
    audience: brand.audience as Audience,
    renderStyle: pack!.renderStyle,
    useAiBackground: brand.useAiBackground,
    driveFolderId: brand.driveFolderId,
    enabledPlatforms: JSON.parse(brand.enabledPlatforms) as Platform[],
  });

  revalidatePath('/');
}

/**
 * Runs the brand's moodboard through the AI brainstorm step and pushes
 * every idea straight to PENDING_APPROVAL — "less human, more AI, only
 * approvals": the dashboard shows the human only an Approve/Reject
 * decision for each one, never the brainstorming itself.
 */
export async function brainstormIdeas(formData: FormData) {
  const brandId = String(formData.get('brandId') ?? '');
  const count = Math.min(Math.max(Number(formData.get('count') ?? 3), 1), 10);
  if (!brandId) redirect(`/?error=${encodeURIComponent('Missing brand id')}`);

  const brand = await brandService.getById(brandId);
  await assertOwnsBrand(brand, 'edit');
  const moodboard = await moodboardService.get(brandId);
  const enabledPlatforms = JSON.parse(brand.enabledPlatforms) as MoodboardContext['enabledPlatforms'];

  const context: MoodboardContext = {
    niche: brand.niche,
    audience: brand.audience as MoodboardContext['audience'],
    enabledPlatforms,
    toneNotes: moodboard?.toneNotes ?? null,
    contentPillars: moodboard ? (JSON.parse(moodboard.contentPillars) as string[]) : [],
    competitorLinks: moodboard ? (JSON.parse(moodboard.competitorLinks) as string[]) : [],
  };

  const { pipeline } = await buildAgentPipelineForBrand(brandArgs(brand));
  try {
    await pipeline.brainstorm(context, count);
  } catch (err) {
    redirect(`/?error=${encodeURIComponent(err instanceof Error ? err.message : String(err))}`);
  }
  revalidatePath('/');
}

/** Mirrors the agent:create CLI exactly — intake, script, render, submit-for-approval. */
export async function createContent(formData: FormData) {
  const brandSlug = String(formData.get('brandSlug') ?? '');
  const topic = String(formData.get('topic') ?? '').trim();
  if (!brandSlug || !topic) {
    redirect(`/?error=${encodeURIComponent('Brand and topic are required')}`);
  }

  const brand = await brandService.getBySlug(brandSlug);
  await assertOwnsBrand(brand, 'edit');
  const enabledPlatforms: Platform[] = JSON.parse(brand.enabledPlatforms);
  const requestedPlatform = String(formData.get('platform') ?? '') as Platform;
  const platform = enabledPlatforms.includes(requestedPlatform) ? requestedPlatform : enabledPlatforms[0];
  if (!platform) {
    redirect(`/?error=${encodeURIComponent(`Brand "${brand.slug}" has no enabled platforms`)}`);
  }

  const { pipeline } = await buildAgentPipelineForBrand(brandArgs(brand));

  try {
    let item = await pipeline.intake(topic, platform);
    item = await pipeline.generateScript(item.id);
    item = await pipeline.render(item.id);
    await pipeline.submitForApproval(item.id);
  } catch (err) {
    redirect(`/?error=${encodeURIComponent(err instanceof Error ? err.message : String(err))}`);
  }

  revalidatePath('/');
}

/**
 * Human edits a pending item before deciding — topic/caption always save;
 * if the script text actually changed, the video is re-rendered from the
 * edited script (real TTS + captions + music again, still free) and the
 * item goes back through submitForApproval so it stays in the pending list.
 */
export async function editContent(formData: FormData) {
  const id = String(formData.get('id') ?? '');
  const topic = String(formData.get('topic') ?? '').trim();
  // The caption has its own box on the card now (saveCaption /
  // regenerateCaption); this form only touches it if it still sends one.
  const captionField = formData.get('caption');
  const scriptText = String(formData.get('scriptText') ?? '').trim();
  if (!id || !topic) redirect(`/?error=${encodeURIComponent('Topic is required')}`);

  const contentItem = await prisma.contentItem.findUnique({ where: { id } });
  if (!contentItem) redirect(`/?error=${encodeURIComponent(`No content item "${id}"`)}`);

  const brand = await brandService.getById(contentItem!.brandId);
  await assertOwnsBrand(brand, 'edit');
  // What goes out must be what was approved, so a decided video can no longer be changed.
  if (contentItem!.status !== 'PENDING_APPROVAL') {
    redirect(`/brands/${brand.slug}?error=${encodeURIComponent('Only a video that is still waiting for approval can be changed.')}#review`);
  }
  const { contentRepo, pipeline } = await buildAgentPipelineForBrand(brandArgs(brand));
  const scriptChanged = scriptText.length > 0 && scriptText !== (contentItem!.scriptText ?? '');

  try {
    await contentRepo.update(id, {
      topic,
      ...(captionField === null ? {} : { caption: String(captionField).trim().slice(0, MAX_CAPTION_CHARS) }),
      ...(scriptChanged ? { scriptText } : {}),
    });
    await learnWording(contentItem!, { title: topic, ...(captionField === null ? {} : { caption: String(captionField) }) });
    await logActivity(id, 'CEO', scriptChanged ? 'Edited the script by hand' : 'Edited the topic by hand', topic);
    if (scriptChanged) {
      await pipeline.render(id);
      await pipeline.submitForApproval(id);
    }
  } catch (err) {
    redirect(`/?error=${encodeURIComponent(err instanceof Error ? err.message : String(err))}`);
  }

  revalidatePath('/');
}

/**
 * A few stills from a Human Studio clip, so a rewritten caption does not
 * contradict what is on screen. Purely a nicety: any problem, or taking
 * longer than a quarter of a minute, simply means no frames.
 */
async function captionFrames(item: { rawAssetPath: string | null }): Promise<Buffer[]> {
  const url = item.rawAssetPath;
  if (!url || !/^https:\/\//.test(url)) return [];
  const work = (async () => {
    const response = await fetch(url, { signal: AbortSignal.timeout(12_000) });
    if (!response.ok) return [];
    if (Number(response.headers.get('content-length') ?? 0) > 80 * 1024 * 1024) return [];
    return extractPreviewFrames(Buffer.from(await response.arrayBuffer()));
  })().catch(() => [] as Buffer[]);
  return Promise.race([work, new Promise<Buffer[]>((resolve) => setTimeout(() => resolve([]), 15_000))]);
}

/**
 * Keeps wording a person changed on a waiting video, so the writers can learn
 * from it (agents/owner-voice.ts). `item` is the video as it was before the
 * save. Never fails a save; the style note is rewritten after the reply.
 */
async function learnWording(
  item: { id: string; brandId: string; topic: string; caption: string | null; hookOverlay: string | null; reachCheck: string | null },
  now: { title?: string; caption?: string; hook?: string },
): Promise<void> {
  const reach = parseReachCheck(item.reachCheck);
  const base = { brandId: item.brandId, contentItemId: item.id };
  const kept = await Promise.all([
    now.title === undefined ? false : recordOwnerEdit({ ...base, field: 'TITLE', before: item.topic, after: now.title }),
    now.caption === undefined ? false : recordOwnerEdit({ ...base, field: 'CAPTION', before: item.caption, after: now.caption, suggested: reach?.caption }),
    now.hook === undefined ? false : recordOwnerEdit({ ...base, field: 'HOOK', before: item.hookOverlay, after: now.hook, suggested: reach?.hookLine }),
  ]);
  if (kept.some(Boolean)) after(() => refreshOwnerVoice(item.brandId).then(() => undefined));
}

/** Loads a waiting item for one of the caption actions, enforcing brand ownership and that it is still awaiting approval. */
async function loadItemForCaption(id: string) {
  const contentItem = id ? await prisma.contentItem.findUnique({ where: { id } }) : null;
  if (!contentItem) redirect(`/?error=${encodeURIComponent('That video could not be found.')}`);
  const brand = await brandService.getById(contentItem!.brandId);
  await assertOwnsBrand(brand, 'edit');
  if (contentItem!.status !== 'PENDING_APPROVAL') {
    redirect(`/brands/${brand.slug}?error=${encodeURIComponent('The caption can only be changed while the video is waiting for your approval.')}#review`);
  }
  return { contentItem: contentItem!, brand };
}

/**
 * The "AI caption" box on a waiting video: the owner types what they want
 * the caption to say and the AI writes the finished caption from those
 * words (render/caption-rewriter.ts). Only the caption text changes — the
 * video is not touched, nothing is approved, nothing is posted.
 */
export async function regenerateCaption(formData: FormData) {
  const id = String(formData.get('id') ?? '');
  const notes = String(formData.get('notes') ?? '').replace(/\r\n?/g, '\n').trim().slice(0, MAX_CAPTION_NOTES_CHARS);
  const { contentItem, brand } = await loadItemForCaption(id);
  const back = `/brands/${brand.slug}`;
  if (!notes) redirect(`${back}?error=${encodeURIComponent('Type what you want the caption to say first.')}#item-${id}`);

  let failure: string | null = null;
  try {
    const [moodboard, previewFrames, voice, guide] = await Promise.all([
      moodboardService.get(brand.id),
      captionFrames(contentItem),
      loadVoiceBrief(brand.id).catch(() => [] as string[]),
      loadGuideBrief(brand.id),
    ]);
    const caption = await rewriteCaption({
      ownerNotes: notes,
      currentCaption: contentItem.caption,
      topic: contentItem.topic,
      niche: brand.niche,
      audience: brand.audience as Audience,
      toneNotes: moodboard?.toneNotes ?? null,
      contentPillars: moodboard ? (JSON.parse(moodboard.contentPillars) as string[]) : [],
      platform: contentItem.platform as Platform,
      previewFrames,
      voice,
      guide,
    });
    const { contentRepo } = await buildAgentPipelineForBrand(brandArgs(brand));
    // Keep the Drive folder's product code as the last line (owner's rule — folder-tag.ts).
    const tagged = withFolderTag(caption, await folderTagForItem(brand.id, contentItem.rawAssetPath));
    await contentRepo.update(id, { caption: tagged });
    await logActivity(id, 'Content Creator', 'Rewrote the caption from your words', notes.slice(0, 200));
  } catch (err) {
    failure = err instanceof Error ? err.message : String(err);
  }
  if (failure) redirect(`${back}?error=${encodeURIComponent(failure)}#item-${id}`);

  revalidatePath('/');
  redirect(`${back}?notice=${encodeURIComponent('Caption rewritten from your words — read it on the video before you approve.')}#item-${id}`);
}

/** The owner typing the final caption by hand in the same box — saved exactly as written. */
export async function saveCaption(formData: FormData) {
  const id = String(formData.get('id') ?? '');
  // Browsers send a textarea's line breaks as CRLF; store plain newlines so the post reads the same everywhere.
  const caption = String(formData.get('caption') ?? '').replace(/\r\n?/g, '\n').trim().slice(0, MAX_CAPTION_CHARS);
  const { contentItem, brand } = await loadItemForCaption(id);
  const back = `/brands/${brand.slug}`;

  let failure: string | null = null;
  try {
    const { contentRepo } = await buildAgentPipelineForBrand(brandArgs(brand));
    await contentRepo.update(id, { caption });
    await learnWording(contentItem, { caption });
    await logActivity(id, 'CEO', 'Wrote the caption by hand', caption.slice(0, 200));
  } catch (err) {
    failure = err instanceof Error ? err.message : String(err);
  }
  if (failure) redirect(`${back}?error=${encodeURIComponent(failure)}#item-${id}`);

  revalidatePath('/');
  redirect(`${back}?notice=${encodeURIComponent('Caption saved.')}#item-${id}`);
}

/**
 * "Bring it in anyway" on a clip the niche check set aside (Human Studio).
 * Puts that one file back at the front of the brand's queue with the check
 * switched off for it, then loads it after the response — or as soon as a
 * review slot frees up, if the brand already has its 20 waiting.
 */
export async function includeOffTopicClip(formData: FormData) {
  const brandId = String(formData.get('brandId') ?? '');
  const clipId = String(formData.get('clipId') ?? '');
  const brand = await brandService.getById(brandId);
  await assertOwnsBrand(brand, 'edit');
  const back = `/brands/${brand.slug}`;

  const requeued = await requeueOffTopicDriveClip(brand.id, clipId);
  if (!requeued) redirect(`${back}?error=${encodeURIComponent('That clip is no longer in the list.')}#studio`);

  const waiting = await prisma.contentItem.count({ where: { brandId: brand.id, status: 'PENDING_APPROVAL' } });
  after(async () => {
    try {
      await topUpDriveLibrary(brand, { maxClips: 1 });
    } catch (err) {
      console.error('[includeOffTopicClip] load after requeue failed', brand.slug, clipId, err);
    }
  });

  revalidatePath('/');
  redirect(
    `${back}?notice=${encodeURIComponent(
      waiting >= DRIVE_PULL_LIMIT
        ? `"${requeued!.fileName}" is next in line — it will load as soon as one of your ${DRIVE_PULL_LIMIT} waiting videos is approved or rejected.`
        : `"${requeued!.fileName}" is being brought in — it will be in your review queue in about a minute.`,
    )}#review`,
  );
}

/** "Load this one next" on a clip the trend scout matched to an idea (agents/trend-scout.ts). It still waits for approval. */
export async function loadTrendClip(formData: FormData) {
  const brand = await brandService.getById(String(formData.get('brandId') ?? ''));
  await assertOwnsBrand(brand, 'edit');
  const back = `/brands/${brand.slug}`;
  const picked = await pickTrendClip(brand.id, String(formData.get('clipId') ?? ''));
  if (!picked) redirect(`${back}?error=${encodeURIComponent('That clip is no longer in line.')}#trends`);
  const waiting = await prisma.contentItem.count({ where: { brandId: brand.id, status: 'PENDING_APPROVAL' } });
  after(async () => {
    await topUpDriveLibrary(brand, { maxClips: 1 }).catch((err) => console.error('[loadTrendClip]', brand.slug, err));
  });
  revalidatePath(back);
  redirect(
    `${back}?notice=${encodeURIComponent(
      waiting >= DRIVE_PULL_LIMIT
        ? `That clip is next. It loads as soon as you approve or reject one of your ${DRIVE_PULL_LIMIT} waiting videos.`
        : 'That clip is being loaded. It will be in your review list in about a minute.',
    )}#trends`,
  );
}

/** Disconnects a brand's platform account — revokes upstream via Composio, then clears the local row. */
export async function disconnectSocialConnection(formData: FormData) {
  const brandId = String(formData.get('brandId') ?? '');
  const platform = String(formData.get('platform') ?? '') as ConnectablePlatform;
  if (!brandId || !platform) redirect(`/?error=${encodeURIComponent('Missing brand or platform')}`);

  await assertOwnsBrand(await brandService.getById(brandId), 'setup');
  try {
    await socialConnectionService.disconnect(brandId, platform);
  } catch (err) {
    redirect(`/?error=${encodeURIComponent(err instanceof Error ? err.message : String(err))}`);
  }

  revalidatePath('/');
}

/** Sets which Facebook Page this brand posts to, from the Pages the business's Facebook sign-in manages. */
export async function setFacebookPage(formData: FormData) {
  const brandId = String(formData.get('brandId') ?? '');
  const pageId = String(formData.get('pageId') ?? '').trim();
  if (!brandId) redirect(`/?error=${encodeURIComponent('Missing brand')}`);

  const brand = await brandService.getById(brandId);
  await assertOwnsBrand(brand, 'setup');
  const back = `/brands/${brand.slug}`;
  if (!pageId) redirect(`${back}?error=${encodeURIComponent('Choose a Page first.')}#accounts`);

  let notice: string;
  try {
    const page = await socialConnectionService.setFacebookPage(brandId, pageId);
    notice = `${brand.name} now posts to the Facebook Page "${page.name}".`;
  } catch (err) {
    redirect(`${back}?error=${encodeURIComponent(err instanceof Error ? err.message : String(err))}#accounts`);
  }
  revalidatePath(back);
  redirect(`${back}?notice=${encodeURIComponent(notice)}#accounts`);
}

/** Signs the whole business out of Facebook. Every brand in the business loses its Page. */
export async function signOutOfFacebook(formData: FormData) {
  const brandId = String(formData.get('brandId') ?? '');
  if (!brandId) redirect(`/?error=${encodeURIComponent('Missing brand')}`);

  const brand = await brandService.getById(brandId);
  await assertOwnsBrand(brand, 'setup');
  const back = `/brands/${brand.slug}`;
  try {
    await socialConnectionService.disconnectSharedLogin(brand.accountId, 'FACEBOOK');
  } catch (err) {
    redirect(`${back}?error=${encodeURIComponent(err instanceof Error ? err.message : String(err))}#accounts`);
  }
  revalidatePath('/');
  redirect(`${back}?notice=${encodeURIComponent('Signed out of Facebook for every brand in this business.')}#accounts`);
}

/**
 * For a waiting video whose AI clip was still generating when it was first
 * rendered (ContentItem.aiVideoRequestId is set): renders it again so the
 * clip — already paid for — replaces the stock background, then puts the
 * video straight back in the review queue. Never orders a second clip
 * while the first is still on its way; if it still isn't ready the video
 * simply keeps its current background and the button stays.
 */
export async function useAiClip(formData: FormData) {
  const id = String(formData.get('id') ?? '');
  const contentItem = await prisma.contentItem.findUnique({ where: { id } });
  if (!contentItem) redirect(`/?error=${encodeURIComponent(`No content item "${id}"`)}`);

  const brand = await brandService.getById(contentItem!.brandId);
  await assertOwnsBrand(brand, 'edit');
  if (contentItem!.status !== 'PENDING_APPROVAL' || !contentItem!.aiVideoRequestId) {
    redirect(`/brands/${brand.slug}?error=${encodeURIComponent('This video has no AI clip waiting.')}#review`);
  }
  const { pipeline } = await buildAgentPipelineForBrand(brandArgs(brand));
  let stillWaiting = false;
  try {
    await pipeline.render(id);
    await pipeline.submitForApproval(id);
    stillWaiting = !!(await prisma.contentItem.findUnique({ where: { id }, select: { aiVideoRequestId: true } }))?.aiVideoRequestId;
  } catch (err) {
    redirect(`/brands/${brand.slug}?error=${encodeURIComponent(err instanceof Error ? err.message : String(err))}#review`);
  }
  revalidatePath('/');
  redirect(
    `/brands/${brand.slug}?notice=${encodeURIComponent(
      stillWaiting ? 'The AI clip is still being made — try again in a few minutes.' : 'Done — check the video again before you approve it.',
    )}#review`,
  );
}

/**
 * Renders a script-ready item's video and queues it for approval — its own
 * request, so its own time budget (brainstorm() stops at SCRIPT_READY on
 * purpose; see pipeline.service.ts). No human input needed, just kept as
 * its own step so one slow real TTS+ffmpeg render can't jeopardize the
 * idea/script calls that produced it.
 */
export async function renderContent(formData: FormData) {
  const id = String(formData.get('id') ?? '');
  if (!id) redirect(`/?error=${encodeURIComponent('Missing content item id')}`);

  const contentItem = await prisma.contentItem.findUnique({ where: { id } });
  if (!contentItem) redirect(`/?error=${encodeURIComponent(`No content item "${id}"`)}`);

  const brand = await brandService.getById(contentItem!.brandId);
  await assertOwnsBrand(brand, 'edit');
  // What goes out must be what was approved, so a decided video can no longer be changed.
  if (contentItem!.status !== 'SCRIPT_READY') {
    redirect(`/brands/${brand.slug}?error=${encodeURIComponent('That video has already been made.')}#studio`);
  }
  const { pipeline } = await buildAgentPipelineForBrand(brandArgs(brand));

  try {
    await pipeline.renderAndSubmit(id);
  } catch (err) {
    redirect(`/?error=${encodeURIComponent(err instanceof Error ? err.message : String(err))}`);
  }

  revalidatePath('/');
}

/**
 * "Remove the off-niche clips" — the owner acting on the niche agent's
 * flags in one press. The agent only ever flags a waiting clip; taking it
 * off the review list is decided here, by a person. Each flagged clip is
 * rejected in the app through the normal approval record, joins the "Not
 * on topic" list (where it can still be brought back), and becomes an
 * example the agent learns from. Nothing happens to the files in Drive.
 */
export async function removeOffNicheClips(formData: FormData) {
  const brandId = String(formData.get('brandId') ?? '');
  const brand = await brandService.getById(brandId);
  await assertOwnsBrand(brand, 'approve');
  const back = `/brands/${brand.slug}`;
  if (brand.contentMode !== 'DRIVE_LIBRARY') redirect(`${back}?error=${encodeURIComponent('That is only for Human Studio brands.')}#review`);

  const flagged = await prisma.contentItem.findMany({
    where: { brandId: brand.id, status: 'PENDING_APPROVAL', nicheVerdict: 'NO_MATCH' },
    select: { id: true, rawAssetPath: true, nicheNote: true },
  });
  if (flagged.length === 0) redirect(`${back}?notice=${encodeURIComponent('No off-niche clips are waiting.')}#review`);

  const { approval } = await buildAgentPipelineForBrand(brandArgs(brand));
  let removed = 0;
  for (const item of flagged) {
    try {
      const reason = item.nicheNote || `Not ${brand.niche} content.`;
      await approval.decide(item.id, 'REJECTED', 'operator', `Removed as off-niche — ${reason}`);
      removed += 1;
      const source = await driveFileForItem(brand.id, item.rawAssetPath);
      if (source) {
        await markDriveClipOwnerRemoved(brand.id, source.driveFileId, reason);
        await logActivity(
          item.id,
          'CEO',
          'Removed from the app as off-niche',
          `"${source.fileName}" is still in your Drive folder, untouched. You can bring it back from the "Not on topic" list.`,
        );
      }
    } catch (err) {
      console.error('[removeOffNicheClips] could not remove', brand.slug, item.id, err);
    }
  }

  after(async () => {
    try {
      await topUpDriveLibrary(brand, {});
    } catch (err) {
      console.error('[removeOffNicheClips] refill failed', brand.slug, err);
    }
  });

  revalidatePath('/');
  redirect(
    `${back}?notice=${encodeURIComponent(
      `Removed ${removed} ${removed === 1 ? 'clip' : 'clips'} that did not match "${brand.niche}". Nothing in your Drive was touched, and any of them can be brought back from the "Not on topic" list. Matching clips are being loaded in their place.`,
    )}#review`,
  );
}

/**
 * "Reshuffle" on a Human Studio brand: the videos waiting for approval are
 * swapped for a fresh set from the Drive folder.
 *
 * Not a reject — the videos taken off the list were never decided on, so
 * nothing is recorded against them and the niche agent learns nothing from
 * it. Their clips are set aside and only come round again once the folder
 * has nothing newer (drive-reshuffle.ts). Nothing in Drive is touched.
 *
 * Loading a clip takes about half a minute, so twenty cannot arrive inside
 * one request. The first few are loaded straight after the response; the
 * brand page then keeps asking for more while it is open
 * (api/drive-library/refill), and the niche agent and the hourly Drive
 * check fill the rest if it is closed.
 */
export async function reshuffleBrandVideos(formData: FormData) {
  const brandId = String(formData.get('brandId') ?? '');
  if (!brandId) redirect(`/?error=${encodeURIComponent('Missing brand id')}`);
  const brand = await brandService.getById(brandId);
  await assertOwnsBrand(brand, 'edit');
  const back = `/brands/${brand.slug}`;
  const plural = (count: number) => `${count} video${count === 1 ? '' : 's'}`;
  if (brand.contentMode === 'AUTOMATED') {
    // Each new video is made from nothing. Where this brand has a paid
    // extra switched on, twenty new videos can mean twenty charges — so
    // the owner must have ticked the box that says so. Never assumed.
    const paidClips = brand.useAiVideo && isAiVideoConfigured();
    if ((paidClips || brand.useAiBackground) && formData.get('paidOk') !== 'yes') {
      redirect(
        `${back}?error=${encodeURIComponent(
          `Nothing was changed. This brand has ${paidClips ? 'paid AI video' : 'paid AI background pictures'} switched on, so each new video costs money — tick the box in the Reshuffle question to agree to that first, or switch it off in the Studio tab.`,
        )}#review`,
      );
    }
    let swapped;
    try {
      swapped = await reshuffleAiStudio(brand);
    } catch (err) {
      console.error('[reshuffleBrandVideos] failed', brand.slug, err);
      redirect(`${back}?error=${encodeURIComponent('Could not reshuffle just now — nothing was changed. Please try again.')}#review`);
    }
    // The first new video is started straight away; the open page and the
    // every-few-minutes job make the rest (see /api/drive-library/refill).
    after(async () => {
      try {
        const fill = await fillAiStudioForBrand(brand);
        if (fill.state === 'full') await endReshuffleFill(brand.id);
      } catch (err) {
        console.error('[reshuffleBrandVideos] first new video failed', brand.slug, err);
      }
    });
    const keptAi = swapped!.kept;
    const keptAiNote = keptAi > 0 ? ` ${plural(keptAi)} stayed because ${keptAi === 1 ? 'it is' : 'they are'} already posted or scheduled somewhere.` : '';
    revalidatePath('/');
    redirect(
      `${back}?notice=${encodeURIComponent(
        swapped!.removed > 0
          ? `Reshuffled — ${plural(swapped!.removed)} removed.${keptAiNote} New ones are being made now, up to ${AI_STUDIO_LIMIT}, and appear here one by one.`
          : `Nothing was waiting to swap out.${keptAiNote} New videos are being made now, up to ${AI_STUDIO_LIMIT}, and appear here one by one.`,
      )}#review`,
    );
  }
  if (brand.contentMode !== 'DRIVE_LIBRARY') {
    redirect(
      `${back}?error=${encodeURIComponent(
        'Auto Post has no waiting list to reshuffle — every video it loads is posted straight away. Nothing was changed.',
      )}#review`,
    );
  }
  if (!brand.driveFolderId) {
    redirect(`${back}?error=${encodeURIComponent('Pick a Drive folder in Setup first — there is nowhere to load new videos from yet.')}#review`);
  }
  // Without Drive nothing new could load: refuse rather than empty the list.
  const connected = await socialConnectionService.getConnectedAccount(brandId, 'GOOGLE_DRIVE');
  if (!connected) {
    redirect(`${back}?error=${encodeURIComponent('Connect Google Drive in Setup first — without it no new videos can be loaded, so nothing was changed.')}#review`);
  }

  let result;
  try {
    result = await reshuffleDriveLibrary(brand);
  } catch (err) {
    console.error('[reshuffleBrandVideos] failed', brand.slug, err);
    redirect(`${back}?error=${encodeURIComponent('Could not reshuffle just now — nothing was changed. Please try again.')}#review`);
  }
  const { removed, kept, keptPriority = 0 } = result!;
  const inUse = kept - keptPriority;

  after(async () => {
    try {
      const fill = await topUpDriveLibrary(brand, { budgetMs: MANUAL_PULL_BUDGET_MS });
      if (fill.full) await endReshuffleFill(brand.id);
    } catch (err) {
      console.error('[reshuffleBrandVideos] first load failed', brand.slug, err);
    }
  });

  const keptNote =
    (keptPriority > 0 ? ` ${plural(keptPriority)} from your priority folder stayed first in line.` : '') +
    (inUse > 0 ? ` ${plural(inUse)} stayed because ${inUse === 1 ? 'it is' : 'they are'} already posted or scheduled somewhere.` : '');
  revalidatePath('/');
  redirect(
    `${back}?notice=${encodeURIComponent(
      removed > 0
        ? `Reshuffled — ${plural(removed)} set aside.${keptNote} New ones are loading now and appear here one by one. Nothing in your Drive was touched.`
        : `Nothing was waiting to swap out.${keptNote} Loading videos for you now — they appear here one by one.`,
    )}#review`,
  );
}

/**
 * "It belongs — keep it" on a waiting clip the niche agent flagged. The
 * owner's word settles it: the flag is cleared, and the clip becomes an
 * example of what does belong, shown to the agent with every later clip.
 */
export async function keepFlaggedClip(formData: FormData) {
  const id = String(formData.get('id') ?? '');
  const contentItem = id ? await prisma.contentItem.findUnique({ where: { id } }) : null;
  if (!contentItem) redirect(`/?error=${encodeURIComponent('That clip is no longer there.')}`);
  const brand = await brandService.getById(contentItem!.brandId);
  await assertOwnsBrand(brand, 'edit');

  await prisma.contentItem.updateMany({ where: { id, brandId: brand.id }, data: { nicheVerdict: 'OWNER', nicheNote: null } });
  const source = await driveFileForItem(brand.id, contentItem!.rawAssetPath);
  if (source) {
    await prisma.driveSourceClip.updateMany({ where: { brandId: brand.id, driveFileId: source.driveFileId }, data: { forceInclude: true, ownerSaidNo: false } });
  }
  await logActivity(id, 'CEO', 'Kept it — it belongs', 'You overruled the niche agent. It will treat clips like this one as matching from now on.');

  revalidatePath('/');
  redirect(`/brands/${brand.slug}?notice=${encodeURIComponent('Kept. The niche agent will treat clips like that one as matching from now on.')}#item-${id}`);
}

const PLATFORM_LABEL: Record<string, string> = { YOUTUBE: 'YouTube', INSTAGRAM: 'Instagram', FACEBOOK: 'Facebook', TIKTOK: 'TikTok' };

type DecisionResult = { ok: true; slug: string; notice: string | null; when: string | null } | { ok: false; error: string; goTo: string };

/**
 * Mirrors agent:approve — the one mandatory human gate. Shared by the review
 * card and by "Swipe to review". With `pickTime` the timing agent's next
 * strong, free time is worked out here, at the moment of the decision, so
 * several quick approvals never land on the same hour.
 */
async function runDecision(formData: FormData, { pickTime = false } = {}): Promise<DecisionResult> {
  const refuse = (error: string, goTo = '/'): DecisionResult => ({ ok: false, error, goTo });
  const id = String(formData.get('id') ?? '');
  const decision = formData.get('reject') === 'true' ? 'REJECTED' : 'APPROVED';
  const refused = await refusal('approve');
  if (refused) return refuse(refused);
  // A signed-in person's own name goes in the history, whatever the form says.
  const decidedBy = (await currentViewer())?.name ?? (String(formData.get('decidedBy') ?? 'operator').trim() || 'operator');
  const note = String(formData.get('note') ?? '').trim() || undefined;
  // From a <input type="datetime-local"> — "YYYY-MM-DDTHH:mm", no timezone.
  // Treated as UTC (the field is labeled as such in the UI) so it's a
  // deterministic, documented interpretation rather than silently depending
  // on whatever timezone the server happens to run in.
  const scheduledForRaw = String(formData.get('scheduledFor') ?? '').trim();
  let scheduledFor = scheduledForRaw ? new Date(`${scheduledForRaw}:00Z`) : undefined;
  if (scheduledFor && Number.isNaN(scheduledFor.getTime())) {
    return refuse('Invalid scheduled publish time');
  }
  if (!id) return refuse('Missing content item id');

  const contentItem = await prisma.contentItem.findUnique({ where: { id } });
  if (!contentItem) return refuse(`No content item "${id}"`);

  const brand = await brandService.getById(contentItem!.brandId);
  await assertOwnsBrand(brand, 'approve');
  const { approval } = await buildAgentPipelineForBrand(brandArgs(brand));

  // Instagram / Facebook: where this video goes (Reel / Post / Story). The
  // card always sends the boxes for those platforms, so none ticked is a
  // mistake to point out, not a reason to fall back to a default silently.
  const platform = contentItem!.platform as Platform;
  let placements: string[] | undefined;
  if (decision === 'APPROVED' && platformHasPlacements(platform) && formData.has('placementsShown')) {
    placements = cleanPlacements(platform, formData.getAll('placements').map(String));
    if (placements.length === 0) {
      return refuse('Tick at least one place for it to go — Reel, Post or Story.', `/brands/${brand.slug}#review`);
    }
  }
  const keepExactTime = formData.get('keepExactTime') === 'on';

  // Human Studio: one approval can send the video to several socials, each
  // with its own Reel / Post / Story choice. The boxes only say what was
  // asked for — ApprovalService checks every social again (switched on for
  // the brand, connected, not already queued for this video).
  let destinations: ApprovalDestination[] | undefined;
  if (decision === 'APPROVED' && brand.contentMode === 'DRIVE_LIBRARY' && formData.has('platformsShown')) {
    const ticked = formData.getAll('platforms').map(String);
    destinations = PLATFORMS.filter((entry) => ticked.includes(entry)).map((entry) => ({
      platform: entry,
      placements: formData.getAll(`placements_${entry}`).map(String),
    }));
  }

  if (decision === 'APPROVED' && pickTime) {
    const first = destinations?.find((entry) => entry.platform === platform)?.platform ?? destinations?.[0]?.platform ?? platform;
    scheduledFor = (await bestTimeService.suggestTimes(brand, [first]))[first] ?? suggestPublishTime(first);
  }

  // Every item this approval set going: the reviewed one, plus a copy per extra social.
  const approved: Array<{ id: string; platform: string }> = [];
  try {
    const result = await approval.decide(id, decision, decidedBy, note, scheduledFor, { keepExactTime, placements, destinations });
    if (decision === 'APPROVED') {
      approved.push({ id, platform: result.platform });
      approved.push(...(result.copies ?? []));
    }
  } catch (err) {
    // A choice the approver can fix on the card goes back to that card.
    if (err instanceof Error && err.name === 'ApprovalChoiceError') {
      return refuse(err.message, `/brands/${brand.slug}#item-${id}`);
    }
    return refuse(err instanceof Error ? err.message : String(err));
  }

  // The timing agent looks at a newly scheduled video straight away, so the
  // card shows its real time now rather than after the next cron run. It
  // only changes when an approved video goes out; a failure here leaves the
  // owner's own time in place.
  const nameOf = (entry: string) => PLATFORM_LABEL[entry] ?? entry;
  const several = approved.length > 1 || (approved.length === 1 && approved[0].platform !== contentItem!.platform);
  let movedNotice: string | null = several
    ? `Approved for ${approved.map((entry) => nameOf(entry.platform)).join(', ').replace(/, ([^,]*)$/, ' and $1')}. ${
        approved.length > 1 ? 'Each one has its own card on the Schedule.' : ''
      }`.trim()
    : null;
  if (decision === 'APPROVED' && scheduledFor) {
    try {
      const moves = await bestTimeService.optimizeBrand(brand.id);
      const zone = brand.audienceTimeZone;
      const why = (reason: string) =>
        reason === 'SPACING' ? `${brand.minPostGapHours} hours away from this account's other posts` : 'a stronger hour for this account';
      if (several) {
        for (const entry of approved) {
          const move = moves.find((candidate) => candidate.contentItemId === entry.id);
          if (move) {
            movedNotice += ` The timing agent moved ${nameOf(entry.platform)} from ${formatLocal(move.from, zone)} to ${formatLocal(move.to, zone)} (${timeZoneLabel(zone)} time) — ${why(move.reason)}.`;
          }
        }
      } else {
        const move = moves.find((entry) => entry.contentItemId === id);
        if (move) {
          movedNotice = `Approved. The timing agent moved it from ${formatLocal(move.from, zone)} to ${formatLocal(move.to, zone)} (${timeZoneLabel(zone)} time) — ${why(move.reason)}.`;
        }
      }
    } catch (err) {
      console.error('[decideApproval] timing agent failed', brand.slug, id, err);
    }
  }

  // Rejecting a Human Studio clip removes it from the app only — the file
  // in Drive is never touched (owner's rule, 2026-12-06) — and loads the
  // next clip in its place. Both run after the response has gone, so the
  // reject itself is instant; the brand page shows a "loading the next
  // clip" placeholder meanwhile.
  // A video that one approval sent to several socials has a card per social.
  // Rejecting one of those cards drops that social only: the clip itself is
  // still in use by the others, so it is not marked as rejected and no new
  // clip is loaded in its place.
  const rootId = contentItem!.copyOfId ?? id;
  const stillInUse =
    decision === 'REJECTED'
      ? await prisma.contentItem.count({
          where: { brandId: brand.id, OR: [{ id: rootId }, { copyOfId: rootId }], NOT: [{ id }, { status: 'REJECTED' }] },
        })
      : 0;
  // On an AI Studio brand a reject is a lesson for the idea generator: once
  // enough new decisions have come in, the note on what this brand uses is
  // rewritten (the rejected idea itself is already remembered — it is the
  // video's own row).
  if (decision === 'REJECTED' && brand.contentMode === 'AUTOMATED' && stillInUse === 0) {
    after(async () => {
      await refreshClipTaste(brand.id);
    });
  }
  if (decision === 'REJECTED' && brand.contentMode === 'DRIVE_LIBRARY' && stillInUse === 0) {
    const rejected = { id, rawAssetPath: contentItem!.rawAssetPath };
    const wasFlagged = contentItem!.nicheVerdict === 'NO_MATCH';
    after(async () => {
      try {
        await noteRejectedDriveClip(brand, rejected);
        // Rejecting a clip the niche agent had flagged confirms the flag —
        // it becomes one of the agent's "does not belong" examples.
        if (wasFlagged) {
          const source = await driveFileForItem(brand.id, rejected.rawAssetPath);
          if (source) await prisma.driveSourceClip.updateMany({ where: { brandId: brand.id, driveFileId: source.driveFileId }, data: { ownerSaidNo: true } });
        }
        // Every reject is a lesson: once enough new ones have come in, the
        // niche agent's note on what this brand uses is rewritten — before
        // the next clip is judged for the free place.
        await refreshClipTaste(brand.id);
        await topUpDriveLibrary(brand, { maxClips: 1 });
      } catch (err) {
        console.error('[decideApproval] clean-up after reject failed', brand.slug, id, err);
      }
    });
  }

  revalidatePath('/');
  let when: string | null = null;
  if (decision === 'APPROVED') {
    const placed = await prisma.contentItem.findUnique({ where: { id }, select: { scheduledFor: true } });
    if (placed?.scheduledFor) when = `${formatLocal(placed.scheduledFor, brand.audienceTimeZone)} (${timeZoneLabel(brand.audienceTimeZone)} time)`;
  }
  return { ok: true, slug: brand.slug, notice: movedNotice, when };
}

/** Approve or Reject on a review card. */
export async function decideApproval(formData: FormData) {
  const result = await runDecision(formData);
  if (!result.ok) {
    const [path, hash] = result.goTo.split('#');
    redirect(`${path}?error=${encodeURIComponent(result.error)}${hash ? `#${hash}` : ''}`);
  }
  if (result.notice) redirect(`/brands/${result.slug}?notice=${encodeURIComponent(result.notice)}#review`);
}

/** One swipe (swipe-review.tsx). Answers in place: a redirect would close the deck. */
export async function swipeDecision(formData: FormData): Promise<{ ok: true; when: string | null } | { ok: false; error: string; settled?: boolean }> {
  const result = await runDecision(formData, { pickTime: true });
  if (result.ok) return { ok: true, when: result.when };
  if (/not awaiting approval/.test(result.error)) return { ok: false, settled: true, error: 'was already decided somewhere else, so nothing changed.' };
  return { ok: false, error: result.error };
}


/**
 * "Use my time instead" on a video the timing agent moved: puts it back at
 * the time the approver picked and pins it there. Only for a video that is
 * approved and still waiting — it changes when it goes out, nothing else.
 */
export async function useMyScheduledTime(formData: FormData) {
  const id = String(formData.get('id') ?? '');
  if (!id) redirect(`/?error=${encodeURIComponent('Missing content item id')}`);
  const contentItem = await prisma.contentItem.findUnique({ where: { id } });
  if (!contentItem) redirect(`/?error=${encodeURIComponent(`No content item "${id}"`)}`);
  const brand = await brandService.getById(contentItem!.brandId);
  await assertOwnsBrand(brand, 'approve');
  const back = `/brands/${brand.slug}`;

  if (contentItem!.status !== 'APPROVED' || !contentItem!.scheduledFor) {
    redirect(`${back}?error=${encodeURIComponent('That video is not waiting on a schedule any more.')}#schedule`);
  }
  const mine = contentItem!.requestedFor ?? contentItem!.scheduledFor!;
  if (mine.getTime() <= Date.now()) {
    redirect(`${back}?error=${encodeURIComponent('The time you picked has already passed. Use "Publish now instead", or cancel and schedule again.')}#schedule`);
  }
  await prisma.contentItem.updateMany({
    where: { id, status: 'APPROVED' },
    data: { scheduledFor: mine, requestedFor: null, scheduleLocked: true, scheduleOptimizedAt: new Date() },
  });
  await logActivity(id, 'CEO', 'Kept own time', `${formatLocal(mine, brand.audienceTimeZone)} (${timeZoneLabel(brand.audienceTimeZone)} time) — the timing agent will not move it`);
  revalidatePath(back);
  redirect(`${back}?notice=${encodeURIComponent('Back at your own time. The timing agent will leave this video alone.')}#schedule`);
}

export type MoveAnswer = { ok: true; text: string; moves: { id: string; from: string; to: string }[] } | { ok: false; error: string };

/** Dragging on the Schedule tab answers in place: a redirect would lose the page's position. */
async function moveOnSchedule(brandId: unknown, move: (brand: { id: string; audienceTimeZone: string }, who: string) => Promise<MoveResult>): Promise<MoveAnswer> {
  const refused = await refusal('approve');
  if (refused) return { ok: false, error: refused };
  const viewer = await currentViewer();
  const brand = await prisma.brand.findFirst({ where: { id: String(brandId), accountId: viewer!.accountId }, select: { id: true, slug: true, audienceTimeZone: true } });
  if (!brand) return { ok: false, error: 'Brand not found' };
  const result = await move(brand, viewer!.name ?? 'operator');
  revalidatePath(`/brands/${brand.slug}`);
  if (!result.ok) return result;
  const text =
    result.moves.length === 0
      ? 'Nothing needed to move.'
      : result.moves.length === 1
        ? `Moved to ${formatLocal(result.moves[0]!.to, brand.audienceTimeZone)}.`
        : `Moved. ${result.moves.length} posts have new times.`;
  return {
    ok: true,
    text: result.note ? `${text} ${result.note}` : text,
    moves: result.moves.map((entry) => ({ id: entry.id, from: entry.from.toISOString(), to: entry.to.toISOString() })),
  };
}

export async function movePostsAction(brandId: string, moves: { id: string; from: string; to: string }[]): Promise<MoveAnswer> {
  const list = Array.isArray(moves) ? moves : [];
  return moveOnSchedule(brandId, (brand, who) => movePosts(brand.id, list.map((move) => ({ id: String(move.id), from: new Date(move.from), to: new Date(move.to) })), who));
}

export async function movePostToDayAction(brandId: string, id: string, from: string, day: string): Promise<MoveAnswer> {
  return moveOnSchedule(brandId, (brand, who) => movePostToDay(brand.id, String(id), new Date(from), String(day), who));
}

/** "Move to another time" on an opened card: any day and minute, on the audience's clock. */
export async function changePostTime(formData: FormData) {
  const contentItem = await prisma.contentItem.findUnique({ where: { id: String(formData.get('id') ?? '') } });
  if (!contentItem) redirect(`/?error=${encodeURIComponent('That post is not there any more.')}`);
  const brand = await brandService.getById(contentItem.brandId);
  await assertOwnsBrand(brand, 'approve');
  const back = `/brands/${brand.slug}`;
  const to = localTextToUtc(String(formData.get('when') ?? ''), brand.audienceTimeZone);
  const answer: MoveAnswer = to
    ? await moveOnSchedule(brand.id, (own, who) => movePosts(own.id, [{ id: contentItem.id, from: new Date(String(formData.get('from') ?? '')), to }], who))
    : { ok: false, error: 'Pick a day and a time.' };
  redirect(answer.ok ? `${back}?notice=${encodeURIComponent(answer.text)}#schedule` : `${back}?error=${encodeURIComponent(answer.error)}#schedule`);
}

/** The brand's posting plan: timing agent on/off, the audience's time zone, the gap between posts, and where Instagram / Facebook videos go by default. */
export async function savePostingPlan(formData: FormData) {
  const brandId = String(formData.get('brandId') ?? '');
  if (!brandId) redirect(`/?error=${encodeURIComponent('Missing brand')}`);
  const brand = await brandService.getById(brandId);
  await assertOwnsBrand(brand, 'setup');
  const back = `/brands/${brand.slug}`;

  const timeZone = String(formData.get('audienceTimeZone') ?? '').trim();
  if (!isValidTimeZone(timeZone)) redirect(`${back}?error=${encodeURIComponent('Choose a time zone from the list.')}#timing`);
  const gap = Number(formData.get('minPostGapHours'));
  if (!Number.isInteger(gap) || gap < 1 || gap > 12) {
    redirect(`${back}?error=${encodeURIComponent('The gap between posts must be between 1 and 12 hours.')}#timing`);
  }

  // Older pages do not send the daily limit; keep what is stored then.
  const perDay = formData.has('maxPostsPerDay') ? Number(formData.get('maxPostsPerDay')) : brand.maxPostsPerDay;
  if (!Number.isInteger(perDay) || perDay < 0 || perDay > 4) {
    redirect(`${back}?error=${encodeURIComponent('Choose how many videos a day from the list.')}#timing`);
  }

  const defaults: Record<string, string[]> = {};
  for (const platform of Object.keys(PLACEMENT_OPTIONS) as Platform[]) {
    if (!formData.has(`placementsShown-${platform}`)) continue;
    const chosen = cleanPlacements(platform, formData.getAll(`placements-${platform}`).map(String));
    if (chosen.length === 0) {
      redirect(`${back}?error=${encodeURIComponent(`Tick at least one place for ${platform === 'INSTAGRAM' ? 'Instagram' : 'Facebook'} videos to go.`)}#timing`);
    }
    defaults[platform] = chosen;
  }
  let stored: Record<string, unknown> = {};
  try {
    stored = brand.defaultPlacements ? (JSON.parse(brand.defaultPlacements) as Record<string, unknown>) : {};
  } catch {
    stored = {};
  }

  const timingAgent = formData.get('timingAgent') === 'on';
  await prisma.brand.update({
    where: { id: brand.id },
    data: {
      timingAgent,
      audienceTimeZone: timeZone,
      minPostGapHours: gap,
      maxPostsPerDay: perDay,
      defaultPlacements: JSON.stringify({ ...stored, ...defaults }),
    },
  });

  // Turned on (or its rules changed): place whatever is already scheduled.
  let moved = 0;
  if (timingAgent) {
    try {
      moved = (await bestTimeService.optimizeBrand(brand.id)).length;
    } catch (err) {
      console.error('[savePostingPlan] timing agent failed', brand.slug, err);
    }
  }
  revalidatePath(back);
  const notice = !timingAgent
    ? 'Saved. The timing agent is off — scheduled times stay exactly as you set them.'
    : moved > 0
      ? `Saved. The timing agent moved ${moved} scheduled ${moved === 1 ? 'video' : 'videos'} to better times.`
      : 'Saved.';
  redirect(`${back}?notice=${encodeURIComponent(notice)}#timing`);
}

/** "Research now": rebuilds this brand's best-time profiles from its accounts' own numbers. Read-only on every platform. */
export async function researchBestTimes(formData: FormData) {
  const brandId = String(formData.get('brandId') ?? '');
  if (!brandId) redirect(`/?error=${encodeURIComponent('Missing brand')}`);
  const brand = await brandService.getById(brandId);
  await assertOwnsBrand(brand, 'setup');
  const back = `/brands/${brand.slug}`;
  let notice: string;
  try {
    const views = await bestTimeService.researchBrand(brand.id);
    const own = views.filter((view) => view.source === 'ACCOUNT').length;
    notice =
      own > 0
        ? `Research done. ${own} of ${views.length} platforms now use the account's own numbers.`
        : 'Research done. No account gave enough numbers of its own yet, so the times rest on published research for now.';
  } catch (err) {
    redirect(`${back}?error=${encodeURIComponent(err instanceof Error ? err.message : String(err))}#timing`);
  }
  revalidatePath(back);
  redirect(`${back}?notice=${encodeURIComponent(notice)}#timing`);
}

/** Mirrors agent:publish — only runs past ContentPipelineService's own APPROVED check. */
export async function publishContent(formData: FormData) {
  const id = String(formData.get('id') ?? '');
  if (!id) redirect(`/?error=${encodeURIComponent('Missing content item id')}`);

  const contentItem = await prisma.contentItem.findUnique({ where: { id } });
  if (!contentItem) redirect(`/?error=${encodeURIComponent(`No content item "${id}"`)}`);

  const brand = await brandService.getById(contentItem!.brandId);
  await assertOwnsBrand(brand, 'approve');
  const { pipeline } = await buildAgentPipelineForBrand(brandArgs(brand));
  const triedAt = new Date(Date.now() - 5000);

  try {
    // Public, by the owner's decision (2026-12-06): a person approved this
    // item and pressed Publish, and a Private upload read as "it didn't post".
    await pipeline.publish(id, { visibility: 'public' });
    await alertScheduledPost(id, triedAt);
  } catch (err) {
    // Some places may have gone out before one failed.
    await alertScheduledPost(id, triedAt);
    redirect(`/?error=${encodeURIComponent(err instanceof Error ? err.message : String(err))}`);
  }

  revalidatePath('/');
}

/** "Cancel — send back to review" on an APPROVED item that hasn't gone out yet (see ApprovalService.withdraw). */
export async function withdrawApproval(formData: FormData) {
  const id = String(formData.get('id') ?? '');
  if (!id) redirect(`/?error=${encodeURIComponent('Missing content item id')}`);

  const contentItem = await prisma.contentItem.findUnique({ where: { id } });
  if (!contentItem) redirect(`/?error=${encodeURIComponent(`No content item "${id}"`)}`);

  const brand = await brandService.getById(contentItem!.brandId);
  await assertOwnsBrand(brand, 'approve');
  const { approval } = await buildAgentPipelineForBrand(brandArgs(brand));

  try {
    await approval.withdraw(id, 'operator');
  } catch (err) {
    redirect(`/?error=${encodeURIComponent(err instanceof Error ? err.message : String(err))}`);
  }

  revalidatePath('/');
}

/**
 * "I posted it on TikTok" (and its Undo) on an approved video. The site does
 * not post to TikTok: a person posts the file in the TikTok app and ticks it
 * off here, so the team can see it is done. Only a line in the video's
 * "Who did what" trail changes — the video, its schedule and its other
 * socials are not touched.
 */
export async function markTikTokByHand(formData: FormData) {
  const id = String(formData.get('id') ?? '');
  const undo = formData.get('undo') === '1';
  const contentItem = id ? await prisma.contentItem.findUnique({ where: { id } }) : null;
  if (!contentItem) redirect(`/?error=${encodeURIComponent('That video could not be found.')}`);

  const brand = await brandService.getById(contentItem!.brandId);
  await assertOwnsBrand(brand, 'approve');
  const back = `/brands/${brand.slug}`;
  if (!TIKTOK_HAND_STATUSES.includes(contentItem!.status)) {
    redirect(`${back}?error=${encodeURIComponent('Only an approved video can be ticked off as posted on TikTok.')}#item-${id}`);
  }

  await logActivity(
    id,
    'Publishing',
    undo ? TIKTOK_HAND_UNDONE : TIKTOK_HAND_POSTED,
    undo ? null : 'A person posted it in the TikTok app. This site did not post it.',
  );

  // No redirect: the page re-reads itself in place, so the row the person has
  // open stays open and the tick shows right where they pressed.
  revalidatePath('/');
  revalidatePath(back);
}

/** "Try publishing again" on a FAILED item — see ContentPipelineService.retryPublish for what it will and won't resend. */
export async function retryPublishContent(formData: FormData) {
  const id = String(formData.get('id') ?? '');
  if (!id) redirect(`/?error=${encodeURIComponent('Missing content item id')}`);

  const contentItem = await prisma.contentItem.findUnique({ where: { id } });
  if (!contentItem) redirect(`/?error=${encodeURIComponent(`No content item "${id}"`)}`);

  const brand = await brandService.getById(contentItem!.brandId);
  await assertOwnsBrand(brand, 'approve');
  const { pipeline } = await buildAgentPipelineForBrand(brandArgs(brand));

  try {
    await pipeline.retryPublish(id, { visibility: 'public' });
  } catch (err) {
    redirect(`/?error=${encodeURIComponent(err instanceof Error ? err.message : String(err))}`);
  }

  revalidatePath('/');
}

// ---------------------------------------------------------------- engagement agent (Human Studio)

/**
 * "Post reply" / "Post comment" on one of the engagement agent's drafts.
 * The owner's press is the approval: exactly this one draft, with the text
 * as it stands in the box, is posted from the brand's own account. Only
 * YouTube comments and replies on the brand's own Instagram / Facebook posts
 * go through the app — the agent refuses anything else.
 */
export async function postEngagement(formData: FormData) {
  const brandId = String(formData.get('brandId') ?? '');
  const taskId = String(formData.get('taskId') ?? '');
  const text = String(formData.get('text') ?? '').replace(/\r\n?/g, '\n').trim();
  const brand = await brandService.getById(brandId);
  await assertOwnsBrand(brand, 'approve');
  const back = `/brands/${brand.slug}`;
  let notice: string;
  let failed = false;
  try {
    const result = await postEngagementTask(brand.id, taskId, text);
    notice = result.message;
    failed = result.status !== 'POSTED';
  } catch (err) {
    if (!(err instanceof EngagementRefusedError)) console.error('[postEngagement]', brand.slug, err);
    notice = err instanceof Error ? err.message : String(err);
    failed = true;
  }
  revalidatePath(back);
  redirect(`${back}?${failed ? 'error' : 'notice'}=${encodeURIComponent(notice)}#talk`);
}

/** The comment review agent's on/off switch for one brand. Turning it on runs one round straight away. */
export async function setAutoEngage(formData: FormData) {
  const brandId = String(formData.get('brandId') ?? '');
  const on = formData.get('on') === '1';
  const brand = await brandService.getById(brandId);
  await assertOwnsBrand(brand, 'own');
  const back = `/brands/${brand.slug}`;
  await prisma.brand.update({ where: { id: brand.id }, data: { autoEngage: on } });
  let notice = on
    ? 'The review agent is on. It checks every draft and posts the good ones in your best hours.'
    : 'The review agent is off. Nothing is posted unless you press its button.';
  if (on) {
    const round = await reviewAndPostForBrand(brand.id).catch((err) => {
      console.error('[setAutoEngage]', brand.slug, err);
      return null;
    });
    if (round?.note) notice += ` ${round.note}`;
  }
  revalidatePath(back);
  redirect(`${back}?notice=${encodeURIComponent(notice)}#talk`);
}

/** Caption tests on a Human Studio brand (agents/experiments.ts). On by default; every caption still waits for approval. */
export async function setExperiments(formData: FormData) {
  const on = formData.get('on') === '1';
  const brand = await brandService.getById(String(formData.get('brandId') ?? ''));
  await assertOwnsBrand(brand, 'own');
  const back = `/brands/${brand.slug}`;
  await prisma.brand.update({ where: { id: brand.id }, data: { experimentsOff: !on } });
  const notice = on ? 'Caption tests are on.' : 'Caption tests are off. New captions are written the usual way.';
  revalidatePath(back);
  redirect(`${back}?notice=${encodeURIComponent(notice)}#tests`);
}

/** Saves the marketing guide as the person left it in the form. From then on this brand's writers read it. */
export async function saveMarketingGuide(formData: FormData) {
  const brand = await brandService.getById(String(formData.get('brandId') ?? ''));
  await assertOwnsBrand(brand, 'setup');
  const back = `/brands/${brand.slug}`;
  const guide = brand.contentMode === 'DRIVE_LIBRARY' ? toGuide(Object.fromEntries(formData)) : null;
  if (!guide) redirect(`${back}?error=${encodeURIComponent('Say what the brand sells before saving the guide.')}#guide`);
  await saveGuide(brand.id, guide);
  revalidatePath(back);
  redirect(`${back}?notice=${encodeURIComponent('Marketing guide saved. New captions, replies and ad words now follow it.')}#guide`);
}

/** Asks for a fresh suggestion. The guide in use stays as it is until someone saves the new one. */
export async function suggestMarketingGuide(formData: FormData) {
  const brand = await brandService.getById(String(formData.get('brandId') ?? ''));
  await assertOwnsBrand(brand, 'setup');
  const back = `/brands/${brand.slug}`;
  const written = await draftGuide(brand.id).catch(() => false);
  revalidatePath(back);
  redirect(
    written
      ? `${back}?notice=${encodeURIComponent('A new suggestion is ready. Check it, then save it.')}#guide`
      : `${back}?error=${encodeURIComponent('No suggestion could be written just now. Try again later, or fill the guide in yourself.')}#guide`,
  );
}

/** The earned-freedom switch on a Human Studio brand. Off by default; only the owner turns it on. */
export async function setEarnedFreedom(formData: FormData) {
  const brandId = String(formData.get('brandId') ?? '');
  const on = formData.get('on') === '1';
  const brand = await brandService.getById(brandId);
  await assertOwnsBrand(brand, 'own');
  const back = `/brands/${brand.slug}`;
  await prisma.brand.update({ where: { id: brand.id }, data: { earnedFreedom: on && brand.contentMode === 'DRIVE_LIBRARY' } });
  const notice = on
    ? 'Earned freedom is on. Once the agents have earned your trust here, the manager may approve one strong video a day, always 12 hours before it posts so you can stop it.'
    : 'Earned freedom is off. Nothing goes out without your approval.';
  revalidatePath(back);
  redirect(`${back}?notice=${encodeURIComponent(notice)}#freedom`);
}

/** "Mark as posted" on a post the watchdog found live on the account. Only corrects our own record. */
export async function markFoundPost(formData: FormData) {
  const { accountId } = await requirePermission('approve');
  if (accountId) await confirmFoundPost(accountId, String(formData.get('issueId') ?? ''));
  revalidatePath('/');
}

/** "Hide" on something the watchdog found. Changes nothing else; it comes back only if the problem does. */
export async function dismissWatchdog(formData: FormData) {
  const { accountId } = await requirePermission('approve');
  if (accountId) await dismissWatchdogIssue(accountId, String(formData.get('issueId') ?? ''));
  revalidatePath('/');
}

/** "Skip" or "I posted it" on a draft. Nothing is sent anywhere. */
export async function settleEngagement(formData: FormData) {
  const brandId = String(formData.get('brandId') ?? '');
  const taskId = String(formData.get('taskId') ?? '');
  const outcome = formData.get('outcome') === 'DONE_BY_HAND' ? 'DONE_BY_HAND' : 'SKIPPED';
  const brand = await brandService.getById(brandId);
  await assertOwnsBrand(brand, 'approve');
  const back = `/brands/${brand.slug}`;
  const done = await settleEngagementTask(brand.id, taskId, outcome);
  revalidatePath(back);
  redirect(
    `${back}?notice=${encodeURIComponent(done ? (outcome === 'DONE_BY_HAND' ? 'Marked as posted.' : 'Put aside.') : 'That one was already settled.')}#talk`,
  );
}

/** "Draft a comment" for a post link the owner pasted. Drafts only. */
export async function draftOutreachFromLink(formData: FormData) {
  const brandId = String(formData.get('brandId') ?? '');
  const link = String(formData.get('link') ?? '').slice(0, 500);
  const about = String(formData.get('about') ?? '').slice(0, 500);
  const brand = await brandService.getById(brandId);
  await assertOwnsBrand(brand, 'edit');
  const back = `/brands/${brand.slug}`;
  const result = await draftOutreachForLink(brand.id, link, about).catch((err) => {
    console.error('[draftOutreachFromLink]', brand.slug, err);
    return { ok: false, message: 'Could not draft a comment just now. Try again in a minute.' };
  });
  revalidatePath(back);
  redirect(`${back}?${result.ok ? 'notice' : 'error'}=${encodeURIComponent(result.message)}#talk`);
}

/** Creates a real rendered Human Studio video draft from an approved Sell Anything campaign brief. */
export async function createMarketplaceVideoDraft(formData:FormData){
 const sourceId=String(formData.get('sourceId')??'');
 const platformRaw=String(formData.get('platform')??'INSTAGRAM');
 const allowed=['INSTAGRAM','FACEBOOK','YOUTUBE','TIKTOK'];
 if(!sourceId||!allowed.includes(platformRaw))redirect('/brands/sell-anything/marketplace-studio?error=Invalid+campaign');
 const source=await prisma.contentItem.findUnique({where:{id:sourceId}});
 if(!source||!source.topic.startsWith('[SELL-ANYTHING:'))redirect('/brands/sell-anything/marketplace-studio?error=Campaign+not+found');
 const brand=await brandService.getById(source.brandId);await assertOwnsBrand(brand,'edit');
 if(brand.slug!=='sell-anything'||source.status!=='IDEA')redirect('/brands/sell-anything/marketplace-studio?error=Only+new+campaign+ideas+can+be+rendered');
 const manifest=(()=>{try{return JSON.parse(source.scriptText??'{}')}catch{return null}})();
 if(!manifest||manifest.source!=='Sell Anything.lk'||manifest.consent?.sellerGranted!==true||manifest.policy?.publishingAuthorized!==false)redirect('/brands/sell-anything/marketplace-studio?error=Consent+or+campaign+manifest+is+invalid');
 const platform=platformRaw as Platform;const enabled=JSON.parse(brand.enabledPlatforms) as Platform[];if(!enabled.includes(platform))redirect('/brands/sell-anything/marketplace-studio?error=That+platform+is+not+enabled+for+this+brand');
 const topic=String(manifest.listing?.title??source.topic).slice(0,160)+' — '+String(manifest.creativeBrief?.format??'social listing showcase').slice(0,80);
 const prompt=[ 'Create a truthful promotional video concept using only these verified listing facts. Do not invent features, condition, mileage, warranty, availability or claims.', 'Listing: '+topic, 'Description: '+String(manifest.listing?.description??'').slice(0,1000), 'Price: '+(manifest.listing?.priceLkr==null?'Contact seller':('LKR '+manifest.listing.priceLkr))+(manifest.listing?.priceNegotiable?' (negotiable)':''), 'Location: '+[manifest.listing?.city,manifest.listing?.district].filter(Boolean).join(', '), 'Seller-approved caption: '+String(source.caption??'').slice(0,1500), 'Creative direction: premium, cinematic, clear, trustworthy Sri Lankan marketplace showcase.', 'Do not show private contact details or private addresses. Human approval is mandatory.' ].join('\n');
 const {pipeline}=await buildAgentPipelineForBrand(brandArgs(brand));
 try{let item=await pipeline.intake(prompt,platform);item=await pipeline.generateScript(item.id);item=await pipeline.render(item.id);await pipeline.submitForApproval(item.id);await logActivity(item.id,'CEO','Created from Sell Anything marketplace campaign',String(manifest.listing?.title??topic));}
 catch(err){redirect('/brands/sell-anything/marketplace-studio?error='+encodeURIComponent(err instanceof Error?err.message:'Video rendering failed'));}
 revalidatePath('/brands/sell-anything/marketplace-studio');revalidatePath('/brands/sell-anything');redirect('/brands/sell-anything#review');
}

/** Renders a real photo-based marketplace showcase from seller-approved public listing images. */
export async function renderMarketplacePhotoShowcase(formData:FormData){
 const sourceId=String(formData.get('sourceId')??'');const aspect=String(formData.get('aspect')??'9:16');
 if(!sourceId||!['9:16','1:1','16:9'].includes(aspect))redirect('/brands/sell-anything/marketplace-studio?error=Invalid+showcase+request');
 const source=await prisma.contentItem.findUnique({where:{id:sourceId}});if(!source||!source.topic.startsWith('[SELL-ANYTHING:'))redirect('/brands/sell-anything/marketplace-studio?error=Campaign+not+found');
 const brand=await brandService.getById(source.brandId);await assertOwnsBrand(brand,'edit');if(brand.slug!=='sell-anything'||source.status!=='IDEA')redirect('/brands/sell-anything/marketplace-studio?error=Only+new+campaign+ideas+can+be+rendered');
 let manifest:any;try{manifest=JSON.parse(source.scriptText??'{}')}catch{redirect('/brands/sell-anything/marketplace-studio?error=Invalid+media+manifest')}
 if(manifest?.source!=='Sell Anything.lk'||manifest?.consent?.sellerGranted!==true||manifest?.policy?.publishingAuthorized!==false)redirect('/brands/sell-anything/marketplace-studio?error=Seller+consent+is+required');
 const refs=Array.isArray(manifest.media)?manifest.media.slice(0,8):[];if(!refs.length)redirect('/brands/sell-anything/marketplace-studio?error=No+listing+photos+available');
 const photos=[] as {bytes:Buffer;altText:string}[];let total=0;
 for(const ref of refs){let url:URL;try{url=new URL(ref.url)}catch{continue}if(url.protocol!=='https:'||url.username||url.password||!(url.hostname.endsWith('.public.blob.vercel-storage.com')||url.hostname==='sell-anything.baza-boutique.com'))continue;
  try{const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(12000)});if(!response.ok)continue;const type=response.headers.get('content-type')||'';if(!/^image\/(jpeg|png|webp)$/.test(type))continue;const len=Number(response.headers.get('content-length')||0);if(len>8*1024*1024)continue;const bytes=Buffer.from(await response.arrayBuffer());if(bytes.length>8*1024*1024||total+bytes.length>32*1024*1024)continue;const valid=(type.includes('jpeg')&&bytes[0]===0xff&&bytes[1]===0xd8)||(type.includes('png')&&bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))||(type.includes('webp')&&bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP');if(!valid)continue;photos.push({bytes,altText:String(ref.altText||manifest.listing?.title||'Listing photo')});total+=bytes.length;}catch{}
 }
 if(!photos.length)redirect('/brands/sell-anything/marketplace-studio?error=No+eligible+public+listing+photos+could+be+retrieved');
 try{const listingCategory=String(manifest.listing?.category||manifest.listing?.type||'general').toLowerCase();const categoryMap:Record<string,string>={car:'vehicle',cars:'vehicle',automotive:'vehicle',vehicle:'vehicle',vehicles:'vehicle',house:'property',land:'property',property:'property',real_estate:'property',jewellery:'jewelry',jewelry:'jewelry',electronics:'electronics',food:'food',restaurant:'food',business:'business',store:'business'};const category=categoryMap[listingCategory]||listingCategory;const priceLabel=manifest.listing?.priceLkr!=null?'LKR '+Number(manifest.listing.priceLkr).toLocaleString('en-LK'):null;const result=await renderListingPhotoVideo({brandSlug:brand.slug,contentId:source.id,title:String(manifest.listing?.title||'Sell Anything listing'),subtitle:[manifest.listing?.city,manifest.listing?.district].filter(Boolean).join(', '),photos,aspect:aspect as '9:16'|'1:1'|'16:9',category,priceLabel});if(!result.url)redirect('/brands/sell-anything/marketplace-studio?error=Video+rendered+but+Blob+storage+is+not+configured');manifest.photoShowcase={url:result.url,aspect:result.aspect,seconds:result.seconds,bytes:result.bytes,template:result.template,category:result.category,createdAt:new Date().toISOString(),humanApprovalRequired:true,published:false};await prisma.contentItem.update({where:{id:source.id},data:{scriptText:JSON.stringify(manifest)}});await logActivity(source.id,'CEO','Rendered listing photo showcase',result.aspect+' · '+photos.length+' photos');}
 catch(err){redirect('/brands/sell-anything/marketplace-studio?error='+encodeURIComponent(err instanceof Error?err.message:'Photo showcase render failed'));}
 revalidatePath('/brands/sell-anything/marketplace-studio');redirect('/brands/sell-anything/marketplace-studio');
}
