import { Composio } from '@composio/core';
import { postText, type Publisher, type PublishResult } from './publisher.interface.js';

export interface ComposioFacebookPublisherOptions {
  /** See ComposioYouTubePublisherOptions — same Composio API key convention. */
  apiKey: string;
  /** Composio user id whose connected Facebook account should be used. */
  userId: string;
  /** The brand's connected Facebook account id (SocialConnection.composioConnectedAccountId). */
  connectedAccountId: string;
}

/**
 * Real adapter for Publisher, against the Facebook Page already connected
 * via Composio. Facebook's Page video upload is a single call, but it
 * still needs the Page id, not just the connected user — a connected
 * account can manage more than one Page, so this always resolves and uses
 * the first one FACEBOOK_LIST_MANAGED_PAGES returns. If a brand ever needs
 * to pick a specific Page instead, that's a real feature to add (a Page
 * picker in the brand's Connect flow), not a default to guess around.
 *
 * Like Instagram, Facebook has no selfDeclaredMadeForKids equivalent and
 * no real "private" option for a Page post — `published: true` means live
 * immediately — so madeForKids and `visibility` are both unused here.
 */
export class ComposioFacebookPublisher implements Publisher {
  readonly platform = 'FACEBOOK' as const;
  private readonly composio: Composio;

  constructor(private readonly opts: ComposioFacebookPublisherOptions) {
    this.composio = new Composio({ apiKey: opts.apiKey });
  }

  async publish(args: { brandSlug: string; topic: string; caption?: string | null; assetPath: string }): Promise<PublishResult> {
    const session = await this.composio.create(this.opts.userId, {
      toolkits: ['facebook'],
      connectedAccounts: { facebook: this.opts.connectedAccountId },
    });

    const pages = await session.execute('FACEBOOK_LIST_MANAGED_PAGES', {});
    const pageId = (pages.data?.data as Array<{ id?: string }> | undefined)?.[0]?.id;
    if (pages.resultType !== 'completed' || !pageId) {
      throw new Error(`This brand's Facebook connection has no manageable Page: ${JSON.stringify(pages)}`);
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
