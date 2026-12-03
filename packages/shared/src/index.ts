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
