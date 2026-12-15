import { Prisma } from '@prisma/client';
import { prisma } from '../prisma/client.js';
import { AdAccessError, AdRuleError, brandFor, type AdActor } from './access.js';
import { audit } from './audit.js';
import { campaignRoom } from './budgets.service.js';
import { campaignFor, campaignHashOf } from './campaigns.service.js';
import { loadLaunchMedia } from './launch-media.js';
import { META_GOALS, metaLaunchProblems } from './launch-rules.js';
import { metaGraph, MetaGraphError, type GraphRequest } from './meta-graph.js';
import { AD_PLATFORMS, isAdPlatform } from './platforms.js';
import { asObject, asStringArray, withUtm } from './util.js';

/**
 * Creating an approved campaign on Meta, paused.
 *
 * One launch per campaign (AdLaunch), done in steps that are saved as they
 * finish: campaign → ad set → photo or video → creative → ad → check. If
 * anything stops it part-way, pressing the button again carries on from the
 * step it reached. Every name on Meta carries a short tag (baza:xxxx), so a
 * step whose answer was lost is found again by that tag instead of being
 * made twice.
 *
 * Everything is made with status PAUSED and the ad set has a lifetime budget
 * equal to the approved total, so nothing runs or spends until a person turns
 * it on in Meta Ads Manager. The last step reads all three back from Meta and
 * only says "done" when each is paused and the budget is the approved one.
 */

export type LaunchStatus = 'RUNNING' | 'WAITING_MEDIA' | 'FAILED' | 'CHECK_NEEDED' | 'DONE';
export const LAUNCH_STEPS = ['CAMPAIGN', 'AD_SET', 'MEDIA', 'CREATIVE', 'AD', 'VERIFY'] as const;
const STEP_LABEL: Record<(typeof LAUNCH_STEPS)[number], string> = {
  CAMPAIGN: 'Campaign',
  AD_SET: 'Ad set and budget',
  MEDIA: 'Photo or video',
  CREATIVE: 'Ad words and picture',
  AD: 'Ad',
  VERIFY: 'Checked: all paused',
};

const LOCK_MS = 3 * 60_000;

export interface LaunchView {
  status: LaunchStatus;
  step: string;
  note: string | null;
  steps: { key: string; label: string; done: boolean; current: boolean }[];
  remoteCampaignId: string | null;
  adsManagerUrl: string | null;
  attempts: number;
  finishedAt: Date | null;
}

type LaunchRow = Prisma.AdLaunchGetPayload<object>;
type CampaignRow = Awaited<ReturnType<typeof campaignFor>>;

/** The Ads Manager page for one campaign: where a person checks it and turns it on. */
export function adsManagerUrl(externalAccountId: string, remoteCampaignId: string | null): string {
  const act = externalAccountId.replace(/^act_/, '');
  const base = `https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=${encodeURIComponent(act)}`;
  return remoteCampaignId ? `${base}&selected_campaign_ids=${encodeURIComponent(remoteCampaignId)}` : base;
}

function viewOf(row: LaunchRow, externalAccountId: string): LaunchView {
  const at = row.status === 'DONE' ? LAUNCH_STEPS.length : LAUNCH_STEPS.indexOf(row.step as (typeof LAUNCH_STEPS)[number]);
  return {
    status: row.status as LaunchStatus,
    step: row.step,
    note: row.note,
    steps: LAUNCH_STEPS.map((key, i) => ({ key, label: STEP_LABEL[key], done: i < at, current: i === at && row.status !== 'DONE' })),
    remoteCampaignId: row.remoteCampaignId,
    adsManagerUrl: row.remoteCampaignId ? adsManagerUrl(externalAccountId, row.remoteCampaignId) : null,
    attempts: row.attempts,
    finishedAt: row.finishedAt,
  };
}

