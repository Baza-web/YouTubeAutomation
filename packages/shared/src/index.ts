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

/**
 * Subscription plan a business (Account) is on. Limited/Medium are the two
 * paid-tier guardrails; Unlimited is also what the platform's own house
 * account (Basith's existing brands) runs on, same as a paying customer
 * who's bought the top tier — no special-cased "owner" plan.
 */
export type Plan = 'LIMITED' | 'MEDIUM' | 'UNLIMITED';

export const PLANS: readonly Plan[] = ['LIMITED', 'MEDIUM', 'UNLIMITED'];

export interface PlanLimits {
  /** null = no cap. */
  maxBrands: number | null;
  /** null = no cap. Counted per Account across all its brands, calendar month. */
  maxContentItemsPerMonth: number | null;
  /** null = no cap. */
  maxPlatformsPerBrand: number | null;
  allowedContentModes: readonly ContentMode[];
  /** Cents/month, for display only — actual billing lives in Stripe once that's wired up. */
  priceCents: number;
}

/**
 * The limits a plan enforces, and the pitch behind them: Limited excludes
 * DRIVE_AUTO_POST on purpose — it's the one content mode with zero human
 * review, too much risk to hand a brand-new customer on the cheapest tier.
 * Adjust these freely; nothing elsewhere hardcodes the numbers themselves,
 * only this map.
 */
export const PLAN_LIMITS: Record<Plan, PlanLimits> = {
  LIMITED: {
    maxBrands: 1,
    maxContentItemsPerMonth: 30,
    maxPlatformsPerBrand: 1,
    allowedContentModes: ['AUTOMATED', 'DRIVE_LIBRARY'],
    priceCents: 4900,
  },
  MEDIUM: {
    maxBrands: 5,
    maxContentItemsPerMonth: 150,
    maxPlatformsPerBrand: 3,
    allowedContentModes: ['AUTOMATED', 'DRIVE_LIBRARY', 'DRIVE_AUTO_POST'],
    priceCents: 14900,
  },
  UNLIMITED: {
    maxBrands: null,
    maxContentItemsPerMonth: null,
    maxPlatformsPerBrand: null,
    allowedContentModes: ['AUTOMATED', 'DRIVE_LIBRARY', 'DRIVE_AUTO_POST'],
    priceCents: 39900,
  },
};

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

/**
 * Where one video goes on a platform that has more than one place for it.
 * Chosen per video on the approval card (ContentItem.placements), with a
 * per-brand default (Brand.defaultPlacements). YouTube and TikTok have
 * only one place, so they have no placements at all.
 */
export type Placement = 'REEL' | 'POST' | 'STORY';

export interface PlacementOption {
  placement: Placement;
  label: string;
  hint: string;
  /** False = shown, but cannot be chosen yet (with the reason in `hint`). */
  available: boolean;
}

export const PLACEMENT_OPTIONS: Partial<Record<Platform, readonly PlacementOption[]>> = {
  INSTAGRAM: [
    { placement: 'REEL', label: 'Reel', hint: 'Reels tab', available: true },
    { placement: 'POST', label: 'Post', hint: 'Main profile grid and followers’ feed', available: true },
    { placement: 'STORY', label: 'Story', hint: 'Gone after 24 hours, no caption', available: true },
  ],
  FACEBOOK: [
    { placement: 'POST', label: 'Post', hint: 'Video post on the Page', available: true },
    { placement: 'REEL', label: 'Reel', hint: 'Facebook Reel', available: true },
    {
      placement: 'STORY',
      label: 'Story',
      hint: 'Not available yet — a video Story on a Page cannot be posted through this connection',
      available: false,
    },
  ],
};

const BUILT_IN_PLACEMENTS: Partial<Record<Platform, readonly Placement[]>> = {
  // What these adapters did before placements existed: an Instagram video
  // went out as a Reel that also shows on the profile; a Facebook video as
  // an ordinary Page post.
  INSTAGRAM: ['REEL', 'POST'],
  FACEBOOK: ['POST'],
};

export function platformHasPlacements(platform: Platform): boolean {
  return !!PLACEMENT_OPTIONS[platform];
}

/** Keeps only placements this platform really offers, in its own display order, without repeats. */
export function cleanPlacements(platform: Platform, raw: unknown): Placement[] {
  const options = PLACEMENT_OPTIONS[platform];
  if (!options || !Array.isArray(raw)) return [];
  return options.filter((option) => option.available && raw.includes(option.placement)).map((option) => option.placement);
}

function parseJson(raw: string | null | undefined): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** A brand's own default for one platform (Brand.defaultPlacements), or the built-in one. */
export function brandDefaultPlacements(platform: Platform, brandDefaultsJson: string | null | undefined): Placement[] {
  const parsed = parseJson(brandDefaultsJson);
  const own = parsed && typeof parsed === 'object' ? cleanPlacements(platform, (parsed as Record<string, unknown>)[platform]) : [];
  return own.length > 0 ? own : [...(BUILT_IN_PLACEMENTS[platform] ?? [])];
}

/** Where one video goes: its own choice, else the brand's default, else the built-in one. Empty for YouTube / TikTok. */
export function resolvePlacements(
  platform: Platform,
  itemPlacementsJson: string | null | undefined,
  brandDefaultsJson: string | null | undefined,
): Placement[] {
  if (!platformHasPlacements(platform)) return [];
  const own = cleanPlacements(platform, parseJson(itemPlacementsJson));
  return own.length > 0 ? own : brandDefaultPlacements(platform, brandDefaultsJson);
}

/**
 * One real upload. Usually a placement is its own upload, but on Instagram
 * a "Post" and a "Reel" are the same upload — every Instagram video is a
 * Reel, and "Post" only decides whether it also shows on the profile grid
 * and in the feed. `send` is what the adapter is asked for; `covers` is
 * every chosen placement that one upload satisfies.
 */
export interface PublishUnit {
  send: Placement;
  covers: Placement[];
}

export function publishUnits(platform: Platform, placements: Placement[]): PublishUnit[] {
  if (platform !== 'INSTAGRAM') return placements.map((placement) => ({ send: placement, covers: [placement] }));
  const units: PublishUnit[] = [];
  const video = placements.filter((placement) => placement === 'REEL' || placement === 'POST');
  if (video.length > 0) units.push({ send: video.includes('POST') ? 'POST' : 'REEL', covers: video });
  if (placements.includes('STORY')) units.push({ send: 'STORY', covers: ['STORY'] });
  return units;
}

export function placementLabel(platform: Platform, placement: Placement): string {
  return PLACEMENT_OPTIONS[platform]?.find((option) => option.placement === placement)?.label ?? placement;
}
