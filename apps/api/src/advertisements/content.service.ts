import { Prisma } from '@prisma/client';
import { prisma } from '../prisma/client.js';
import { AdAccessError, AdRuleError, assertCan, brandFor, type AdActor } from './access.js';
import { audit } from './audit.js';
import { adGateways, type DriveEntry, type SocialPost } from './gateways.js';

/**
 * The advertising content library: four sources, one list of picked assets.
 *
 *  - Google Drive folders, several per brand, through the brand's own Drive
 *    connection. A file can only be browsed or picked when it sits inside one
 *    of that brand's registered folders.
 *  - Published posts on the brand's own connected Instagram / Facebook.
 *  - Pasted post addresses (post-url.service.ts).
 *  - The Content Engine's own videos (ContentItem), by id; nothing is copied.
 */

/** Reads a Drive folder id from a pasted link or a bare id. */
export function parseDriveFolderRef(input: string): string | null {
  const value = input.trim();
  const fromUrl = value.match(/\/folders\/([A-Za-z0-9_-]{10,})/) ?? value.match(/[?&]id=([A-Za-z0-9_-]{10,})/);
  if (fromUrl) return fromUrl[1]!;
  return /^[A-Za-z0-9_-]{10,}$/.test(value) ? value : null;
}

export async function listContentSources(actor: AdActor, brandId: string) {
  await brandFor(actor, brandId);
  return prisma.adContentSource.findMany({ where: { brandId, removedAt: null }, orderBy: { createdAt: 'asc' } });
}

export async function addDriveFolder(actor: AdActor, brandId: string, input: { folder: string; name?: string; category?: string }) {
  const brand = await brandFor(actor, brandId, 'sources.manage');
  const folderId = parseDriveFolderRef(input.folder);
  if (!folderId) throw new AdRuleError('Paste a Google Drive folder link or its id.');
  const { drive } = adGateways();
  const connection = await drive.connectionFor(brand.id);
  if (!connection) throw new AdRuleError('Google Drive is not connected for this brand. Connect it in the brand’s Setup tab first.');
  // Proves the brand's own Drive sign-in can open the folder.
  const folder = await drive.get(brand.slug, connection.connectedAccountId, folderId).catch(() => null);
  if (!folder) throw new AdRuleError('This brand’s Google Drive sign-in cannot open that folder. Check the link, or share the folder with that Google account.');
  if (!folder.isFolder) throw new AdRuleError('That link is a file, not a folder.');
  const row = await prisma.adContentSource.upsert({
    where: { brandId_kind_externalId: { brandId, kind: 'GOOGLE_DRIVE_FOLDER', externalId: folderId } },
    create: {
      brandId,
      externalId: folderId,
      name: input.name?.trim() || folder.name,
      category: input.category?.trim() || null,
      createdBy: actor.id,
      lastSyncAt: new Date(),
    },
    update: { removedAt: null, status: 'ACTIVE', name: input.name?.trim() || folder.name, category: input.category?.trim() || null, lastError: null },
  });
  await audit(actor, 'content_source.added', { type: 'AdContentSource', id: row.id, brandId }, { folderId, name: row.name });
  return row;
}

/** Stops using the folder here. Nothing in Drive is touched. */
export async function removeContentSource(actor: AdActor, sourceId: string) {
  const row = await prisma.adContentSource.findUnique({ where: { id: sourceId } });
  if (!row) throw new AdAccessError();
  await brandFor(actor, row.brandId, 'sources.manage');
  await prisma.adContentSource.update({ where: { id: sourceId }, data: { removedAt: new Date(), status: 'REMOVED' } });
  await audit(actor, 'content_source.removed', { type: 'AdContentSource', id: sourceId, brandId: row.brandId });
}

async function driveContext(actor: AdActor, brandId: string) {
  const brand = await brandFor(actor, brandId, 'content.browse');
  const { drive } = adGateways();
  const connection = await drive.connectionFor(brand.id);
  if (!connection) throw new AdRuleError('Google Drive is not connected for this brand.');
  const sources = await prisma.adContentSource.findMany({ where: { brandId, removedAt: null, kind: 'GOOGLE_DRIVE_FOLDER' } });
  return { brand, drive, connectedAccountId: connection.connectedAccountId, rootIds: new Set(sources.map((s) => s.externalId)) };
}

/**
 * True when the file or folder sits inside one of the brand's registered
 * folders (checked by walking up its parents in Drive itself).
 */
async function insideSources(ctx: Awaited<ReturnType<typeof driveContext>>, entry: DriveEntry): Promise<boolean> {
  if (ctx.rootIds.has(entry.id)) return true;
  let parents = entry.parents ?? [];
  for (let depth = 0; depth < 8 && parents.length > 0; depth++) {
    if (parents.some((p) => ctx.rootIds.has(p))) return true;
    const up = await ctx.drive.get(ctx.brand.slug, ctx.connectedAccountId, parents[0]!).catch(() => null);
    parents = up?.parents ?? [];
  }
  return false;
}

