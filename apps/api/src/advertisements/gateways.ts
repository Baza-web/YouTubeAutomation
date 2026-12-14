import { Composio } from '@composio/core';
import { SocialConnectionService } from '../integration/social-connection.service.js';
import { asRecord, count, listAt, openAccountSession } from '../schedule/account-stats.js';

/**
 * The two outside systems the content library reads: Google Drive and the
 * brand's connected social accounts. Both go through the connections the
 * Content Engine already has (Composio), so nobody signs in twice, and both
 * are read-only. Tests swap them for fakes with setAdGateways().
 */

export interface DriveEntry {
  id: string;
  name: string;
  mimeType: string;
  isFolder: boolean;
  thumbnailLink?: string;
  size?: number;
  modifiedTime?: string;
  parents?: string[];
}

export interface DriveGateway {
  /** The brand's own Drive connection, or null when it has none. */
  connectionFor(brandId: string): Promise<{ connectedAccountId: string } | null>;
  list(brandSlug: string, connectedAccountId: string, folderId: string): Promise<DriveEntry[]>;
  get(brandSlug: string, connectedAccountId: string, fileId: string): Promise<DriveEntry | null>;
}

export interface SocialPost {
  platform: 'INSTAGRAM' | 'FACEBOOK';
  id: string;
  permalink: string | null;
  caption: string;
  mediaType: 'IMAGE' | 'VIDEO' | 'CAROUSEL' | 'UNKNOWN';
  productType: string | null; // FEED | REELS | STORY | AD ...
  mediaUrl: string | null;
  thumbnailUrl: string | null;
  publishedAt: string | null;
  likes: number | null;
  comments: number | null;
  /** Facebook: the Page the post is on. */
  pageId?: string;
  /** Instagram: the code in the post's address (instagram.com/p/<shortcode>). */
  shortcode?: string | null;
}

export interface SocialGateway {
  /** Whether the brand has a working connection to this platform, and what it is. */
  connection(brandId: string, platform: 'INSTAGRAM' | 'FACEBOOK'): Promise<{ connected: boolean; pageId?: string; note: string }>;
  listPosts(brand: { id: string; slug: string }, platform: 'INSTAGRAM' | 'FACEBOOK', limit?: number): Promise<SocialPost[]>;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([promise, new Promise<T>((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))]);
}

const FILE_FIELDS = 'id,name,mimeType,thumbnailLink,size,modifiedTime,parents';

function toEntry(file: Record<string, unknown>): DriveEntry | null {
  if (typeof file.id !== 'string' || typeof file.name !== 'string') return null;
  const mimeType = typeof file.mimeType === 'string' ? file.mimeType : '';
  return {
    id: file.id,
    name: file.name,
    mimeType,
    isFolder: mimeType === 'application/vnd.google-apps.folder',
    thumbnailLink: typeof file.thumbnailLink === 'string' ? file.thumbnailLink : undefined,
    size: file.size != null ? Number(file.size) : undefined,
    modifiedTime: typeof file.modifiedTime === 'string' ? file.modifiedTime : undefined,
    parents: Array.isArray(file.parents) ? (file.parents as unknown[]).filter((p): p is string => typeof p === 'string') : undefined,
  };
}

export class ComposioDriveGateway implements DriveGateway {
  async connectionFor(brandId: string) {
    if (!socialConnectionService.isConfigured) return null;
    const connected = await socialConnectionService.getConnectedAccount(brandId, 'GOOGLE_DRIVE').catch(() => null);
    return connected ? { connectedAccountId: connected.composioConnectedAccountId } : null;
  }

  private async session(brandSlug: string, connectedAccountId: string) {
    const apiKey = process.env.COMPOSIO_API_KEY;
    if (!apiKey) throw new Error('Drive is not configured on this server.');
    const composio = new Composio({ apiKey });
    return composio.create(brandSlug, { toolkits: ['googledrive'], connectedAccounts: { googledrive: connectedAccountId } });
  }

  async list(brandSlug: string, connectedAccountId: string, folderId: string): Promise<DriveEntry[]> {
    const session = await this.session(brandSlug, connectedAccountId);
    const result = await withTimeout(
      session.execute('GOOGLEDRIVE_FIND_FILE', {
        folder_id: folderId,
        q: "trashed = false and (mimeType = 'application/vnd.google-apps.folder' or mimeType contains 'image/' or mimeType contains 'video/')",
        fields: `files(${FILE_FIELDS})`,
        pageSize: 200,
        orderBy: 'folder,modifiedTime desc',
        supportsAllDrives: true,
        includeItemsFromAllDrives: true,
      }),
      20_000,
    );
    if (result.resultType !== 'completed') throw new Error('Drive did not answer.');
    return listAt(result.data, 'files').map(toEntry).filter((e): e is DriveEntry => !!e);
  }

