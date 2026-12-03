export type Platform = 'YOUTUBE' | 'INSTAGRAM' | 'FACEBOOK' | 'TIKTOK';

export const PLATFORMS: readonly Platform[] = ['YOUTUBE', 'INSTAGRAM', 'FACEBOOK', 'TIKTOK'];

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
  enabledPlatforms: Platform[];
}

export interface ContentItemDTO {
  id: string;
  brandId: string;
  platform: Platform;
  topic: string;
  status: ContentStatus;
  scriptText: string | null;
  assetPath: string | null;
  publishedUrl: string | null;
}