/** Where this campaign's launch stands, or null if it has not been started. */
export async function getLaunch(actor: AdActor, campaignId: string): Promise<LaunchView | null> {
  const campaign = await campaignFor(actor, campaignId);
  const row = await prisma.adLaunch.findUnique({ where: { campaignId } });
  return row ? viewOf(row, campaign.adAccount.externalAccountId) : null;
}

/** Launches for several campaigns at once (for lists), already scoped to campaigns the caller loaded. */
export async function launchesFor(campaigns: { id: string; adAccount: { externalAccountId: string } }[]): Promise<Map<string, LaunchView>> {
  if (campaigns.length === 0) return new Map();
  const rows = await prisma.adLaunch.findMany({ where: { campaignId: { in: campaigns.map((c) => c.id) } } });
  const acct = new Map(campaigns.map((c) => [c.id, c.adAccount.externalAccountId]));
  return new Map(rows.map((r) => [r.campaignId, viewOf(r, acct.get(r.campaignId) ?? '')]));
}

/** Everything checked before anything is sent. Throws with the reason. */
async function preflight(actor: AdActor, row: CampaignRow, brand: { id: string; slug: string }) {
  if (actor.kind !== 'USER') throw new AdAccessError('Only a person can create an ad on the platform.');
  if (row.platform !== 'META') {
    await audit(actor, 'campaign.launch_refused', { type: 'AdCampaign', id: row.id, brandId: row.brandId }, { reason: 'NO_ADAPTER', phase: isAdPlatform(row.platform) ? AD_PLATFORMS[row.platform].phase : null });
    throw new AdRuleError(`Creating campaigns on ${row.platform} is built in a later phase. Nothing was sent to the platform and no money was spent.`);
  }
  if (row.status !== 'APPROVED') throw new AdRuleError('Only an approved campaign can be created on Meta.');
  if (!row.approvedHash || row.approvedHash !== row.configHash || campaignHashOf(row) !== row.configHash) {
    throw new AdRuleError('The approval does not match the current settings. Send it for approval again.');
  }
  if (row.adAccount.status !== 'VERIFIED') throw new AdRuleError('The ad account must be checked successfully first: pick it again from the brand\'s Facebook login.');
  if (row.adAccount.brandId !== row.brandId) throw new AdAccessError();
  if (row.adAccount.currency.toUpperCase() !== row.currency.toUpperCase()) throw new AdRuleError(`The ad account is in ${row.adAccount.currency} but the budget is in ${row.currency}.`);
  const problems = metaLaunchProblems({ platform: row.platform, objective: row.objective, currency: row.currency, endAt: row.endAt, adAccount: row.adAccount, creative: row.creative });
  if (problems.length) throw new AdRuleError(problems[0]);
  const room = await campaignRoom(row.brandId, row.platform, row.budgetPeriod, row.currency, row.id);
  if (!room.ok || row.totalBudgetCents > room.remaining) throw new AdRuleError(room.ok ? 'Not enough approved budget left this month.' : room.reason);
  const graph = metaGraph();
  if (!graph.isConfigured()) throw new AdRuleError('Connections are not set up on this server, so nothing can be sent to Meta.');
  if (!(await graph.isConnected(brand))) throw new AdRuleError('Sign in with Facebook for this brand first (Ad accounts tab).');
}

/**
 * Creates the approved campaign on Meta, paused, or carries on with one that
 * stopped part-way. Never turns anything on. Returns where it got to; Meta's
 * refusals come back as a FAILED launch with Meta's own words.
 */
