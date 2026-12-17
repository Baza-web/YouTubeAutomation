import type { Placement, Platform } from '@baza/shared';

export interface PublishResult {
  externalId: string;
  url: string;
  /** The post is out, but a non-critical follow-up step didn't go through — recorded on the item's trail, not treated as a failure. */
  warning?: string;
}

/**
 * The upload itself succeeded — the video exists on the platform — but a
 * step that must not be skipped afterwards failed (today: YouTube's
 * made-for-kids declaration on a kids item). Carries where the video is so
 * the pipeline can record it; otherwise the item would look like a clean
 * failure and a retry would upload the same video a second time.
 */
export class UploadedButIncompleteError extends Error {
  constructor(
    message: string,
    readonly result: PublishResult,
  ) {
    super(message);
    this.name = 'UploadedButIncompleteError';
  }
}

/** One implementation per platform, config-gated per brand (same shape as GemLab's IntegrationModule). */
export interface Publisher {
  readonly platform: Platform;
  publish(args: {
    brandSlug: string;
    topic: string;
    /**
     * The caption the owner saw (and may have edited) on the approval
     * card — this is the text that goes out with the post. Null/absent on
     * older items that never had one; adapters then fall back to the topic.
     */
    caption?: string | null;
    assetPath: string;
    /**
     * From the content item's snapshotted classification (docs/compliance.md).
     * A real adapter must set this on the upload itself (YouTube Data API:
     * `status.selfDeclaredMadeForKids`) — it is a legal declaration to the
     * platform, not metadata to leave for later.
     */
    madeForKids: boolean;
    /**
     * 'public' or 'private'. Every publish a person triggers from the site
     * (Publish, a scheduled publish, a retry) and Auto Post pass 'public';
     * the adapter's own fallback when nothing is passed stays 'private'.
     * Only the YouTube adapter has a real private/public
     * distinction to honor — Instagram/Facebook posts go live the moment
     * they're published either way, so their adapters ignore this.
     */
    visibility?: 'public' | 'private';
    /**
     * Instagram / Facebook only: which place this one upload is for (Reel,
     * Post or Story — see publishUnits in @baza/shared). Absent on
     * platforms with a single place; an adapter given none behaves as it
     * did before placements existed.
     */
    placement?: Placement;
    /**
     * Cover photo (a public JPEG address) chosen in the clip editor, or
     * absent. Instagram Reels take it as the cover; Facebook and YouTube get
     * it set as the thumbnail right after posting (a failure there is a
     * warning — the video is already out). Stories have no cover.
     */
    coverUrl?: string | null;
  }): Promise<PublishResult>;
}

/**
 * The written text that goes out with a post: the caption the owner
 * approved, or the topic when the item has none (older items, manual
 * topics). A placeholder caption from the no-API-key mock writer is never
 * posted. Cut to the platform's limit rather than failing the publish.
 */
export function postText(args: { topic: string; caption?: string | null }, maxChars: number): string {
  const caption = (args.caption ?? '').trim();
  const text = caption && !caption.startsWith('[mock') ? caption : args.topic.trim();
  return text.length <= maxChars ? text : `${text.slice(0, maxChars - 1).trimEnd()}…`;
}
