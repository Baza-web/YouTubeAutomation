'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import type { Platform, Audience, ContentMode, ContentStatus } from '@baza/shared';
import { PLATFORMS } from '@baza/shared';
import {
  prisma,
  brandService,
  moodboardService,
  buildAgentPipelineForBrand,
  socialConnectionService,
  syncDriveQueue,
  polishDriveClip,
  uploadDriveLibraryClip,
  logActivity,
  CONNECTABLE_PLATFORMS,
  SKILL_PACKS,
} from '@baza/api';
import type { ConnectablePlatform, MoodboardContext } from '@baza/api';
import { resolveRequestAccountId } from '../lib/account-context';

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
async function assertOwnsBrand(brand: { accountId: string }): Promise<void> {
  const requestAccountId = await resolveRequestAccountId();
  if (brand.accountId !== requestAccountId) {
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

  const accountId = await resolveRequestAccountId();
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

  await assertOwnsBrand(await brandService.getById(brandId));
  await brandService.update(brandId, { name, niche, audience, renderStyle, useAiBackground, driveFolderId, enabledPlatforms });
  revalidatePath('/');
}

/**
 * Deletes a brand: best-effort revokes its upstream Composio connections,
 * then removes the brand and everything scoped to it (content items,
 * approval/publish history, social connections). Irreversible, so the form
 * requires typing the brand's slug back to confirm before this runs.
 */
export async function deleteBrand(formData: FormData) {
  const brandId = String(formData.get('brandId') ?? '');
  const confirmSlug = String(formData.get('confirmSlug') ?? '').trim();
  if (!brandId) redirect(`/?error=${encodeURIComponent('Missing brand id')}`);

  const brand = await prisma.brand.findUnique({ where: { id: brandId } });
  if (!brand) redirect(`/?error=${encodeURIComponent('Brand not found')}`);
  await assertOwnsBrand(brand!);
  if (confirmSlug !== brand!.slug) {
    redirect(`/?error=${encodeURIComponent(`Type "${brand!.slug}" exactly to confirm deleting "${brand!.name}"`)}`);
  }

  if (socialConnectionService.isConfigured) {
    for (const platform of CONNECTABLE_PLATFORMS) {
      await socialConnectionService.disconnect(brandId, platform).catch(() => undefined);
    }
  }

  await brandService.delete(brandId);
  revalidatePath('/');
}

/**
 * Saves the folder picked in the click-in Drive folder browser (DriveFolderBrowser)
 * without requiring the full "Edit this brand" form — only driveFolderId changes,
 * everything else on the brand is carried over as-is.
 */
export async function setDriveFolder(formData: FormData) {
  const brandId = String(formData.get('brandId') ?? '');
  const driveFolderId = String(formData.get('driveFolderId') ?? '').trim() || undefined;
  const folderName = String(formData.get('folderName') ?? '').trim();
  if (!brandId) redirect(`/?error=${encodeURIComponent('Missing brand id')}`);

  const brand = await brandService.getById(brandId);
  await assertOwnsBrand(brand);
  await brandService.update(brandId, {
    name: brand.name,
    niche: brand.niche,
    audience: brand.audience as Audience,
    renderStyle: brand.renderStyle ?? undefined,
    useAiBackground: brand.useAiBackground,
    driveFolderId,
    enabledPlatforms: JSON.parse(brand.enabledPlatforms),
  });
  revalidatePath(`/brands/${brand.slug}`);
  redirect(
    `/brands/${brand.slug}?notice=${encodeURIComponent(
      driveFolderId ? `Now pulling from "${folderName || 'that folder'}".` : 'Drive folder cleared.',
    )}`,
  );
}

/**
 * Drive library ingestion is capped per manual sync so one click can't run
 * long enough to hit the route's time budget. Lowered from 5 once each
 * ingestion also ran a real ffmpeg polish pass (drive-clip-polish.ts) —
 * a few extra clicks is a fine trade for never timing out mid-sync.
 */
const MAX_DRIVE_LIBRARY_INGEST_PER_SYNC = 2;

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
  await assertOwnsBrand(brand);
  if (!brand.driveFolderId) {
    redirect(`/brands/${brand.slug}?error=${encodeURIComponent('Pick a Drive folder below first, then sync.')}`);
  }

  const connected = socialConnectionService.isConfigured
    ? await socialConnectionService.getConnectedAccount(brandId, 'GOOGLE_DRIVE')
    : null;
  if (!connected) {
    redirect(`/brands/${brand.slug}?error=${encodeURIComponent('Connect Google Drive first, then sync.')}`);
  }

  const added = await syncDriveQueue(
    { id: brand.id, slug: brand.slug, driveFolderId: brand.driveFolderId! },
    connected!.composioConnectedAccountId,
  );

  if (brand.contentMode !== 'DRIVE_LIBRARY' && brand.contentMode !== 'DRIVE_AUTO_POST') {
    redirect(
      `/brands/${brand.slug}?notice=${encodeURIComponent(
        added > 0
          ? `Found ${added} new video${added === 1 ? '' : 's'} in your Drive folder — queued for rendering.`
          : 'No new videos found in that Drive folder (already queued, or none there yet).',
      )}`,
    );
  }

  if (brand.contentMode === 'DRIVE_AUTO_POST' && brand.autoPostPaused) {
    redirect(
      `/brands/${brand.slug}?notice=${encodeURIComponent(
        `Found ${added} new video${added === 1 ? '' : 's'} — Auto Post is paused for this brand, so nothing was ingested. Resume it below first.`,
      )}`,
    );
  }

  const enabledPlatforms: Platform[] = JSON.parse(brand.enabledPlatforms);
  const platform = enabledPlatforms[0];
  const { driveLibrary, driveAutoPost } = await buildAgentPipelineForBrand(brandArgs(brand));

  let ingested = 0;
  try {
    for (let i = 0; i < MAX_DRIVE_LIBRARY_INGEST_PER_SYNC; i++) {
      const item =
        brand.contentMode === 'DRIVE_AUTO_POST' ? await driveAutoPost.ingestNext() : await driveLibrary.ingestNext(platform);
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
        ? brand.contentMode === 'DRIVE_AUTO_POST'
          ? `${ingested} new video${ingested === 1 ? '' : 's'} captioned and posted automatically — check below.`
          : `${ingested} new video${ingested === 1 ? '' : 's'} captioned and waiting for your approval below.`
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
  await assertOwnsBrand(brand);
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
  await assertOwnsBrand(brand);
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
  redirect(`/brands/${brand.slug}?notice=${encodeURIComponent('Regenerated with your wording — check the preview below before you approve.')}`);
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
  if (!id || !assetPath) return { error: 'Missing content item or uploaded file' };

  const contentItem = await prisma.contentItem.findUnique({ where: { id } });
  if (!contentItem) return { error: `No content item "${id}"` };

  const brand = await brandService.getById(contentItem.brandId);
  const requestAccountId = await resolveRequestAccountId();
  if (brand.accountId !== requestAccountId) return { error: 'Brand not found' };

  const { contentRepo } = await buildAgentPipelineForBrand(brandArgs(brand));
  await contentRepo.setStatus(id, contentItem.status as ContentStatus, { assetPath });
  await logActivity(id, 'Video Editor', 'Replaced with a manually edited export', 'Uploaded from FreeCut (Human Studio editor)');

  revalidatePath(`/brands/${brand.slug}`);
  return {};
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

  await assertOwnsBrand(await brandService.getById(brandId));
  await moodboardService.upsert(brandId, { toneNotes, contentPillars, competitorLinks, referenceImageUrls });
  revalidatePath('/');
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
  await assertOwnsBrand(brand);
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
  await assertOwnsBrand(brand);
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
  await assertOwnsBrand(brand);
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
  const caption = String(formData.get('caption') ?? '').trim();
  const scriptText = String(formData.get('scriptText') ?? '').trim();
  if (!id || !topic) redirect(`/?error=${encodeURIComponent('Topic is required')}`);

  const contentItem = await prisma.contentItem.findUnique({ where: { id } });
  if (!contentItem) redirect(`/?error=${encodeURIComponent(`No content item "${id}"`)}`);

  const brand = await brandService.getById(contentItem!.brandId);
  await assertOwnsBrand(brand);
  const { contentRepo, pipeline } = await buildAgentPipelineForBrand(brandArgs(brand));
  const scriptChanged = scriptText.length > 0 && scriptText !== (contentItem!.scriptText ?? '');

  try {
    await contentRepo.update(id, { topic, caption, ...(scriptChanged ? { scriptText } : {}) });
    await logActivity(
      id,
      'CEO',
      scriptChanged ? 'Edited the script by hand' : 'Edited the topic/caption by hand',
      topic,
    );
    if (scriptChanged) {
      await pipeline.render(id);
      await pipeline.submitForApproval(id);
    }
  } catch (err) {
    redirect(`/?error=${encodeURIComponent(err instanceof Error ? err.message : String(err))}`);
  }

  revalidatePath('/');
}

/** Disconnects a brand's platform account — revokes upstream via Composio, then clears the local row. */
export async function disconnectSocialConnection(formData: FormData) {
  const brandId = String(formData.get('brandId') ?? '');
  const platform = String(formData.get('platform') ?? '') as ConnectablePlatform;
  if (!brandId || !platform) redirect(`/?error=${encodeURIComponent('Missing brand or platform')}`);

  await assertOwnsBrand(await brandService.getById(brandId));
  try {
    await socialConnectionService.disconnect(brandId, platform);
  } catch (err) {
    redirect(`/?error=${encodeURIComponent(err instanceof Error ? err.message : String(err))}`);
  }

  revalidatePath('/');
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
  await assertOwnsBrand(brand);
  const { pipeline } = await buildAgentPipelineForBrand(brandArgs(brand));

  try {
    await pipeline.renderAndSubmit(id);
  } catch (err) {
    redirect(`/?error=${encodeURIComponent(err instanceof Error ? err.message : String(err))}`);
  }

  revalidatePath('/');
}

/** Mirrors agent:approve — the one mandatory human gate. */
export async function decideApproval(formData: FormData) {
  const id = String(formData.get('id') ?? '');
  const decision = formData.get('reject') === 'true' ? 'REJECTED' : 'APPROVED';
  const decidedBy = String(formData.get('decidedBy') ?? 'operator').trim() || 'operator';
  const note = String(formData.get('note') ?? '').trim() || undefined;
  // From a <input type="datetime-local"> — "YYYY-MM-DDTHH:mm", no timezone.
  // Treated as UTC (the field is labeled as such in the UI) so it's a
  // deterministic, documented interpretation rather than silently depending
  // on whatever timezone the server happens to run in.
  const scheduledForRaw = String(formData.get('scheduledFor') ?? '').trim();
  const scheduledFor = scheduledForRaw ? new Date(`${scheduledForRaw}:00Z`) : undefined;
  if (scheduledFor && Number.isNaN(scheduledFor.getTime())) {
    redirect(`/?error=${encodeURIComponent('Invalid scheduled publish time')}`);
  }
  if (!id) redirect(`/?error=${encodeURIComponent('Missing content item id')}`);

  const contentItem = await prisma.contentItem.findUnique({ where: { id } });
  if (!contentItem) redirect(`/?error=${encodeURIComponent(`No content item "${id}"`)}`);

  const brand = await brandService.getById(contentItem!.brandId);
  await assertOwnsBrand(brand);
  const { approval } = await buildAgentPipelineForBrand(brandArgs(brand));

  try {
    await approval.decide(id, decision, decidedBy, note, scheduledFor);
  } catch (err) {
    redirect(`/?error=${encodeURIComponent(err instanceof Error ? err.message : String(err))}`);
  }

  revalidatePath('/');
}

/** Mirrors agent:publish — only runs past ContentPipelineService's own APPROVED check. */
export async function publishContent(formData: FormData) {
  const id = String(formData.get('id') ?? '');
  if (!id) redirect(`/?error=${encodeURIComponent('Missing content item id')}`);

  const contentItem = await prisma.contentItem.findUnique({ where: { id } });
  if (!contentItem) redirect(`/?error=${encodeURIComponent(`No content item "${id}"`)}`);

  const brand = await brandService.getById(contentItem!.brandId);
  await assertOwnsBrand(brand);
  const { pipeline } = await buildAgentPipelineForBrand(brandArgs(brand));

  try {
    await pipeline.publish(id);
  } catch (err) {
    redirect(`/?error=${encodeURIComponent(err instanceof Error ? err.message : String(err))}`);
  }

  revalidatePath('/');
}
