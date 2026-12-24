import { spawn } from 'node:child_process';
import { Composio } from '@composio/core';
import { prisma } from '../prisma/client.js';
import { logActivity } from '../activity/activity-log.service.js';
import { resolveFfmpegPath } from '../render/ffmpeg-path.js';
import { socialConnectionService } from '../bootstrap.js';
import { STORY_GRAPH_VERSION } from '../integration/facebook-page-story.js';
import { differenceHash, findDuplicateGroups, type DuplicateGroup, type OurVideo, type PlatformPost } from './duplicate-watch.js';

/**
 * Double-post Watch — the agent.
 *
 * Every run it looks at each brand that our app posted for recently, lists
 * that brand's own recent posts on YouTube / Instagram / Facebook (through
 * the brand's own connection, so one brand never sees another's account),
 * finds the same video posted more than once (see duplicate-watch.ts), keeps
 * the scheduled copy and deletes the extras. Where a platform does not let
 * apps delete (Instagram), it tells the owner on the video's card which
 * copies to delete by hand. Each extra copy is handled and reported once
 * (DuplicatePost).
 *
 * It only ever deletes posts on social accounts. It never touches Google
 * Drive or any file.
 */

type WatchedPlatform = 'YOUTUBE' | 'INSTAGRAM' | 'FACEBOOK';
const WATCHED: WatchedPlatform[] = ['YOUTUBE', 'INSTAGRAM', 'FACEBOOK'];
const PLATFORM_NAME: Record<WatchedPlatform, string> = { YOUTUBE: 'YouTube', INSTAGRAM: 'Instagram', FACEBOOK: 'Facebook' };

interface PlatformClient {
  list(since: Date): Promise<PlatformPost[]>;
  remove(post: PlatformPost): Promise<{ removed: boolean; why?: string }>;
}

export interface DuplicateWatchReport {
  brand: string;
  platform: WatchedPlatform;
  listed: number;
  error?: string;
  /** Check mode only: what was listed, so the owner can see why something was or wasn't grouped. */
  posts?: Array<{ id: string; kind: string; postedAt: string; text: string | null; picture: boolean; permalink: string | null }>;
  groups: Array<{
    contentItemId: string;
    kind: string;
    keep: { id: string; postedAt: string; permalink: string | null };
    extras: Array<{ id: string; postedAt: string; permalink: string | null; outcome: string }>;
  }>;
}

// ---------------------------------------------------------------- pictures

async function fetchBytes(url: string, maxBytes = 12 * 1024 * 1024): Promise<Buffer | null> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    if (!response.ok) return null;
    const bytes = Buffer.from(await response.arrayBuffer());
    return bytes.length > 0 && bytes.length <= maxBytes ? bytes : null;
  } catch {
    return null;
  }
}

/** First frame of a picture/video, shrunk to 9×8 grey, as a 64-bit fingerprint. */
export async function pictureFingerprint(url: string | null | undefined): Promise<bigint | null> {
  if (!url) return null;
  const bytes = await fetchBytes(url);
  if (!bytes) return null;
  const ffmpeg = await resolveFfmpegPath();
  return new Promise((resolve) => {
    const child = spawn(ffmpeg, ['-v', 'error', '-i', 'pipe:0', '-frames:v', '1', '-vf', 'scale=9:8:flags=area,format=gray', '-f', 'rawvideo', 'pipe:1']);
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => child.kill('SIGKILL'), 20_000);
    child.stdout.on('data', (c: Buffer) => chunks.push(c));
    child.on('error', () => {
      clearTimeout(timer);
      resolve(null);
    });
    child.on('close', () => {
      clearTimeout(timer);
      resolve(differenceHash(new Uint8Array(Buffer.concat(chunks))));
    });
    child.stdin.on('error', () => undefined);
    child.stdin.end(bytes);
  });
}

// ---------------------------------------------------------------- clients

type Session = Awaited<ReturnType<Composio['create']>>;

function query(params: Record<string, string>) {
  return Object.entries(params).map(([name, value]) => ({ in: 'query' as const, name, value }));
}

async function proxyGet(session: Session, toolkit: string, endpoint: string, params: Record<string, string>) {
  const result = await session.proxyExecute({ toolkit, endpoint, method: 'GET', parameters: query(params) });
  if (result.resultType !== 'completed') throw new Error(`${toolkit} ${endpoint} did not answer`);
  if (result.status >= 400) throw new Error(`${toolkit} ${endpoint} answered ${result.status}`);
  return result.data as Record<string, unknown>;
}