  async get(brandSlug: string, connectedAccountId: string, fileId: string): Promise<DriveEntry | null> {
    const session = await this.session(brandSlug, connectedAccountId);
    const result = await withTimeout(
      session.execute('GOOGLEDRIVE_GET_FILE_METADATA', { fileId, fields: FILE_FIELDS, supportsAllDrives: true }),
      15_000,
    );
    if (result.resultType !== 'completed') return null;
    const data = asRecord(result.data);
    return data ? toEntry((asRecord(data.file) ?? data) as Record<string, unknown>) : null;
  }
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

export class ComposioSocialGateway implements SocialGateway {
  async connection(brandId: string, platform: 'INSTAGRAM' | 'FACEBOOK') {
    if (!socialConnectionService.isConfigured) return { connected: false, note: 'Social connections are not configured on this server.' };
    const connected = await socialConnectionService.getConnectedAccount(brandId, platform).catch(() => null);
    if (!connected) {
      return {
        connected: false,
        note:
          platform === 'FACEBOOK'
            ? 'Facebook is not connected for this brand, or no Facebook Page is picked. Connect it in the brand’s Setup tab.'
            : 'Instagram is not connected for this brand. Connect it in the brand’s Setup tab.',
      };
    }
    return { connected: true, pageId: connected.pageId, note: 'Connected.' };
  }

  async listPosts(brand: { id: string; slug: string }, platform: 'INSTAGRAM' | 'FACEBOOK', limit = 50): Promise<SocialPost[]> {
    const apiKey = process.env.COMPOSIO_API_KEY;
    if (!apiKey) return [];
    const connected = await socialConnectionService.getConnectedAccount(brand.id, platform).catch(() => null);
    if (!connected) return [];
    const session = await openAccountSession(platform, {
      apiKey,
      userId: connected.userId ?? brand.slug,
      connectedAccountId: connected.composioConnectedAccountId,
      pageId: connected.pageId,
    });
    if (!session) return [];

    if (platform === 'INSTAGRAM') {
      const answer = await withTimeout(
        session.execute('INSTAGRAM_GET_IG_USER_MEDIA', {
          ig_user_id: 'me',
          limit,
          fields: 'id,shortcode,caption,media_type,media_product_type,media_url,thumbnail_url,permalink,timestamp,like_count,comments_count',
        }),
        20_000,
      );
      return listAt(answer.data, 'data').flatMap((m) => {
        const id = text(m.id);
        if (!id) return [];
        const type = text(m.media_type);
        return [
          {
            platform: 'INSTAGRAM' as const,
            id,
            permalink: text(m.permalink),
            caption: text(m.caption) ?? '',
            mediaType: type === 'VIDEO' ? 'VIDEO' : type === 'IMAGE' ? 'IMAGE' : type === 'CAROUSEL_ALBUM' ? 'CAROUSEL' : 'UNKNOWN',
            productType: text(m.media_product_type),
            mediaUrl: text(m.media_url),
            thumbnailUrl: text(m.thumbnail_url) ?? (type === 'IMAGE' ? text(m.media_url) : null),
            publishedAt: text(m.timestamp),
            likes: m.like_count == null ? null : count(m.like_count),
            comments: m.comments_count == null ? null : count(m.comments_count),
            shortcode: text(m.shortcode),
          },
        ];
      });
    }

    if (!connected.pageId) return [];
    const answer = await withTimeout(
      session.execute('FACEBOOK_LIST_PUBLISHED_PAGE_POSTS', {
        page_id: connected.pageId,
        limit,
        fields: 'id,message,created_time,permalink_url,full_picture,attachments{media_type,type},reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0)',
      }),
      20_000,
    );
    return listAt(answer.data, 'data').flatMap((p) => {
      const id = text(p.id);
      if (!id) return [];
      const attachment = listAt(p.attachments, 'data')[0];
      const kind = text(attachment?.media_type) ?? text(attachment?.type) ?? '';
      return [
        {
          platform: 'FACEBOOK' as const,
          id,
          permalink: text(p.permalink_url),
          caption: text(p.message) ?? '',
          mediaType: /video/i.test(kind) ? 'VIDEO' : /photo|image/i.test(kind) ? 'IMAGE' : /album/i.test(kind) ? 'CAROUSEL' : 'UNKNOWN',
          productType: null,
          mediaUrl: null,
          thumbnailUrl: text(p.full_picture),
          publishedAt: text(p.created_time),
          likes: asRecord(asRecord(p.reactions)?.summary)?.total_count == null ? null : count(asRecord(asRecord(p.reactions)?.summary)?.total_count),
          comments: asRecord(asRecord(p.comments)?.summary)?.total_count == null ? null : count(asRecord(asRecord(p.comments)?.summary)?.total_count),
          pageId: connected.pageId,
        },
      ];
    });
  }
}

const socialConnectionService = new SocialConnectionService(process.env.COMPOSIO_API_KEY);

let drive: DriveGateway = new ComposioDriveGateway();
let social: SocialGateway = new ComposioSocialGateway();

export function adGateways(): { drive: DriveGateway; social: SocialGateway } {
  return { drive, social };
}

/** For tests: swap the outside systems for fakes. */
export function setAdGateways(next: { drive?: DriveGateway; social?: SocialGateway }): void {
  if (next.drive) drive = next.drive;
  if (next.social) social = next.social;
}
