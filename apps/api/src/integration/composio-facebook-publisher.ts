import { Composio } from '@composio/core';
import type { Placement } from '@baza/shared';
import { postText, type Publisher, type PublishResult } from './publisher.interface.js';
import { publishPageVideoStory, PageStoryError, safeFacebookMessage, STORY_GRAPH_VERSION } from './facebook-page-story.js';
import { setFacebookVideoThumbnail } from './facebook-video-thumbnail.js';
import { isPublicHttps } from './composio-instagram-publisher.js';

export interface ComposioFacebookPublisherOptions {
  /** See ComposioYouTubePublisherOptions — same Composio API key convention. */
  apiKey: string;
  /** Composio user id whose connected Facebook account should be used. */
  userId: string;
  /** The connected Facebook sign-in to post through. */
  connectedAccountId: string;
  /** The Page this brand chose (Brand.facebookPageId). */
  pageId?: string;
}

/**
 * Real adapter for Publisher, against a Facebook Page. One Facebook
 * sign-in can manage many Pages, so the Page is the one the brand chose
 * (`pageId`). Only if none was given does this fall back to the first
 * Page the sign-in manages.
 *
 * The list of Pages is always asked for by id and name only: Facebook's
 * default answer includes each Page's access token, which must never end
 * up in an error message or a log.
 *
 * Like Instagram, Facebook has no selfDeclaredMadeForKids equivalent and
 * no real "private" option for a Page post — `published: true` means live
 * immediately — so madeForKids and `visibility` are both unused here.
 *
 * `placement` REEL publishes a Facebook Reel instead of an ordinary video
 * post. STORY posts a Page video Story: the connection has no tool for that,
 * so it goes to Facebook's own Page Stories API (facebook-page-story.ts)
 * with the Page's sign-in value, fetched for that one post through the
 * brand's Facebook connection and never stored or logged. A Story takes no
 * caption.
 */
export class ComposioFacebookPublisher implements Publisher {
  readonly platform = 'FACEBOOK' as const;
  private readonly composio: Composio;

  constructor(private readonly opts: ComposioFacebookPublisherOptions) {
    this.composio = new Composio({ apiKey: opts.apiKey });
  }

  async publish(args: {
    brandSlug: string;
    topic: string;
    caption?: string | null;
    assetPath: string;
    placement?: Placement;
    coverUrl?: string | null;
  }): Promise<PublishResult> {
    const session = await this.composio.create(this.opts.userId, {
      toolkits: ['facebook'],
      connectedAccounts: { facebook: this.opts.connectedAccountId },
    });

    let pageId = this.opts.pageId;
    if (!pageId) {
      const pages = await session.execute('FACEBOOK_LIST_MANAGED_PAGES', { fields: 'id,name', limit: 1 });
      pageId = (pages.data?.data as Array<{ id?: string }> | undefined)?.[0]?.id;
      if (pages.resultType !== 'completed' || !pageId) {
        throw new Error("This brand's Facebook sign-in has no Page it can post to. Choose a Page in Connected accounts.");
      }
    }

    if (args.placement === 'STORY') {
      const pageToken = await this.pageToken(session, pageId);
      if (!pageToken) {
        throw new Error(
          "Facebook did not let this brand post to that Page's Stories. Sign in to Facebook again for this brand in Connected accounts, as someone who can post on the Page.",
        );
      }
      try {
        const story = await publishPageVideoStory({ pageId, pageToken, videoUrl: args.assetPath }, { fetch });
        return {
          externalId: story.postId ?? story.videoId,
          // The Story's own address, as Facebook reports it. The general
          // facebook.com/stories/<page id> address does not open the Story.
          url: (await storyLinkFor(pageId, pageToken, story.postId)) ?? `https://www.facebook.com/${pageId}`,
        };
      } catch (err) {
        if (err instanceof PageStoryError) throw new Error(err.message);
        throw new Error('The Facebook Story could not be posted.');
      }
    }

    if (args.placement === 'REEL') {
      const reel = await session.execute('FACEBOOK_PUBLISH_PAGE_REEL', {
        page_id: pageId,
        file_url: args.assetPath,
        description: postText(args, 5000),
        video_state: 'PUBLISHED',
      });
      const reelId = reel.data?.video_id as string | undefined;
      if (reel.resultType !== 'completed' || !reelId || reel.data?.finish_success === false) {
        throw new Error(`Facebook did not publish the Reel: ${JSON.stringify(reel)}`);
      }
      return this.withCover(session, pageId, reelId, args.coverUrl, { externalId: reelId, url: `https://www.facebook.com/reel/${reelId}` });
    }

    const post = await session.execute('FACEBOOK_CREATE_VIDEO_POST', {
      page_id: pageId,
      file_url: args.assetPath,
      description: postText(args, 5000),
      published: true,
    });
    const videoId = (post.data?.id ?? post.data?.video_id) as string | undefined;
    if (post.resultType !== 'completed' || !videoId) {
      throw new Error(`Facebook did not return a video id: ${JSON.stringify(post)}`);
    }

    return this.withCover(session, pageId, videoId, args.coverUrl, { externalId: videoId, url: `https://www.facebook.com/${pageId}/videos/${videoId}` });
  }

