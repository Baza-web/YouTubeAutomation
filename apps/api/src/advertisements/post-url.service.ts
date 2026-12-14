import { Prisma } from '@prisma/client';
import { prisma } from '../prisma/client.js';
import { AdAccessError, brandFor, type AdActor } from './access.js';
import { audit } from './audit.js';
import { adGateways, type SocialPost } from './gateways.js';

/**
 * "Use an existing published post": a pasted address is read, looked up on
 * the brand's OWN connected account through the official API, and checked
 * for promotion. Looking it up among the brand's own posts is also the
 * ownership check: a post that is not on this brand's account is never
 * found, so another brand's (or a stranger's) post cannot be promoted.
 * Nothing is scraped and nothing is re-posted.
 */

export type ParsedPostUrl =
  | { ok: true; platform: 'INSTAGRAM'; ref: string; kind: 'POST' | 'REEL' | 'TV' }
  | { ok: true; platform: 'FACEBOOK'; ref: string; kind: 'POST' | 'VIDEO' | 'PHOTO' | 'REEL' | 'SHARE'; pageRef?: string }
  | { ok: true; platform: 'PINTEREST'; ref: string; kind: 'PIN' }
  | { ok: true; platform: 'TIKTOK'; ref: string; kind: 'VIDEO' }
  | { ok: true; platform: 'YOUTUBE'; ref: string; kind: 'VIDEO' }
  | { ok: false; reason: string };

export function parsePostUrl(input: string): ParsedPostUrl {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return { ok: false, reason: 'That is not a web address. Paste the full link to the post.' };
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return { ok: false, reason: 'Only web links (https://…) can be used.' };
  const host = url.hostname.toLowerCase().replace(/^(www\.|m\.|mobile\.|web\.)/, '');
  const parts = url.pathname.split('/').filter(Boolean);

  if (host === 'instagram.com' || host === 'instagr.am') {
    const i = parts.findIndex((p) => ['p', 'reel', 'reels', 'tv'].includes(p));
    const code = i >= 0 ? parts[i + 1] : undefined;
    if (!code || !/^[A-Za-z0-9_-]{5,40}$/.test(code)) return { ok: false, reason: 'This Instagram link does not point to a post or Reel.' };
    const kind = parts[i] === 'tv' ? 'TV' : parts[i]!.startsWith('reel') ? 'REEL' : 'POST';
    return { ok: true, platform: 'INSTAGRAM', ref: code, kind };
  }

  if (host === 'facebook.com' || host === 'fb.com' || host === 'fb.watch') {
    if (host === 'fb.watch') return { ok: true, platform: 'FACEBOOK', ref: parts[0] ?? '', kind: 'SHARE' };
    const storyId = url.searchParams.get('story_fbid');
    if (storyId && /^[\w]+$/.test(storyId)) return { ok: true, platform: 'FACEBOOK', ref: storyId, kind: 'POST', pageRef: url.searchParams.get('id') ?? undefined };
    const fbid = url.searchParams.get('fbid');
    if (fbid && /^\d+$/.test(fbid)) return { ok: true, platform: 'FACEBOOK', ref: fbid, kind: 'PHOTO' };
    const v = url.searchParams.get('v');
    if (v && /^\d+$/.test(v)) return { ok: true, platform: 'FACEBOOK', ref: v, kind: 'VIDEO' };
    const postsAt = parts.indexOf('posts');
    if (postsAt >= 0 && parts[postsAt + 1]) return { ok: true, platform: 'FACEBOOK', ref: parts[postsAt + 1]!, kind: 'POST', pageRef: parts[postsAt - 1] };
    const videosAt = parts.indexOf('videos');
    if (videosAt >= 0 && parts[videosAt + 1]) return { ok: true, platform: 'FACEBOOK', ref: parts[videosAt + 1]!, kind: 'VIDEO', pageRef: parts[videosAt - 1] };
    if (parts[0] === 'reel' && parts[1]) return { ok: true, platform: 'FACEBOOK', ref: parts[1], kind: 'REEL' };
    if (parts[0] === 'share' && parts[2]) return { ok: true, platform: 'FACEBOOK', ref: parts[2], kind: 'SHARE' };
    return { ok: false, reason: 'This Facebook link does not point to a single post, photo, video or Reel.' };
  }

  if (host === 'pinterest.com' || host.endsWith('.pinterest.com') || host === 'pin.it') {
    if (host === 'pin.it') return { ok: true, platform: 'PINTEREST', ref: parts[0] ?? '', kind: 'PIN' };
    const i = parts.indexOf('pin');
    if (i >= 0 && parts[i + 1]) return { ok: true, platform: 'PINTEREST', ref: parts[i + 1]!, kind: 'PIN' };
    return { ok: false, reason: 'This Pinterest link does not point to a Pin.' };
  }

  if (host === 'tiktok.com' || host.endsWith('.tiktok.com')) {
    const i = parts.indexOf('video');
    if (i >= 0 && parts[i + 1]) return { ok: true, platform: 'TIKTOK', ref: parts[i + 1]!, kind: 'VIDEO' };
    return { ok: true, platform: 'TIKTOK', ref: parts.join('/'), kind: 'VIDEO' };
  }

  if (host === 'youtube.com' || host === 'youtu.be') {
    const id = host === 'youtu.be' ? parts[0] : url.searchParams.get('v') ?? (parts[0] === 'shorts' ? parts[1] : undefined);
    if (id) return { ok: true, platform: 'YOUTUBE', ref: id, kind: 'VIDEO' };
  }

  return { ok: false, reason: 'Links from this website cannot be promoted here. Use a Facebook, Instagram, Pinterest or TikTok post link.' };
}