function youTubeClient(session: Session): PlatformClient {
  return {
    async list(since) {
      const channels = await proxyGet(session, 'youtube', '/channels', { part: 'contentDetails', mine: 'true' });
      const uploads = (channels.items as Array<{ contentDetails?: { relatedPlaylists?: { uploads?: string } } }> | undefined)?.[0]
        ?.contentDetails?.relatedPlaylists?.uploads;
      if (!uploads) return [];
      const items = await proxyGet(session, 'youtube', '/playlistItems', { part: 'snippet,contentDetails', playlistId: uploads, maxResults: '50' });
      const posts: PlatformPost[] = [];
      for (const item of (items.items as Array<Record<string, any>> | undefined) ?? []) {
        const id = item.contentDetails?.videoId as string | undefined;
        const at = new Date(item.contentDetails?.videoPublishedAt ?? item.snippet?.publishedAt ?? 0);
        if (!id || at < since) continue;
        posts.push({ id, postedAt: at, kind: 'VIDEO', text: item.snippet?.title ?? null, permalink: `https://youtube.com/watch?v=${id}` });
      }
      return posts;
    },
    async remove(post) {
      const result = await session.proxyExecute({ toolkit: 'youtube', endpoint: `/videos?id=${encodeURIComponent(post.id)}`, method: 'DELETE' });
      if (result.resultType === 'completed' && result.status < 400) return { removed: true };
      return { removed: false, why: `YouTube answered ${'status' in result ? String(result.status) : 'nothing'}` };
    },
  };
}

function instagramClient(session: Session): PlatformClient {
  let igUserId: string | null = null;
  async function userId(): Promise<string> {
    if (igUserId) return igUserId;
    const info = await session.execute('INSTAGRAM_GET_USER_INFO', { ig_user_id: 'me' });
    const id = info.data?.id as string | undefined;
    if (info.resultType !== 'completed' || !id) throw new Error('Instagram did not say which account this is');
    igUserId = id;
    return id;
  }
  return {
    async list(since) {
      const id = await userId();
      const posts: PlatformPost[] = [];
      const media = await proxyGet(session, 'instagram', `/${id}/media`, {
        fields: 'id,caption,timestamp,media_product_type,permalink',
        limit: '50',
      });
      for (const m of (media.data as Array<Record<string, any>> | undefined) ?? []) {
        const at = new Date(m.timestamp);
        if (at < since) continue;
        posts.push({ id: m.id, postedAt: at, kind: m.media_product_type === 'REELS' ? 'REEL' : 'POST', text: m.caption ?? null, permalink: m.permalink ?? null });
      }
      const stories = await proxyGet(session, 'instagram', `/${id}/stories`, { fields: 'id,timestamp,media_type,media_url,thumbnail_url,permalink' });
      for (const s of (stories.data as Array<Record<string, any>> | undefined) ?? []) {
        const at = new Date(s.timestamp);
        if (at < since) continue;
        posts.push({
          id: s.id,
          postedAt: at,
          kind: 'STORY',
          text: null,
          permalink: s.permalink ?? null,
          fingerprint: await pictureFingerprint(s.thumbnail_url ?? s.media_url),
        });
      }
      return posts;
    },
    async remove(post) {
      try {
        const result = await session.proxyExecute({ toolkit: 'instagram', endpoint: `/${post.id}`, method: 'DELETE' });
        if (result.resultType === 'completed' && result.status < 400) return { removed: true };
        return { removed: false, why: `Instagram answered ${'status' in result ? String(result.status) : 'nothing'}` };
      } catch (err) {
        return { removed: false, why: err instanceof Error ? err.message.slice(0, 200) : 'Instagram refused' };
      }
    },
  };
}

