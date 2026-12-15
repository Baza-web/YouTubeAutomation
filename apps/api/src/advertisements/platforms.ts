/**
 * The advertising platforms this module knows about and how far each one
 * has actually been built. `phase` is the rollout phase; `connected` says
 * whether real API code exists in this repository today. Nothing here is a
 * claim that a platform works until its adapter has been tested against
 * that platform's real API.
 */

export const AD_PLATFORMS = {
  META: {
    label: 'Meta (Facebook & Instagram)',
    phase: 1,
    adapter: 'meta-ads',
    // Account verification (meta-ads.adapter.ts) and creating an approved
    // campaign paused (launch.service.ts) are real code.
    capabilities: ['verify_account', 'create_paused'],
    promotesExistingPosts: true,
    objectives: ['AWARENESS', 'TRAFFIC', 'ENGAGEMENT', 'LEADS', 'SALES'],
    placements: ['FACEBOOK_FEED', 'FACEBOOK_STORIES', 'FACEBOOK_REELS', 'INSTAGRAM_FEED', 'INSTAGRAM_STORIES', 'INSTAGRAM_REELS'],
    callToActions: ['LEARN_MORE', 'SHOP_NOW', 'CONTACT_US', 'SEND_MESSAGE', 'WHATSAPP_MESSAGE', 'SIGN_UP', 'GET_QUOTE', 'BOOK_NOW'],
    minDailyBudgetCents: 100,
  },
  PINTEREST: {
    label: 'Pinterest Ads',
    phase: 2,
    adapter: null,
    capabilities: [],
    promotesExistingPosts: true,
    objectives: ['AWARENESS', 'CONSIDERATION', 'CONVERSIONS', 'CATALOG_SALES'],
    placements: ['PINTEREST_BROWSE', 'PINTEREST_SEARCH'],
    callToActions: ['LEARN_MORE', 'SHOP_NOW'],
    minDailyBudgetCents: 100,
  },
  GOOGLE_ADS: {
    label: 'Google Ads',
    phase: 3,
    adapter: null,
    capabilities: [],
    // Google Ads does not promote organic social posts.
    promotesExistingPosts: false,
    objectives: ['SEARCH', 'DISPLAY', 'YOUTUBE', 'SHOPPING', 'PERFORMANCE_MAX', 'DEMAND_GEN', 'LEADS'],
    placements: ['GOOGLE_SEARCH', 'GOOGLE_DISPLAY', 'YOUTUBE'],
    callToActions: ['LEARN_MORE', 'SHOP_NOW', 'CONTACT_US', 'GET_QUOTE'],
    minDailyBudgetCents: 100,
  },
  TIKTOK: {
    label: 'TikTok Ads',
    phase: 4,
    adapter: null,
    capabilities: [],
    promotesExistingPosts: true, // Spark Ads, with the creator's authorisation code
    objectives: ['REACH', 'TRAFFIC', 'VIDEO_VIEWS', 'LEADS', 'CONVERSIONS'],
    placements: ['TIKTOK_FEED'],
    callToActions: ['LEARN_MORE', 'SHOP_NOW', 'CONTACT_US', 'SIGN_UP'],
    minDailyBudgetCents: 2000,
  },
} as const;

export type AdPlatform = keyof typeof AD_PLATFORMS;
export const AD_PLATFORM_KEYS = Object.keys(AD_PLATFORMS) as AdPlatform[];

export function isAdPlatform(value: unknown): value is AdPlatform {
  return typeof value === 'string' && value in AD_PLATFORMS;
}

/** Platforms prepared for later phases (docs only; no code yet). */
export const LATER_PLATFORMS = ['LinkedIn Ads', 'Snapchat Ads', 'Reddit Ads', 'X Ads', 'Microsoft Ads', 'Quora Ads'];

export const CAMPAIGN_STATUSES = [
  'DRAFT',
  'VALIDATION_REQUIRED',
  'PENDING_APPROVAL',
  'APPROVED',
  'SCHEDULED',
  'ACTIVE',
  'PAUSED',
  'COMPLETED',
  'REJECTED',
  'FAILED',
  'ARCHIVED',
] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];

export const LEAD_STAGES = [
  'NEW',
  'UNASSIGNED',
  'ASSIGNED',
  'CONTACTED',
  'INTERESTED',
  'QUALIFIED',
  'QUOTATION_SENT',
  'NEGOTIATION',
  'CONVERTED',
  'LOST',
  'INVALID',
] as const;
export type LeadStage = (typeof LEAD_STAGES)[number];

export const CONTENT_FOLDER_CATEGORIES = [
  'Product Photography',
  'Product Videos',
  'Reels',
  'Campaign Creatives',
  'Influencer Content',
  'Seasonal Promotions',
  'Ready-made Jewellery',
  'Custom Jewellery',
  'Gemstones',
  'Approved Advertising Content',
];

/** "2026-12" for a date, in UTC. */
export function periodOf(date: Date): string {
  return date.toISOString().slice(0, 7);
}

export function isPeriod(value: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

export function isCurrency(value: string): boolean {
  return /^[A-Z]{3}$/.test(value);
}