export async function launchCampaign(actor: AdActor, id: string): Promise<LaunchView> {
  const row = await campaignFor(actor, id, 'campaigns.launch');
  const brand = await brandFor(actor, row.brandId, 'campaigns.launch');
  const existing = await prisma.adLaunch.findUnique({ where: { campaignId: id } });
  if (existing?.status === 'DONE') return viewOf(existing, row.adAccount.externalAccountId);
  if (existing && existing.configHash !== row.configHash) throw new AdRuleError('This campaign changed after it was started on Meta. Ask for help; nothing more was sent.');
  await preflight(actor, row, brand);

  let launch = existing;
  if (!launch) {
    try {
      launch = await prisma.adLaunch.create({
        data: { campaignId: id, brandId: row.brandId, accountId: actor.accountId, configHash: row.configHash, tag: id.slice(-8), startedBy: actor.id },
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') launch = await prisma.adLaunch.findUniqueOrThrow({ where: { campaignId: id } });
      else throw err;
    }
  }

  // One run at a time. A run that crashed frees itself after LOCK_MS.
  const now = new Date();
  const claimed = await prisma.adLaunch.updateMany({
    where: { id: launch.id, status: { not: 'DONE' }, OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] },
    data: { lockedUntil: new Date(now.getTime() + LOCK_MS), status: 'RUNNING', note: null, attempts: { increment: 1 } },
  });
  if (claimed.count === 0) throw new AdRuleError('This ad is being created right now. Wait a minute and look again.');
  launch = await prisma.adLaunch.findUniqueOrThrow({ where: { id: launch.id } });

  // From here on the campaign cannot be edited: the key marks it as started.
  if (!row.remoteRequestKey) await prisma.adCampaign.update({ where: { id }, data: { remoteRequestKey: `launch:${launch.id}` } });
  if (launch.attempts === 1) await audit(actor, 'campaign.launch_started', { type: 'AdCampaign', id, brandId: row.brandId }, { adAccount: row.adAccount.externalAccountId, configVersion: row.configVersion });

  const steps = new LaunchSteps(actor, row, brand, launch);
  let final: LaunchRow;
  try {
    final = await steps.run();
  } catch (err) {
    const note = err instanceof AdRuleError || err instanceof AdAccessError ? err.message : 'Something went wrong on our side. Nothing more was sent; try again.';
    if (!(err instanceof AdRuleError || err instanceof AdAccessError)) console.error('[ads] launch failed', id, err instanceof Error ? err.message : 'unknown');
    final = await prisma.adLaunch.update({ where: { id: launch.id }, data: { status: 'FAILED', note, lockedUntil: null } });
    await audit(actor, 'campaign.launch_failed', { type: 'AdCampaign', id, brandId: row.brandId }, { step: final.step, meta: err instanceof MetaGraphError });
  }
  return viewOf(final, row.adAccount.externalAccountId);
}

type GraphObject = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v) : null);

/** Meta placement names for the placements picked here. Empty means Meta picks (all of them). */
function placementTargeting(placements: string[]): Record<string, string[]> {
  const all: readonly string[] = AD_PLATFORMS.META.placements;
  const picked = placements.filter((p) => all.includes(p));
  if (picked.length === 0 || picked.length === all.length) return {};
  const fb: string[] = [];
  const ig: string[] = [];
  for (const p of picked) {
    if (p === 'FACEBOOK_FEED') fb.push('feed');
    if (p === 'FACEBOOK_STORIES') fb.push('story');
    if (p === 'FACEBOOK_REELS') fb.push('facebook_reels');
    if (p === 'INSTAGRAM_FEED') ig.push('stream');
    if (p === 'INSTAGRAM_STORIES') ig.push('story');
    if (p === 'INSTAGRAM_REELS') ig.push('reels');
  }
  return {
    publisher_platforms: [...(fb.length ? ['facebook'] : []), ...(ig.length ? ['instagram'] : [])],
    ...(fb.length ? { facebook_positions: fb } : {}),
    ...(ig.length ? { instagram_positions: ig } : {}),
  };
}

class LaunchSteps {
  private readonly act: string;
  constructor(
    private readonly actor: AdActor,
    private readonly c: CampaignRow,
    private readonly brand: { id: string; slug: string },
    private launch: LaunchRow,
  ) {
    this.act = `act_${c.adAccount.externalAccountId.replace(/^act_/, '')}`;
  }