function facebookClient(session: Session, pageId: string): PlatformClient {
  let token: string | null = null;
  async function pageToken(): Promise<string> {
    if (token) return token;
    const page = await proxyGet(session, 'facebook', `/${pageId}`, { fields: 'access_token' });
    const value = page.access_token;
    if (typeof value !== 'string' || !value) throw new Error('Facebook did not give access to the Page');
    token = value;
    return value;
  }
  async function graph(path: string, params: Record<string, string>, method: 'GET' | 'DELETE' = 'GET') {
    const url = new URL(`https://graph.facebook.com/${STORY_GRAPH_VERSION}/${path}`);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    url.searchParams.set('access_token', await pageToken());
    const response = await fetch(url, { method, signal: AbortSignal.timeout(30_000) });
    const body = (await response.json().catch(() => ({}))) as Record<string, any>;
    return { ok: response.ok && !body.error, body };
  }
  return {
    async list(since) {
      const posts: PlatformPost[] = [];
      const seen = new Set<string>();
      const reels = await graph(`${pageId}/video_reels`, { fields: 'id,description,created_time,permalink_url', limit: '50' });
      for (const v of (reels.body.data as Array<Record<string, any>> | undefined) ?? []) {
        const at = new Date(v.created_time);
        if (at < since) continue;
        seen.add(v.id);
        posts.push({ id: v.id, postedAt: at, kind: 'REEL', text: v.description ?? null, permalink: v.permalink_url ? `https://www.facebook.com${v.permalink_url}` : null });
      }
      const videos = await graph(`${pageId}/videos`, { fields: 'id,description,created_time,permalink_url', limit: '50' });
      for (const v of (videos.body.data as Array<Record<string, any>> | undefined) ?? []) {
        const at = new Date(v.created_time);
        if (at < since || seen.has(v.id)) continue;
        posts.push({ id: v.id, postedAt: at, kind: 'POST', text: v.description ?? null, permalink: v.permalink_url ? `https://www.facebook.com${v.permalink_url}` : null });
      }
      const stories = await graph(`${pageId}/stories`, { fields: 'post_id,creation_time,media_type,media_id,url,status', limit: '50' });
      for (const s of (stories.body.data as Array<Record<string, any>> | undefined) ?? []) {
        const at = new Date(Number(s.creation_time) * 1000);
        if (at < since || s.status === 'ARCHIVED' || !s.post_id) continue;
        let picture: string | null = null;
        if (s.media_id) {
          const media = await graph(String(s.media_id), { fields: s.media_type === 'video' ? 'picture' : 'images' });
          picture = media.body.picture ?? media.body.images?.[0]?.source ?? null;
        }
        posts.push({ id: String(s.post_id), postedAt: at, kind: 'STORY', text: null, permalink: s.url ?? null, fingerprint: await pictureFingerprint(picture) });
      }
      return posts;
    },
    async remove(post) {
      const result = await graph(post.id, {}, 'DELETE');
      if (result.ok) return { removed: true };
      return { removed: false, why: String(result.body.error?.message ?? 'Facebook refused').slice(0, 200) };
    },
  };
}

async function clientFor(brandId: string, platform: WatchedPlatform, apiKey: string): Promise<PlatformClient | null> {
  const connected = await socialConnectionService.getConnectedAccount(brandId, platform);
  if (!connected) return null;
  const composio = new Composio({ apiKey });
  const toolkit = platform.toLowerCase();
  const brand = await prisma.brand.findUnique({ where: { id: brandId }, select: { slug: true } });
  const session = await composio.create(connected.userId ?? brand?.slug ?? brandId, {
    toolkits: [toolkit],
    connectedAccounts: { [toolkit]: connected.composioConnectedAccountId },
  });
  if (platform === 'YOUTUBE') return youTubeClient(session);
  if (platform === 'INSTAGRAM') return instagramClient(session);
  return connected.pageId ? facebookClient(session, connected.pageId) : null;
}

/** Reads one brand's own recent posts on one social. Changes nothing there. Null when it is not connected. */
export async function listOwnPosts(brandId: string, platform: string, since: Date): Promise<PlatformPost[] | null> {
  const apiKey = process.env.COMPOSIO_API_KEY;
  const watched = WATCHED.find((name) => name === platform);
  if (!apiKey || !watched || !socialConnectionService.isConfigured) return null;
  const client = await clientFor(brandId, watched, apiKey);
  return client ? client.list(since) : null;
}

// ---------------------------------------------------------------- the agent

