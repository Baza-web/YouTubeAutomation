import { Composio } from '@composio/core';
import { AdAccessError, AdRuleError, type AdActor } from './access.js';
import { authorizedDriveFile, listSocialPosts } from './content.service.js';
import { adGateways } from './gateways.js';

/**
 * Getting the picked photo or video ready for Meta. Reading only: Drive files
 * are downloaded through the brand's own Drive connection and never moved,
 * changed or deleted; posts are read from the brand's own accounts.
 *
 * A photo is sent to Meta as bytes (Meta keeps its own copy). A video is
 * given to Meta as a link it fetches once: a short-lived download link for a
 * Drive file, the post's own media link, or the Content Engine's public file.
 */

export const MAX_IMAGE_BYTES = 30 * 1024 * 1024;

export type LaunchMedia =
  | { kind: 'IMAGE'; bytes: Buffer; fileName: string }
  | { kind: 'VIDEO'; url: string; fileName: string };

export interface LaunchMediaFetcher {
  /** A temporary download link for a Drive file, through the brand's Drive connection. */
  driveDownloadUrl(brand: { id: string; slug: string }, fileId: string): Promise<string | null>;
  fetchBytes(url: string, maxBytes: number): Promise<Buffer | null>;
}

class RealFetcher implements LaunchMediaFetcher {
  async driveDownloadUrl(brand: { id: string; slug: string }, fileId: string): Promise<string | null> {
    const apiKey = process.env.COMPOSIO_API_KEY;
    if (!apiKey) return null;
    const connection = await adGateways().drive.connectionFor(brand.id);
    if (!connection) return null;
    const session = await new Composio({ apiKey }).create(brand.slug, {
      toolkits: ['googledrive'],
      connectedAccounts: { googledrive: connection.connectedAccountId },
    });
    const result = await session.execute('GOOGLEDRIVE_DOWNLOAD_FILE', { fileId });
    if (result.resultType !== 'completed') return null;
    const url = (result.data as { downloaded_file_content?: { s3url?: string } } | undefined)?.downloaded_file_content?.s3url;
    return typeof url === 'string' && url.startsWith('https://') ? url : null;
  }

  async fetchBytes(url: string, maxBytes: number): Promise<Buffer | null> {
    const res = await fetch(url, { signal: AbortSignal.timeout(25_000) }).catch(() => null);
    if (!res || !res.ok) return null;
    const length = Number(res.headers.get('content-length') ?? 0);
    if (length > maxBytes) throw new AdRuleError('That photo is larger than Meta accepts (30 MB).');
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > maxBytes) throw new AdRuleError('That photo is larger than Meta accepts (30 MB).');
    return bytes;
  }
}

let fetcher: LaunchMediaFetcher = new RealFetcher();

/** Tests swap in a fake; null puts the real one back. */
export function setLaunchMediaFetcher(next: LaunchMediaFetcher | null): void {
  fetcher = next ?? new RealFetcher();
}

type Asset = { brandId: string; sourceType: string; sourceRef: string; sourceUrl: string | null; mediaType: string; name: string; metadata: unknown };

const fileNameOf = (name: string, kind: 'IMAGE' | 'VIDEO') => {
  const clean = name.replace(/[^\w.\- ]+/g, '').trim().slice(0, 60) || 'ad';
  return /\.\w{2,4}$/.test(clean) ? clean : `${clean}.${kind === 'IMAGE' ? 'jpg' : 'mp4'}`;
};

/**
 * Loads the asset after checking again, on the server, that it still belongs
 * to the brand's own sources. Never substitutes another file: if the picked
 * one cannot be read, it says so and stops.
 */
export async function loadLaunchMedia(actor: AdActor, brand: { id: string; slug: string }, asset: Asset): Promise<LaunchMedia> {
  if (asset.brandId !== brand.id) throw new AdAccessError();
  const kind = asset.mediaType === 'VIDEO' ? 'VIDEO' : asset.mediaType === 'IMAGE' ? 'IMAGE' : null;
  if (!kind) throw new AdRuleError('Meta needs a photo or a video; this file is neither.');
  const fileName = fileNameOf(asset.name, kind);

  let url: string | null = null;
  if (asset.sourceType === 'DRIVE') {
    await authorizedDriveFile(actor, brand.id, asset.sourceRef);
    url = await fetcher.driveDownloadUrl(brand, asset.sourceRef).catch(() => null);
    if (!url) throw new AdRuleError('The file could not be downloaded from Google Drive just now. Nothing more was sent; try again in a minute.');
  } else if (asset.sourceType === 'SOCIAL_POST') {
    const platform = ((asset.metadata ?? {}) as { platform?: string }).platform === 'FACEBOOK' ? 'FACEBOOK' : 'INSTAGRAM';
    const { posts } = await listSocialPosts(actor, brand.id, platform);
    const post = posts.find((p) => p.id === asset.sourceRef);
    if (!post) throw new AdRuleError('That post could not be found on the brand’s account any more.');
    url = post.mediaUrl;
    if (!url) throw new AdRuleError('The post’s photo or video could not be read. Pick it from Drive instead.');
  } else if (asset.sourceType === 'MEDIA_LIBRARY') {
    url = asset.sourceUrl;
    if (!url || !url.startsWith('https://')) throw new AdRuleError('This video has no public file yet.');
  } else {
    throw new AdRuleError('Unknown content source.');
  }

  if (kind === 'VIDEO') return { kind, url, fileName };
  const bytes = await fetcher.fetchBytes(url, MAX_IMAGE_BYTES);
  if (!bytes || bytes.length === 0) throw new AdRuleError('The photo could not be read just now. Nothing more was sent; try again in a minute.');
  return { kind, bytes, fileName };
}
