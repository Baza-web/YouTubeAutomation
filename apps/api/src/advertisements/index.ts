/**
 * The Advertisements module. Import from '@baza/api/advertisements'.
 * Every function takes an AdActor and checks brand access and permissions
 * itself; callers never filter for it.
 */
export * from './access.js';
export * from './platforms.js';
export * from './util.js';
export { audit } from './audit.js';
export * from './accounts.service.js';
export { parseCodes, saveCampaignCodes } from './shared-accounts.js';
export * from './content.service.js';
export * from './post-url.service.js';
export * from './creatives.service.js';
export * from './campaigns.service.js';
export * from './budgets.service.js';
export * from './approvals.service.js';
export * from './leads.service.js';
export * from './billing.service.js';
export * from './recommendations.service.js';
export * from './settings.service.js';
export * from './overview.service.js';
export { adGateways, setAdGateways } from './gateways.js';
export type { DriveEntry, DriveGateway, SocialGateway, SocialPost } from './gateways.js';
export { MetaAdsAdapter, adapterFor } from './meta-ads.adapter.js';
export { brandMetaLogin, linkMetaAdAccount, setMetaLoginGateway, parseMetaAdAccounts } from './meta-login.js';
export type { BrandMetaLoginView, MetaLoginAdAccount, MetaLoginGateway, MetaLoginStatus } from './meta-login.js';
export type { AdAccountCheck, AdPlatformAdapter } from './meta-ads.adapter.js';
export * from './agents/ad-agents.service.js';
export type { InsightDraft, Source as InsightSource } from './agents/agent-specs.js';
export { runningAds, syncBrandAdsNow, runAdSyncPass, setAdSyncGateway, summarise, parseCampaigns, parseAds, parseDailyInsights, SYNC_DAYS } from './remote-sync.js';
export type { AdSyncGateway, MetricSummary, RemoteAd, RemoteAdTotals, RemoteCampaign, RemoteDaily, RunningAccountView, RunningBrandView, RunningCampaignView, SyncResult } from './remote-sync.js';
export * from './studio.service.js';
export * from './panel.service.js';
export { launchCampaign, getLaunch, launchesFor, adsManagerUrl, LAUNCH_STEPS } from './launch.service.js';
export type { LaunchStatus, LaunchView } from './launch.service.js';
export { metaLaunchProblems, META_GOALS } from './launch-rules.js';
export { checkGraphRequest, safeMetaMessage, setMetaGraphGateway, MetaGraphError, GRAPH_VERSION } from './meta-graph.js';
export type { GraphRequest, MetaGraphGateway } from './meta-graph.js';
export { setLaunchMediaFetcher, MAX_IMAGE_BYTES } from './launch-media.js';
export type { LaunchMediaFetcher, LaunchMedia } from './launch-media.js';