  private send(req: GraphRequest) {
    return metaGraph().request(this.brand, req);
  }

  private save(data: Prisma.AdLaunchUpdateInput) {
    return prisma.adLaunch.update({ where: { id: this.launch.id }, data }).then((r) => (this.launch = r));
  }

  private named(what: string) {
    return `${this.c.name.slice(0, 180)}${what ? ` · ${what}` : ''} · baza:${this.launch.tag}`;
  }

  /** Finds something made on an earlier try whose answer was lost, by its tag. */
  private async findByTag(edge: 'campaigns' | 'adsets' | 'ads', parent?: { field: string; id: string }): Promise<string | null> {
    const res = await this.send({
      method: 'GET',
      path: `${this.act}/${edge}`,
      query: {
        fields: parent ? `id,name,${parent.field}` : 'id,name',
        filtering: JSON.stringify([{ field: 'name', operator: 'CONTAIN', value: `baza:${this.launch.tag}` }]),
        limit: 10,
      },
    });
    const rows = Array.isArray(res.data) ? (res.data as GraphObject[]) : [];
    const hit = rows.find((r) => String(r.name ?? '').includes(`baza:${this.launch.tag}`) && (!parent || str(r[parent.field]) === parent.id));
    return hit ? str(hit.id) : null;
  }

  async run(): Promise<LaunchRow> {
    if (!this.launch.remoteCampaignId) await this.campaign();
    if (!this.launch.remoteAdSetId) await this.adSet();
    if (!this.launch.remoteImageHash && !this.launch.remoteVideoId) await this.uploadMedia();
    if (this.launch.remoteVideoId && !this.launch.remoteCreativeId) {
      const ready = await this.videoReady();
      if (!ready) return this.launch;
    }
    if (!this.launch.remoteCreativeId) await this.creative();
    if (!this.launch.remoteAdId) await this.ad();
    return this.verify();
  }

  private async campaign() {
    await this.save({ step: 'CAMPAIGN' });
    const goal = META_GOALS[this.c.objective];
    let remoteId = await this.findByTag('campaigns');
    if (!remoteId) {
      const res = await this.send({
        method: 'POST',
        path: `${this.act}/campaigns`,
        body: { name: this.named(''), objective: goal.objective, status: 'PAUSED', special_ad_categories: [], is_adset_budget_sharing_enabled: false },
      });
      remoteId = str(res.id);
    }
    if (!remoteId) throw new MetaGraphError('Meta did not say which campaign it made. Press the button again to find it.');
    await this.save({ remoteCampaignId: remoteId });
    await prisma.adCampaign.update({ where: { id: this.c.id }, data: { remoteCampaignId: remoteId } });
  }

  private async adSet() {
    await this.save({ step: 'AD_SET' });
    const campaignId = this.launch.remoteCampaignId!;
    let remoteId = await this.findByTag('adsets', { field: 'campaign_id', id: campaignId });
    if (!remoteId) {
      const goal = META_GOALS[this.c.objective];
      const audience = asObject(this.c.audience);
      const countries = asStringArray(audience.countries);
      const ageMin = Math.min(65, Math.max(18, Number(audience.ageMin) || 18));
      const ageMax = Math.min(65, Math.max(ageMin, Number(audience.ageMax) || 65));
      const now = Date.now();
      const start = this.c.startAt && this.c.startAt.getTime() > now ? this.c.startAt : null;
      const res = await this.send({
        method: 'POST',
        path: `${this.act}/adsets`,
        body: {
          name: this.named('ad set'),
          campaign_id: campaignId,
          status: 'PAUSED',
          // The approved total is the most Meta may ever spend on this ad set.
          lifetime_budget: this.c.totalBudgetCents,
          ...(start ? { start_time: start.toISOString() } : {}),
          end_time: this.c.endAt!.toISOString(),
          billing_event: 'IMPRESSIONS',
          optimization_goal: goal.optimization,
          bid_strategy: 'LOWEST_COST_WITHOUT_CAP',
          ...(this.c.objective === 'ENGAGEMENT' ? { destination_type: 'ON_POST' } : {}),
          ...(this.c.objective === 'TRAFFIC' ? { destination_type: 'WEBSITE' } : {}),
          targeting: {
            geo_locations: { countries },
            age_min: ageMin,
            age_max: ageMax,
            targeting_automation: { advantage_audience: 0 },
            ...placementTargeting(asStringArray(this.c.placements)),
          },
        },
      });
      remoteId = str(res.id);
    }
    if (!remoteId) throw new MetaGraphError('Meta did not say which ad set it made. Press the button again to find it.');
    await this.save({ remoteAdSetId: remoteId });
  }