/** Lists a registered folder, or a folder inside one. Anything else is "not found". */
export async function browseDriveFolder(actor: AdActor, brandId: string, folderId: string) {
  const ctx = await driveContext(actor, brandId);
  const folder = await ctx.drive.get(ctx.brand.slug, ctx.connectedAccountId, folderId).catch(() => null);
  if (!folder || !folder.isFolder || !(await insideSources(ctx, folder))) throw new AdAccessError();
  const entries = await ctx.drive.list(ctx.brand.slug, ctx.connectedAccountId, folderId);
  return {
    folder: { id: folder.id, name: folder.name, isRoot: ctx.rootIds.has(folder.id), parentId: folder.parents?.[0] ?? null },
    folders: entries.filter((e) => e.isFolder),
    files: entries.filter((e) => !e.isFolder && /^(image|video)\//.test(e.mimeType)),
  };
}

/** A Drive file the brand may use, or "not found". Used by the preview route before it streams a thumbnail. */
export async function authorizedDriveFile(actor: AdActor, brandId: string, fileId: string) {
  const ctx = await driveContext(actor, brandId);
  const file = await ctx.drive.get(ctx.brand.slug, ctx.connectedAccountId, fileId).catch(() => null);
  if (!file || file.isFolder || !(await insideSources(ctx, file))) throw new AdAccessError();
  return file;
}

/** Published posts on the brand's own connected accounts. Read-only. */
export async function listSocialPosts(actor: AdActor, brandId: string, platform: 'INSTAGRAM' | 'FACEBOOK') {
  const brand = await brandFor(actor, brandId, 'content.browse');
  const { social } = adGateways();
  const connection = await social.connection(brand.id, platform);
  if (!connection.connected) return { connected: false, note: connection.note, posts: [] as SocialPost[] };
  const posts = await social.listPosts(brand, platform).catch(() => null);
  if (!posts) return { connected: true, note: 'The platform did not answer. Try again in a minute.', posts: [] as SocialPost[] };
  return { connected: true, note: `${posts.length} recent posts.`, posts };
}

/** The Content Engine's own finished videos for this brand (its existing media library). */
export async function listMediaLibrary(actor: AdActor, brandId: string) {
  await brandFor(actor, brandId, 'content.browse');
  return prisma.contentItem.findMany({
    where: { brandId, assetPath: { not: null }, status: { notIn: ['REJECTED'] } },
    select: { id: true, topic: true, caption: true, assetPath: true, status: true, platform: true, publishedUrl: true, createdAt: true },
    orderBy: { createdAt: 'desc' },
    take: 60,
  });
}

export interface PickAssetInput {
  sourceType: 'DRIVE' | 'SOCIAL_POST' | 'MEDIA_LIBRARY';
  sourceRef: string;
  platform?: 'INSTAGRAM' | 'FACEBOOK';
}

/**
 * Adds an asset to the brand's advertising library after checking, on the
 * server, that it really belongs to this brand's source.
 */
export async function pickAsset(actor: AdActor, brandId: string, input: PickAssetInput) {
  const brand = await brandFor(actor, brandId, 'creatives.edit');
  let record: { name: string; mediaType: string; sourceUrl: string | null; metadata: Record<string, unknown> };

  if (input.sourceType === 'DRIVE') {
    const file = await authorizedDriveFile(actor, brandId, input.sourceRef);
    record = {
      name: file.name,
      mediaType: file.mimeType.startsWith('video/') ? 'VIDEO' : file.mimeType.startsWith('image/') ? 'IMAGE' : 'UNKNOWN',
      sourceUrl: null, // private Drive links are never stored or shown publicly
      metadata: { mimeType: file.mimeType, size: file.size ?? null, modifiedTime: file.modifiedTime ?? null },
    };
  } else if (input.sourceType === 'SOCIAL_POST') {
    if (!input.platform) throw new AdRuleError('Which platform is the post on?');
    const { posts } = await listSocialPosts(actor, brandId, input.platform);
    const post = posts.find((p) => p.id === input.sourceRef);
    if (!post) throw new AdAccessError();
    record = {
      name: (post.caption || `${input.platform} post`).slice(0, 80),
      mediaType: post.mediaType === 'VIDEO' ? 'VIDEO' : post.mediaType === 'IMAGE' ? 'IMAGE' : 'UNKNOWN',
      sourceUrl: post.permalink,
      metadata: { platform: post.platform, productType: post.productType, publishedAt: post.publishedAt, thumbnailUrl: post.thumbnailUrl, pageId: post.pageId ?? null },
    };
  } else if (input.sourceType === 'MEDIA_LIBRARY') {
    const item = await prisma.contentItem.findUnique({ where: { id: input.sourceRef } });
    if (!item || item.brandId !== brand.id || !item.assetPath) throw new AdAccessError();
    record = {
      name: item.topic.slice(0, 80),
      mediaType: 'VIDEO',
      sourceUrl: item.assetPath,
      metadata: { contentItemId: item.id, status: item.status, caption: item.caption },
    };
  } else {
    throw new AdRuleError('Unknown content source.');
  }

  const row = await prisma.adAssetRef.upsert({
    where: { brandId_sourceType_sourceRef: { brandId, sourceType: input.sourceType, sourceRef: input.sourceRef } },
    create: {
      brandId,
      sourceType: input.sourceType,
      sourceRef: input.sourceRef,
      sourceUrl: record.sourceUrl,
      mediaType: record.mediaType,
      name: record.name,
      metadata: record.metadata as Prisma.InputJsonValue,
      createdBy: actor.id,
    },
    update: { name: record.name, mediaType: record.mediaType, sourceUrl: record.sourceUrl, metadata: record.metadata as Prisma.InputJsonValue },
  });
  await audit(actor, 'asset.picked', { type: 'AdAssetRef', id: row.id, brandId }, { sourceType: input.sourceType, sourceRef: input.sourceRef });
  return row;
}

export async function listAssets(actor: AdActor, brandId: string) {
  await brandFor(actor, brandId);
  return prisma.adAssetRef.findMany({ where: { brandId }, orderBy: { createdAt: 'desc' } });
}
