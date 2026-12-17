import { Composio } from '@composio/core';
import type { Placement } from '@baza/shared';
import { postText, UploadedButIncompleteError, type Publisher, type PublishResult } from './publisher.interface.js';

export interface ComposioInstagramPublisherOptions {
  /** See ComposioYouTubePublisherOptions — same Composio API key convention. */
  apiKey: string;
  /** Composio user id whose connected Instagram account should be used. */
  userId: string;
  /** The brand's connected Instagram account id (SocialConnection.composioConnectedAccountId). */
  connectedAccountId: string;
}

/**
 * Real adapter for Publisher, against the Instagram Business account
 * already connected via Composio. Instagram's publishing API is two-step
 * and asynchronous no matter what:
 *
 * 1. INSTAGRAM_POST_IG_USER_MEDIA — creates a media "container" from a
 *    publicly-fetchable video URL (a Vercel Blob URL qualifies — no query
 *    string, which Instagram rejects). Returns a creation_id, not a post.
 * 2. INSTAGRAM_POST_IG_USER_MEDIA_PUBLISH — actually publishes that
 *    container. Reels commonly take 30-120s to process; max_wait_seconds
 *    is capped well under Vercel's route budget so a slow encode fails
 *    fast with a clear error instead of hanging the whole request.
 *
 * ig_user_id is looked up fresh on every publish (INSTAGRAM_GET_USER_INFO
 * with 'me') rather than cached, so a reconnected account never leaves a
 * stale id behind — Instagram has no equivalent of YouTube's selfDeclared-
 * MadeForKids, so madeForKids is accepted for interface parity but unused,
 * and there's no private/unlisted option either — a published Reel is
 * public the moment it's up, so `visibility` is also ignored here.
 *
 * `placement` picks the kind of container. Every Instagram video is a
 * Reel: REEL keeps it to the Reels tab (share_to_feed false), POST also
 * puts it on the profile grid and in followers' feeds (share_to_feed
 * true). STORY is a Stories container, which takes no caption. With no
 * placement the Reel goes out exactly as it did before the choice existed.
 */
export class ComposioInstagramPublisher implements Publisher {
  readonly platform = 'INSTAGRAM' as const;
  private readonly composio: Composio;

  constructor(private readonly opts: ComposioInstagramPublisherOptions) {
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
    const story = args.placement === 'STORY';
    const kind = story ? 'Story' : 'Reel';
    const session = await this.composio.create(this.opts.userId, {
      toolkits: ['instagram'],
      connectedAccounts: { instagram: this.opts.connectedAccountId },
    });

    const userInfo = await session.execute('INSTAGRAM_GET_USER_INFO', { ig_user_id: 'me' });
    const igUserId = userInfo.data?.id as string | undefined;
    if (userInfo.resultType !== 'completed' || !igUserId) {
      throw new Error(`Could not resolve this brand's Instagram user id: ${JSON.stringify(userInfo)}`);
    }

    const container = await session.execute(
      'INSTAGRAM_POST_IG_USER_MEDIA',
      story
        ? { ig_user_id: igUserId, video_url: args.assetPath, media_type: 'STORIES' }
        : {
            ig_user_id: igUserId,
            video_url: args.assetPath,
            caption: postText(args, 2200),
            media_type: 'REELS',
            ...(args.placement ? { share_to_feed: args.placement === 'POST' } : {}),
            // The owner's cover photo, shown on the Reel and in the grid before anyone taps play.
            ...(isPublicHttps(args.coverUrl) ? { cover_url: args.coverUrl } : {}),
          },
    );
    const creationId = container.data?.id as string | undefined;
    if (container.resultType !== 'completed' || !creationId) {
      throw new Error(`Instagram did not return a media container id: ${JSON.stringify(container)}`);
    }

    const username = typeof userInfo.data?.username === 'string' ? userInfo.data.username : null;
    // Instagram keeps publishing a container after the request gives up
    // waiting, so a timeout here usually means the post IS going up. Record
    // it as sent-but-unconfirmed: "Try publishing again" must not post it a
    // second time — the owner checks the account instead.
    const unconfirmed = (detail: string) =>
      new UploadedButIncompleteError(
        `Instagram took too long to confirm this ${kind}, so it has probably been posted anyway. Check the Instagram account — it will not be sent again by itself. (${detail.slice(0, 200)})`,
        { externalId: `unconfirmed-${creationId}`, url: username ? `https://www.instagram.com/${username}/` : 'https://www.instagram.com/' },
      );
    let published: Awaited<ReturnType<typeof session.execute>>;
    try {
      published = await session.execute('INSTAGRAM_POST_IG_USER_MEDIA_PUBLISH', {
        ig_user_id: igUserId,
        creation_id: creationId,
        max_wait_seconds: 90,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (/timed? ?out|timeout/i.test(message)) throw unconfirmed(message);
      throw err;
    }
    const mediaId = published.data?.id as string | undefined;
    if (published.resultType !== 'completed' || !mediaId) {
      const text = JSON.stringify(published);
      if (/timed? ?out|timeout/i.test(text)) throw unconfirmed(text);
      throw new Error(`Instagram did not publish the ${kind}: ${text}`);
    }

    let permalink = story
      ? username
        ? `https://www.instagram.com/stories/${username}/`
        : 'https://www.instagram.com/'
      : `https://www.instagram.com/reel/${mediaId}/`;
    try {
      const media = await session.execute('INSTAGRAM_GET_IG_MEDIA', { ig_media_id: mediaId, fields: 'permalink' });
      if (typeof media.data?.permalink === 'string') permalink = media.data.permalink;
    } catch {
      // Best-effort only — it is already live either way.
    }

    return { externalId: mediaId, url: permalink };
  }
}

/** Only a public https address can be handed to a platform to fetch. */
export function isPublicHttps(value: string | null | undefined): value is string {
  if (!value) return false;
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}