  private async uploadMedia() {
    await this.save({ step: 'MEDIA' });
    const asset = this.c.creative?.assetRefId ? await prisma.adAssetRef.findUnique({ where: { id: this.c.creative.assetRefId } }) : null;
    if (!asset) throw new AdRuleError('The picked photo or video is no longer here. Nothing else was used in its place.');
    const media = await loadLaunchMedia(this.actor, this.brand, asset);
    if (media.kind === 'IMAGE') {
      const res = await this.send({ method: 'POST', path: `${this.act}/adimages`, body: { bytes: media.bytes.toString('base64'), name: media.fileName } });
      const images = asObject(res.images);
      const first = Object.values(images)[0];
      const hash = str(asObject(first).hash);
      if (!hash) throw new MetaGraphError('Meta did not accept the photo. Try another photo, or try again.');
      await this.save({ remoteImageHash: hash });
    } else {
      const res = await this.send({ method: 'POST', path: `${this.act}/advideos`, body: { file_url: media.url, name: this.named(media.fileName) } });
      const videoId = str(res.id);
      if (!videoId) throw new MetaGraphError('Meta did not accept the video. Try again in a minute.');
      await this.save({ remoteVideoId: videoId });
    }
  }

  /** Meta needs a moment to process a video. Until then the launch waits; Continue carries on. */
  private async videoReady(): Promise<boolean> {
    await this.save({ step: 'MEDIA' });
    const res = await this.send({ method: 'GET', path: this.launch.remoteVideoId!, query: { fields: 'status' } });
    const state = String(asObject(res.status).video_status ?? '').toLowerCase();
    if (state === 'ready') return true;
    if (state === 'error') throw new MetaGraphError('Meta could not process this video. Try a different file, or make the ad in Ads Manager.');
    await this.save({ status: 'WAITING_MEDIA', note: 'Meta is still processing the video. Press Continue in a minute or two.', lockedUntil: null });
    return false;
  }

  private async videoThumbnail(): Promise<string | null> {
    const res = await this.send({ method: 'GET', path: `${this.launch.remoteVideoId!}/thumbnails`, query: { fields: 'uri,is_preferred' } });
    const rows = Array.isArray(res.data) ? (res.data as GraphObject[]) : [];
    const pick = rows.find((r) => r.is_preferred) ?? rows[0];
    return pick ? str(pick.uri) : null;
  }

