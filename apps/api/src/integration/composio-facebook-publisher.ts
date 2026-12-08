import { Composio } from '@composio/core';
import type { Placement } from '@baza/shared';
import { postText, type Publisher, type PublishResult } from './publisher.interface.js';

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
 * post. A video Story on a Page has no tool on this connection, so STORY
 * is refused with a plain message rather than silently posted elsewhere.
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
  }): Promise<PublishResult> {
    if (args.placement === 'STORY') {
      throw new Error('A video Story on a Facebook Page cannot be posted through this connection yet.');
    }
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
      return { externalId: reelId, url: `https://www.facebook.com/reel/${reelId}` };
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

    return { externalId: videoId, url: `https://www.facebook.com/${pageId}/videos/${videoId}` };
  }
}