/** Why a platform's posts cannot be resolved yet, in plain words. */
const NOT_YET: Record<string, string> = {
  PINTEREST: 'Promoting an existing Pin needs the Pinterest Ads connection, which is Phase 2 and not built yet. You can still make a new ad from the Pin’s image if you have it.',
  TIKTOK: 'Promoting an existing TikTok video is done with Spark Ads, which needs the creator’s authorisation code and the TikTok Ads connection (Phase 4, not built yet).',
  YOUTUBE: 'YouTube videos are advertised through Google Ads video campaigns (Phase 3), not as an existing social post.',
};

function matches(post: SocialPost, parsed: Extract<ParsedPostUrl, { ok: true }>, url: string): boolean {
  if (parsed.platform === 'INSTAGRAM') {
    return post.shortcode === parsed.ref || !!post.permalink?.includes(`/${parsed.ref}`);
  }
  if (parsed.platform === 'FACEBOOK') {
    // Page post ids come as "<pageId>_<postId>".
    const tail = post.id.includes('_') ? post.id.split('_')[1] : post.id;
    if (tail === parsed.ref || post.id === parsed.ref) return true;
    if (post.permalink) {
      const clean = (s: string) => s.replace(/^https?:\/\/(www\.|m\.)?/, '').replace(/\/$/, '');
      return clean(post.permalink) === clean(url) || post.permalink.includes(parsed.ref);
    }
  }
  return false;
}

export interface EligibilityResult {
  eligible: boolean;
  reasons: string[];
  promotionRef: Record<string, string> | null;
}

/**
 * Meta's own rules decide in the end; these are the checks that can be made
 * before anything is sent to Meta. Each "no" says why.
 */
export async function checkEligibility(brandId: string, post: SocialPost): Promise<EligibilityResult> {
  const reasons: string[] = [];
  if (post.productType === 'STORY') reasons.push('Instagram Stories disappear after a day and cannot be promoted as an existing post.');
  if (post.productType === 'AD') reasons.push('This is already an ad, not an organic post.');
  if (post.mediaType === 'UNKNOWN') reasons.push('The platform did not say what kind of media this post has, so it cannot be checked.');
  const metaAccounts = await prisma.adAccount.count({ where: { brandId, platform: 'META', removedAt: null, status: { not: 'DISABLED' } } });
  if (metaAccounts === 0) reasons.push('This brand has no Meta ad account set up. Add one under Advertising Accounts first.');

  let promotionRef: Record<string, string> | null = null;
  if (post.platform === 'FACEBOOK') {
    const pageId = post.pageId ?? (post.id.includes('_') ? post.id.split('_')[0] : undefined);
    if (!pageId) reasons.push('The Facebook Page this post is on is not known.');
    else {
      const postId = post.id.includes('_') ? post.id.split('_')[1]! : post.id;
      // Meta promotes an existing Page post through the creative's object_story_id.
      promotionRef = { field: 'object_story_id', value: `${pageId}_${postId}` };
    }
  } else if (post.platform === 'INSTAGRAM') {
    // Meta promotes an existing Instagram post through source_instagram_media_id.
    promotionRef = { field: 'source_instagram_media_id', value: post.id };
  }
  return { eligible: reasons.length === 0, reasons, promotionRef };
}