  private async creative() {
    await this.save({ step: 'CREATIVE' });
    const cr = this.c.creative!;
    const pageId = this.c.adAccount.pageId!;
    const link = withUtm(cr.destinationUrl!, asObject(cr.utm));
    const cta = { type: cr.callToAction, value: { link } };
    let spec: Record<string, unknown>;
    if (this.launch.remoteVideoId) {
      const thumb = await this.videoThumbnail();
      if (!thumb) throw new MetaGraphError('Meta has not made a cover picture for the video yet. Press Continue in a minute.');
      spec = {
        page_id: pageId,
        video_data: {
          video_id: this.launch.remoteVideoId,
          message: cr.primaryText,
          ...(cr.headline ? { title: cr.headline } : {}),
          ...(cr.description ? { link_description: cr.description } : {}),
          image_url: thumb,
          call_to_action: cta,
        },
      };
    } else {
      spec = {
        page_id: pageId,
        link_data: {
          message: cr.primaryText,
          link,
          ...(cr.headline ? { name: cr.headline } : {}),
          ...(cr.description ? { description: cr.description } : {}),
          image_hash: this.launch.remoteImageHash,
          call_to_action: cta,
        },
      };
    }
    const res = await this.send({ method: 'POST', path: `${this.act}/adcreatives`, body: { name: this.named('creative'), object_story_spec: spec } });
    const remoteId = str(res.id);
    if (!remoteId) throw new MetaGraphError('Meta did not say which creative it made. Press the button again.');
    await this.save({ remoteCreativeId: remoteId });
  }

  private async ad() {
    await this.save({ step: 'AD' });
    const adSetId = this.launch.remoteAdSetId!;
    let remoteId = await this.findByTag('ads', { field: 'adset_id', id: adSetId });
    if (!remoteId) {
      const res = await this.send({
        method: 'POST',
        path: `${this.act}/ads`,
        body: { name: this.named('ad'), adset_id: adSetId, creative: { creative_id: this.launch.remoteCreativeId }, status: 'PAUSED' },
      });
      remoteId = str(res.id);
    }
    if (!remoteId) throw new MetaGraphError('Meta did not say which ad it made. Press the button again to find it.');
    await this.save({ remoteAdId: remoteId });
  }

  /** Reads all three back. Done only if each is paused and the budget is exactly the approved total. */
  private async verify(): Promise<LaunchRow> {
    await this.save({ step: 'VERIFY' });
    const [camp, adSet, ad] = await Promise.all([
      this.send({ method: 'GET', path: this.launch.remoteCampaignId!, query: { fields: 'status' } }),
      this.send({ method: 'GET', path: this.launch.remoteAdSetId!, query: { fields: 'status,lifetime_budget,daily_budget' } }),
      this.send({ method: 'GET', path: this.launch.remoteAdId!, query: { fields: 'status' } }),
    ]);
    const wrong: string[] = [];
    if (camp.status !== 'PAUSED') wrong.push(`the campaign shows ${str(camp.status) ?? 'no status'}`);
    if (adSet.status !== 'PAUSED') wrong.push(`the ad set shows ${str(adSet.status) ?? 'no status'}`);
    if (ad.status !== 'PAUSED') wrong.push(`the ad shows ${str(ad.status) ?? 'no status'}`);
    if (Number(adSet.lifetime_budget) !== this.c.totalBudgetCents) wrong.push('the ad set budget is not the approved total');
    if (Number(adSet.daily_budget) > 0) wrong.push('the ad set has a daily budget as well');
    if (wrong.length) {
      const note = `Made on Meta, but please look in Ads Manager before turning anything on: ${wrong.join('; ')}.`;
      await audit(this.actor, 'campaign.launch_check_needed', { type: 'AdCampaign', id: this.c.id, brandId: this.c.brandId }, { problems: wrong });
      return this.save({ status: 'CHECK_NEEDED', note, lockedUntil: null });
    }
    await prisma.adCampaign.update({ where: { id: this.c.id }, data: { status: 'PAUSED' } });
    await audit(this.actor, 'campaign.created_remote_paused', { type: 'AdCampaign', id: this.c.id, brandId: this.c.brandId }, {
      remoteCampaignId: this.launch.remoteCampaignId,
      remoteAdSetId: this.launch.remoteAdSetId,
      remoteAdId: this.launch.remoteAdId,
      lifetimeBudgetCents: this.c.totalBudgetCents,
    });
    return this.save({ step: 'DONE', status: 'DONE', note: null, lockedUntil: null, finishedAt: new Date() });
  }
}