  /**
   * Read only: the Stories Facebook has on this brand's Page right now, as
   * Facebook itself reports them (live, archived, still processing).
   * Used to confirm a Story really appeared after Facebook said yes.
   */
  async listPageStories(limit = 15): Promise<{
    pageId: string;
    stories: Array<{ postId: string | null; status: string | null; createdAt: string | null; mediaType: string | null; url: string | null }>;
    error?: string;
  }> {
    const session = await this.composio.create(this.opts.userId, {
      toolkits: ['facebook'],
      connectedAccounts: { facebook: this.opts.connectedAccountId },
    });
    const pageId = this.opts.pageId;
    if (!pageId) return { pageId: '', stories: [], error: 'This brand has no Facebook Page chosen.' };
    const token = await this.pageToken(session, pageId);
    if (!token) return { pageId, stories: [], error: "Facebook did not give this brand's sign-in access to the Page." };
    const url = new URL(`https://graph.facebook.com/${STORY_GRAPH_VERSION}/${pageId}/stories`);
    url.searchParams.set('fields', 'post_id,status,creation_time,media_type,url');
    url.searchParams.set('limit', String(Math.min(Math.max(limit, 1), 50)));
    let data: { data?: Array<Record<string, unknown>>; error?: unknown } = {};
    let ok = false;
    try {
      const res = await fetch(url, { headers: { Authorization: `OAuth ${token}` } });
      ok = res.ok;
      data = (await res.json().catch(() => ({}))) as typeof data;
    } catch {
      return { pageId, stories: [], error: 'Facebook could not be reached.' };
    }
    if (!ok || data.error) return { pageId, stories: [], error: safeFacebookMessage(data, token) };
    const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : null);
    return {
      pageId,
      stories: (data.data ?? []).map((row) => ({
        postId: str(row.post_id),
        status: str(row.status),
        createdAt: str(row.creation_time),
        mediaType: str(row.media_type),
        url: str(row.url),
      })),
    };
  }

  /**
   * The Page's own sign-in value, read through the brand's connection. Only
   * `access_token` is asked for, and the answer is never printed or stored.
   */
  private async pageToken(session: Awaited<ReturnType<Composio['create']>>, pageId: string): Promise<string | undefined> {
    try {
      const page = await session.proxyExecute({
        toolkit: 'facebook',
        endpoint: `/${pageId}`,
        method: 'GET',
        parameters: [{ in: 'query', name: 'fields', value: 'access_token' }],
      });
      if (page.resultType === 'completed' && page.status < 400) {
        const value = (page.data as { access_token?: unknown } | undefined)?.access_token;
        if (typeof value === 'string' && value.length > 0) return value;
      }
    } catch {
      return undefined;
    }
    return undefined;
  }

  /** Sets the owner's cover photo on a just-posted video. Never fails the post — a problem becomes a note. */
  private async withCover(
    session: Awaited<ReturnType<Composio['create']>>,
    pageId: string,
    videoId: string,
    coverUrl: string | null | undefined,
    result: PublishResult,
  ): Promise<PublishResult> {
    if (!isPublicHttps(coverUrl)) return result;
    const token = await this.pageToken(session, pageId);
    if (!token) return { ...result, warning: 'Posted, but Facebook did not let us set the cover photo. Facebook picked its own.' };
    const set = await setFacebookVideoThumbnail({ videoId, pageToken: token, coverUrl }, { fetch });
    return set.ok ? result : { ...result, warning: `Posted, but Facebook did not take the cover photo${set.message ? ` (${set.message})` : ''}. Facebook picked its own.` };
  }
}

/** Looks up the Story's own link from the Page's Stories list. Never fails the post. */
async function storyLinkFor(pageId: string, pageToken: string, postId: string | null): Promise<string | null> {
  if (!postId) return null;
  try {
    const url = new URL(`https://graph.facebook.com/${STORY_GRAPH_VERSION}/${pageId}/stories`);
    url.searchParams.set('fields', 'post_id,url');
    url.searchParams.set('limit', '10');
    const res = await fetch(url, { headers: { Authorization: `OAuth ${pageToken}` } });
    const data = (await res.json().catch(() => ({}))) as { data?: Array<{ post_id?: unknown; url?: unknown }> };
    const hit = (data.data ?? []).find((row) => String(row.post_id) === postId);
    const link = typeof hit?.url === 'string' ? hit.url : null;
    return link && /^https:\/\/(www\.)?facebook\.com\//.test(link) ? link : null;
  } catch {
    return null;
  }
}