/** Reads a pasted address, finds the post on the brand's own account, and records the outcome. */
export async function resolvePostUrl(actor: AdActor, brandId: string, rawUrl: string) {
  const brand = await brandFor(actor, brandId, 'content.browse');
  const url = rawUrl.trim().slice(0, 2000);
  const parsed = parsePostUrl(url);

  const save = async (data: {
    platform?: string | null;
    postRef?: string | null;
    status: string;
    eligible?: boolean;
    reasons: string[];
    details?: Record<string, unknown>;
    promotionRef?: Record<string, string> | null;
  }) => {
    const row = await prisma.adPostResolution.create({
      data: {
        brandId,
        url,
        platform: data.platform ?? null,
        postRef: data.postRef ?? null,
        status: data.status,
        eligible: data.eligible ?? false,
        reasons: data.reasons,
        details: (data.details ?? {}) as Prisma.InputJsonValue,
        promotionRef: data.promotionRef ? (data.promotionRef as Prisma.InputJsonValue) : Prisma.JsonNull,
        checkedBy: actor.id,
      },
    });
    await audit(actor, 'post_url.resolved', { type: 'AdPostResolution', id: row.id, brandId }, { status: row.status, platform: row.platform, eligible: row.eligible });
    return row;
  };

  if (!parsed.ok) return save({ status: 'INVALID_URL', reasons: [parsed.reason] });
  if (parsed.platform !== 'INSTAGRAM' && parsed.platform !== 'FACEBOOK') {
    return save({ platform: parsed.platform, postRef: parsed.ref, status: 'UNSUPPORTED', reasons: [NOT_YET[parsed.platform]!] });
  }
  if (parsed.platform === 'FACEBOOK' && parsed.kind === 'SHARE') {
    return save({
      platform: 'FACEBOOK',
      postRef: parsed.ref,
      status: 'UNSUPPORTED',
      reasons: ['Short "share" links do not say which post they are. Open the post on Facebook, then copy the address from its date or "…" menu (Copy link).'],
    });
  }

  const { social } = adGateways();
  const connection = await social.connection(brand.id, parsed.platform);
  if (!connection.connected) return save({ platform: parsed.platform, postRef: parsed.ref, status: 'NOT_CONNECTED', reasons: [connection.note] });

  let posts: SocialPost[];
  try {
    posts = await social.listPosts(brand, parsed.platform, 100);
  } catch {
    return save({ platform: parsed.platform, postRef: parsed.ref, status: 'ERROR', reasons: ['The platform did not answer. Try again in a minute.'] });
  }
  const post = posts.find((p) => matches(p, parsed, url));
  if (!post) {
    return save({
      platform: parsed.platform,
      postRef: parsed.ref,
      status: 'NOT_FOUND',
      reasons: [
        `This post is not among the latest ${posts.length} posts on this brand’s connected ${parsed.platform === 'INSTAGRAM' ? 'Instagram account' : 'Facebook Page'}. Only the brand’s own posts can be promoted. If it is an older post, it may be outside the range checked.`,
      ],
    });
  }

  const eligibility = await checkEligibility(brand.id, post);
  return save({
    platform: parsed.platform,
    postRef: parsed.ref,
    status: 'RESOLVED',
    eligible: eligibility.eligible,
    reasons: eligibility.reasons,
    promotionRef: eligibility.promotionRef,
    details: {
      postId: post.id,
      permalink: post.permalink,
      caption: post.caption,
      mediaType: post.mediaType,
      productType: post.productType,
      publishedAt: post.publishedAt,
      thumbnailUrl: post.thumbnailUrl,
      likes: post.likes,
      comments: post.comments,
      pageId: post.pageId ?? null,
    },
  });
}

export async function getPostResolution(actor: AdActor, id: string) {
  const row = await prisma.adPostResolution.findUnique({ where: { id } });
  if (!row) throw new AdAccessError();
  await brandFor(actor, row.brandId);
  return row;
}

export async function listPostResolutions(actor: AdActor, brandId: string) {
  await brandFor(actor, brandId);
  return prisma.adPostResolution.findMany({ where: { brandId }, orderBy: { createdAt: 'desc' }, take: 30 });
}
