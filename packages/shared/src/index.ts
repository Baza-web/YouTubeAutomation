export type Platform = 'YOUTUBE' | 'INSTAGRAM' | 'FACEBOOK' | 'TIKTOK';

export const PLATFORMS: readonly Platform[] = ['YOUTUBE', 'INSTAGRAM', 'FACEBOOK', 'TIKTOK'];

/**
 * Audience classification, set per brand and snapshotted onto every
 * ContentItem at intake (immutable after that — same reasoning GemLab
 * applies to an issued certificate). MADE_FOR_KIDS is a legal
 * classification under COPPA/the FTC's "child-directed content" test,
 * not a content-tone label: see docs/compliance.md. A brand aimed at
 * under-13s is MADE_FOR_KIDS whether or not anyone remembers to set it.
 */
export type Audience = 'MADE_FOR_KIDS' | 'GENERAL';

/**
 * How a brand's content gets made:
 *  - AUTOMATED ("Ai Studio"): AI brainstorms an idea, writes a script, and
 *    renders a video from scratch.
 *  - DRIVE_LIBRARY ("Human Studio"): the brand's own real Drive footage IS
 *    the content, not yet edited. AI drafts a title/caption/on-screen hook
 *    and picks a music mood; a human opens the finishing panel (hook text,
 *    music mood, trim), regenerates, and one-click approves before it
 *    posts — see DriveLibraryIngestService.
 *  - DRIVE_AUTO_POST ("Auto Post"): the brand's own Drive footage is
 *    already fully edited/ready to post as-is. AI only writes the
 *    title/caption and it posts immediately — no finishing pass, no
 *    human approval step at all. See DriveAutoPostIngestService; this is
 *    the one place in the app that intentionally skips the ApprovalService
 *    human gate, by explicit per-brand opt-in.
 */
export type ContentMode = 'AUTOMATED' | 'DRIVE_LIBRARY' | 'DRIVE_AUTO_POST';

/**
 * Lifecycle of a single piece of content, one brand at a time.
 * Mirrors the sample -> testing -> certificate -> approval -> issuance
 * pipeline shape from GemLab, with ApprovalDecision as the one
 * mandatory human gate before anything leaves the building.
 */
export type ContentStatus =
  | 'IDEA'
  | 'SCRIPT_READY'
  | 'RENDERED'
  | 'PENDING_APPROVAL'
  | 'APPROVED'
  | 'REJECTED'
  | 'PUBLISHED'
  | 'FAILED';

export interface BrandDTO {
  id: string;
  slug: string;
  name: string;
  niche: string;
  audience: Audience;
  /** lemo-opuscar style slug (e.g. "paper-popup") this brand renders in. Null until chosen. */
  renderStyle: string | null;
  enabledPlatforms: Platform[];
}

export interface ContentItemDTO {
  id: string;
  brandId: string;
  platform: Platform;
  topic: string;
  status: ContentStatus;
  audience: Audience;
  scriptText: string | null;
  assetPath: string | null;
  publishedUrl: string | null;
}