function parsePlacements(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const value = JSON.parse(raw);
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

export interface DuplicateWatchOptions {
  /** false = only report what it would do (owner check). */
  apply: boolean;
  lookbackHours?: number;
  /** Only these brands (slugs). */
  brandSlugs?: string[];
  /** For tests: replaces the real platform connections. */
  clientFor?: (brandId: string, platform: WatchedPlatform) => Promise<PlatformClient | null>;
}

export async function runDuplicateWatch(options: DuplicateWatchOptions): Promise<DuplicateWatchReport[]> {
  const since = new Date(Date.now() - (options.lookbackHours ?? 26) * 60 * 60 * 1000);
  const apiKey = process.env.COMPOSIO_API_KEY;
  const getClient =
    options.clientFor ?? (apiKey && socialConnectionService.isConfigured ? (b: string, p: WatchedPlatform) => clientFor(b, p, apiKey) : null);
  if (!getClient) return [];

  const items = await prisma.contentItem.findMany({
    where: {
      platform: { in: WATCHED },
      status: { in: ['PUBLISHED', 'FAILED', 'APPROVED'] },
      OR: [{ publishLogs: { some: { publishedAt: { gte: since } } } }, { updatedAt: { gte: since }, status: { in: ['PUBLISHED', 'FAILED'] } }],
      ...(options.brandSlugs ? { brand: { slug: { in: options.brandSlugs } } } : {}),
    },
    select: {
      id: true,
      brandId: true,
      platform: true,
      topic: true,
      caption: true,
      placements: true,
      scheduledFor: true,
      updatedAt: true,
      brand: { select: { slug: true } },
      publishLogs: { select: { externalId: true } },
    },
  });

  const byBrandPlatform = new Map<string, typeof items>();
  for (const item of items) {
    const key = `${item.brandId}|${item.platform}`;
    byBrandPlatform.set(key, [...(byBrandPlatform.get(key) ?? []), item]);
  }

  const reports: DuplicateWatchReport[] = [];
  for (const [key, group] of byBrandPlatform) {
    const [brandId, platformRaw] = key.split('|');
    const platform = platformRaw as WatchedPlatform;
    const report: DuplicateWatchReport = { brand: group[0].brand.slug, platform, listed: 0, groups: [] };
    reports.push(report);
    try {
      const client = await getClient(brandId, platform);
      if (!client) {
        report.error = 'not connected';
        continue;
      }
      const posts = await client.list(since);
      report.listed = posts.length;
      if (!options.apply) {
        report.posts = posts.map((p) => ({
          id: p.id,
          kind: p.kind,
          postedAt: p.postedAt.toISOString(),
          text: p.text ? p.text.slice(0, 60) : null,
          picture: typeof p.fingerprint === 'bigint',
          permalink: p.permalink,
        }));
      }
      const ours: OurVideo[] = group.map((item) => ({
        contentItemId: item.id,
        topic: item.topic,
        caption: item.caption,
        placements: parsePlacements(item.placements),
        dueAt: item.scheduledFor ?? item.updatedAt,
        sentIds: item.publishLogs.map((l) => l.externalId).filter((id): id is string => Boolean(id)),
      }));
      for (const found of findDuplicateGroups(posts, ours)) {
        report.groups.push(await handleGroup(brandId, platform, found, client, options.apply));
      }
    } catch (err) {
      report.error = err instanceof Error ? err.message.slice(0, 300) : String(err);
      console.error('[duplicate-watch]', report.brand, platform, err);
    }
  }
  return reports;
}

async function handleGroup(
  brandId: string,
  platform: WatchedPlatform,
  group: DuplicateGroup,
  client: PlatformClient,
  apply: boolean,
): Promise<DuplicateWatchReport['groups'][number]> {
  const extras: DuplicateWatchReport['groups'][number]['extras'] = [];
  const removed: string[] = [];
  const byHand: string[] = [];
  for (const extra of group.extras) {
    const externalId = `${platform}:${extra.id}`;
    const already = await prisma.duplicatePost.findUnique({ where: { externalId } });
    if (already) {
      extras.push({ id: extra.id, postedAt: extra.postedAt.toISOString(), permalink: extra.permalink, outcome: `already ${already.status}` });
      continue;
    }
    if (!apply) {
      extras.push({ id: extra.id, postedAt: extra.postedAt.toISOString(), permalink: extra.permalink, outcome: 'would remove' });
      continue;
    }
    const result = await client.remove(extra);
    await prisma.duplicatePost.create({
      data: {
        brandId,
        contentItemId: group.contentItemId,
        platform,
        kind: group.kind,
        externalId,
        permalink: extra.permalink,
        postedAt: extra.postedAt,
        status: result.removed ? 'REMOVED' : 'NEEDS_HAND',
        note: result.why ?? null,
      },
    });
    if (result.removed) removed.push(extra.id);
    else byHand.push(extra.permalink ?? extra.id);
    extras.push({ id: extra.id, postedAt: extra.postedAt.toISOString(), permalink: extra.permalink, outcome: result.removed ? 'removed' : `needs hand: ${result.why ?? ''}` });
    // Platforms limit how fast deletes can come.
    await new Promise((r) => setTimeout(r, 1000));
  }

  const where = `${PLATFORM_NAME[platform]}${group.kind === 'STORY' ? ' Stories' : group.kind === 'REEL' ? ' Reels' : ''}`;
  const kept = group.keep.permalink ? ` Kept: ${group.keep.permalink}` : '';
  if (removed.length > 0) {
    await logActivity(
      group.contentItemId,
      'Double-post Watch',
      `Removed ${removed.length} extra ${removed.length === 1 ? 'copy' : 'copies'} on ${where}`,
      `The same video had gone up more than once. The scheduled copy stays.${kept}`,
    );
  }
  if (byHand.length > 0) {
    await logActivity(
      group.contentItemId,
      'Double-post Watch',
      `${byHand.length} extra ${byHand.length === 1 ? 'copy' : 'copies'} on ${where} — please delete by hand`,
      `${PLATFORM_NAME[platform]} does not let apps delete ${group.kind === 'STORY' ? 'Stories' : 'posts'}, so delete these in the app: ${byHand.join(' · ')}.${kept}`,
    );
  }
  return {
    contentItemId: group.contentItemId,
    kind: group.kind,
    keep: { id: group.keep.id, postedAt: group.keep.postedAt.toISOString(), permalink: group.keep.permalink },
    extras,
  };
}
