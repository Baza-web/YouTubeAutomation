import { Prisma } from '@prisma/client';
import { prisma } from '../prisma/client.js';
import { AdAccessError, AdRuleError, assertCan, brandFor, brandScope, type AdActor } from './access.js';
import { audit } from './audit.js';
import { requestApproval, supersedeApprovals } from './approvals.service.js';
import { campaignRoom } from './budgets.service.js';
import { adapterFor } from './meta-ads.adapter.js';
import { AD_PLATFORMS, isAdPlatform, periodOf } from './platforms.js';
import { asObject, asStringArray, fingerprint, isHttpsUrl } from './util.js';

/**
 * Campaigns, from draft to (in Phase 1) a paused campaign on the platform.
 *
 *   DRAFT → submit → VALIDATION_REQUIRED (problems listed) or PENDING_APPROVAL
 *         → a different person approves → APPROVED
 *         → launch (Phase 1) → created PAUSED on the platform
 *
 * configHash fingerprints every setting that changes what is shown, to whom
 * or for how much. Approval is stored against that hash; any later change
 * gives a new hash, drops the approval and supersedes open requests.
 * Campaigns that are live on a platform cannot be edited here at all.
 */

/** Statuses where the campaign may exist on a platform. Editing those is refused. */
const LIVE_STATUSES = ['SCHEDULED', 'ACTIVE', 'PAUSED', 'COMPLETED'];

type CreativeLike = {
  id: string;
  assetRefId: string | null;
  postResolutionId: string | null;
  primaryText: string;
  headline: string;
  description: string;
  callToAction: string;
  destinationUrl: string | null;
  utm: unknown;
  placements: unknown;
} | null;

type CampaignLike = {
  adAccountId: string;
  platform: string;
  name: string;
  objective: string;
  creativeId: string | null;
  audience: unknown;
  placements: unknown;
  tracking: unknown;
  currency: string;
  dailyBudgetCents: number;
  totalBudgetCents: number;
  startAt: Date | null;
  endAt: Date | null;
  budgetPeriod: string;
  creative?: CreativeLike;
};

/** The fingerprint of everything material about a campaign, its creative included. */
export function campaignHashOf(c: CampaignLike): string {
  const creative = c.creative
    ? {
        id: c.creative.id,
        assetRefId: c.creative.assetRefId,
        postResolutionId: c.creative.postResolutionId,
        primaryText: c.creative.primaryText,
        headline: c.creative.headline,
        description: c.creative.description,
        callToAction: c.creative.callToAction,
        destinationUrl: c.creative.destinationUrl,
        utm: c.creative.utm,
        placements: c.creative.placements,
      }
    : null;
  return fingerprint({
    adAccountId: c.adAccountId,
    platform: c.platform,
    name: c.name,
    objective: c.objective,
    creativeId: c.creativeId,
    creative,
    audience: c.audience ?? {},
    placements: c.placements ?? [],
    tracking: c.tracking ?? {},
    currency: c.currency,
    dailyBudgetCents: c.dailyBudgetCents,
    totalBudgetCents: c.totalBudgetCents,
    startAt: c.startAt ? c.startAt.toISOString() : null,
    endAt: c.endAt ? c.endAt.toISOString() : null,
    budgetPeriod: c.budgetPeriod,
  });
}

export interface CampaignInput {
  adAccountId: string;
  name: string;
  objective: string;
  creativeId?: string | null;
  audience?: { countries?: string[]; ageMin?: number; ageMax?: number; genders?: string[]; interests?: string[]; languages?: string[] };
  placements?: string[];
  tracking?: { pixelId?: string; conversionEvent?: string };
  dailyBudgetCents: number;
  totalBudgetCents: number;
  startAt?: string | Date | null;
  endAt?: string | Date | null;
}

function toDate(value: string | Date | null | undefined): Date | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) throw new AdRuleError('That date could not be read.');
  return d;
}

async function loadAdAccount(actor: AdActor, brandId: string, adAccountId: string) {
  const account = await prisma.adAccount.findUnique({ where: { id: adAccountId } });
  if (!account || account.accountId !== actor.accountId || account.brandId !== brandId || account.removedAt) throw new AdAccessError();
  if (account.status === 'DISABLED') throw new AdRuleError('That ad account is switched off.');
  return account;
}

async function loadCreative(brandId: string, platform: string, creativeId: string | null | undefined) {
  if (!creativeId) return null;
  const creative = await prisma.adCreative.findUnique({ where: { id: creativeId } });
  if (!creative || creative.brandId !== brandId) throw new AdAccessError();
  if (creative.platform !== platform) throw new AdRuleError('That creative was made for another platform.');
  if (creative.status === 'ARCHIVED') throw new AdRuleError('That creative is archived.');
  return creative;
}

function checkShape(platform: string, input: Pick<CampaignInput, 'name' | 'objective' | 'placements' | 'dailyBudgetCents' | 'totalBudgetCents'>) {
  if (!isAdPlatform(platform)) throw new AdRuleError('Unknown platform.');
  const spec = AD_PLATFORMS[platform];
  if (!input.name?.trim()) throw new AdRuleError('Give the campaign a name.');
  if (!(spec.objectives as readonly string[]).includes(input.objective)) throw new AdRuleError(`${spec.label} has no objective called ${input.objective}.`);
  const bad = (input.placements ?? []).filter((p) => !(spec.placements as readonly string[]).includes(p));
  if (bad.length) throw new AdRuleError(`Not a ${spec.label} placement: ${bad.join(', ')}.`);
  for (const v of [input.dailyBudgetCents, input.totalBudgetCents]) {
    if (!Number.isSafeInteger(v) || v < 0) throw new AdRuleError('Budgets are amounts of zero or more.');
  }
}

export async function createCampaign(actor: AdActor, brandId: string, input: CampaignInput) {
  await brandFor(actor, brandId, 'campaigns.edit');
  const account = await loadAdAccount(actor, brandId, input.adAccountId);
  checkShape(account.platform, input);
  const creative = await loadCreative(brandId, account.platform, input.creativeId);
  const startAt = toDate(input.startAt);
  const endAt = toDate(input.endAt);
  const data = {
    brandId,
    adAccountId: account.id,
    platform: account.platform,
    name: input.name.trim(),
    objective: input.objective,
    creativeId: creative?.id ?? null,
    audience: (input.audience ?? {}) as Prisma.InputJsonValue,
    placements: input.placements ?? [],
    tracking: (input.tracking ?? {}) as Prisma.InputJsonValue,
    // A campaign spends in its ad account's currency; nothing is converted.
    currency: account.currency,
    dailyBudgetCents: input.dailyBudgetCents,
    totalBudgetCents: input.totalBudgetCents,
    startAt,
    endAt,
    budgetPeriod: periodOf(startAt ?? new Date()),
  };
  const configHash = campaignHashOf({ ...data, creative });
  const row = await prisma.adCampaign.create({
    data: { ...data, status: 'DRAFT', configVersion: 1, configHash, createdBy: actor.id, createdByAi: actor.kind === 'AI' },
  });
  await audit(actor, 'campaign.created', { type: 'AdCampaign', id: row.id, brandId }, { platform: row.platform, objective: row.objective, byAi: row.createdByAi });
  return row;
}

async function campaignFor(actor: AdActor, id: string, permission: Parameters<typeof brandFor>[2] = 'view') {
  const row = await prisma.adCampaign.findUnique({ where: { id }, include: { creative: true, adAccount: true } });
  if (!row) throw new AdAccessError();
  await brandFor(actor, row.brandId, permission);
  return row;
}

/**
 * Re-fingerprints a campaign after a change. If anything material changed,
 * the approval lapses: approved fields cleared, open requests superseded,
 * status back to DRAFT, and the version goes up.
 */
async function rehash(actor: AdActor, campaignId: string, reason: string) {
  const row = await prisma.adCampaign.findUniqueOrThrow({ where: { id: campaignId }, include: { creative: true } });
  const hash = campaignHashOf(row);
  if (hash === row.configHash) return row;
  const hadApproval = !!row.approvedHash || row.status === 'PENDING_APPROVAL';
  const updated = await prisma.$transaction(async (tx) => {
    await supersedeApprovals(row.id, `Changed after it was sent: ${reason}`, tx);
    const next = await tx.adCampaign.update({
      where: { id: row.id },
      data: {
        configHash: hash,
        configVersion: row.configVersion + 1,
        approvedHash: null,
        approvedVersion: null,
        validationIssues: [],
        status: ['APPROVED', 'PENDING_APPROVAL', 'REJECTED', 'VALIDATION_REQUIRED'].includes(row.status) ? 'DRAFT' : row.status,
      },
    });
    await audit(actor, hadApproval ? 'campaign.approval_invalidated' : 'campaign.changed', { type: 'AdCampaign', id: row.id, brandId: row.brandId }, { reason, fromVersion: row.configVersion, toVersion: next.configVersion }, tx);
    return next;
  });
  return updated;
}

export async function updateCampaign(actor: AdActor, id: string, patch: Partial<CampaignInput>) {
  const row = await campaignFor(actor, id, 'campaigns.edit');
  if (row.remoteCampaignId || LIVE_STATUSES.includes(row.status)) {
    throw new AdRuleError('This campaign exists on the platform. Live campaigns are not changed from here.');
  }
  if (row.status === 'ARCHIVED') throw new AdRuleError('This campaign is archived.');
  if (patch.adAccountId && patch.adAccountId !== row.adAccountId) {
    const account = await loadAdAccount(actor, row.brandId, patch.adAccountId);
    if (account.platform !== row.platform) throw new AdRuleError('Pick an ad account on the same platform, or start a new campaign.');
  }
  const next = {
    name: patch.name ?? row.name,
    objective: patch.objective ?? row.objective,
    placements: patch.placements ?? asStringArray(row.placements),
    dailyBudgetCents: patch.dailyBudgetCents ?? row.dailyBudgetCents,
    totalBudgetCents: patch.totalBudgetCents ?? row.totalBudgetCents,
  };
  checkShape(row.platform, next);
  const creative = patch.creativeId !== undefined ? await loadCreative(row.brandId, row.platform, patch.creativeId) : row.creative;
  const startAt = patch.startAt !== undefined ? toDate(patch.startAt) : row.startAt;
  const endAt = patch.endAt !== undefined ? toDate(patch.endAt) : row.endAt;
  let currency = row.currency;
  if (patch.adAccountId) currency = (await prisma.adAccount.findUniqueOrThrow({ where: { id: patch.adAccountId } })).currency;
  await prisma.adCampaign.update({
    where: { id },
    data: {
      ...next,
      adAccountId: patch.adAccountId ?? row.adAccountId,
      creativeId: creative?.id ?? null,
      audience: (patch.audience ?? asObject(row.audience)) as Prisma.InputJsonValue,
      tracking: (patch.tracking ?? asObject(row.tracking)) as Prisma.InputJsonValue,
      currency,
      startAt,
      endAt,
      budgetPeriod: periodOf(startAt ?? row.createdAt),
    },
  });
  return rehash(actor, id, `edited ${Object.keys(patch).join(', ')}`);
}

/** Called after a creative changes, for every campaign that uses it. */
export async function refreshCampaignsForCreative(actor: AdActor, creativeId: string) {
  const campaigns = await prisma.adCampaign.findMany({ where: { creativeId, status: { not: 'ARCHIVED' } }, select: { id: true } });
  for (const c of campaigns) await rehash(actor, c.id, 'its creative was edited');
}

/** True when a campaign that exists (or may exist) on a platform uses this creative. */
export async function creativeInLiveUse(creativeId: string): Promise<boolean> {
  const n = await prisma.adCampaign.count({ where: { creativeId, OR: [{ remoteCampaignId: { not: null } }, { status: { in: LIVE_STATUSES } }] } });
  return n > 0;
}

export interface ValidationIssue {
  field: string;
  message: string;
  /** error: blocks sending for approval. warning: shown, and blocks launch only. */
  severity: 'error' | 'warning';
}

/** Everything that would stop this campaign from being approved or launched, in plain words. */
export async function validateCampaign(c: Awaited<ReturnType<typeof campaignFor>>): Promise<ValidationIssue[]> {
  const issues: ValidationIssue[] = [];
  const spec = isAdPlatform(c.platform) ? AD_PLATFORMS[c.platform] : null;
  if (!spec) return [{ field: 'platform', message: 'Unknown platform.', severity: 'error' }];
  if (!c.creative) issues.push({ field: 'creative', message: 'Pick a creative (an asset with ad text, or an existing post).', severity: 'error' });
  if (c.creative && !c.creative.postResolutionId && !c.creative.primaryText.trim()) issues.push({ field: 'creative', message: 'The creative has no ad text.', severity: 'error' });
  if (c.creative && ['TRAFFIC', 'SALES', 'LEADS'].includes(c.objective) && !c.creative.destinationUrl && !['SEND_MESSAGE', 'WHATSAPP_MESSAGE'].includes(c.creative.callToAction)) {
    issues.push({ field: 'destination', message: 'This objective needs a landing page or a message button.', severity: 'error' });
  }
  if (c.creative?.destinationUrl && !isHttpsUrl(c.creative.destinationUrl)) issues.push({ field: 'destination', message: 'The landing page must be https://.', severity: 'error' });
  if (c.dailyBudgetCents < spec.minDailyBudgetCents) issues.push({ field: 'dailyBudget', message: `${spec.label} needs at least ${(spec.minDailyBudgetCents / 100).toFixed(2)} a day.`, severity: 'error' });
  if (c.totalBudgetCents < c.dailyBudgetCents) issues.push({ field: 'totalBudget', message: 'The total budget is less than one day of spend.', severity: 'error' });
  if (!c.startAt) issues.push({ field: 'startAt', message: 'Set a start date.', severity: 'error' });
  if (!c.endAt) issues.push({ field: 'endAt', message: 'Set an end date, so spend has a limit in time too.', severity: 'error' });
  if (c.startAt && c.endAt && c.endAt <= c.startAt) issues.push({ field: 'endAt', message: 'The end is before the start.', severity: 'error' });
  if (c.startAt && c.endAt && c.endAt > c.startAt) {
    const days = Math.ceil((c.endAt.getTime() - c.startAt.getTime()) / 86_400_000);
    if (c.dailyBudgetCents * days < c.totalBudgetCents) {
      issues.push({ field: 'totalBudget', message: `At this daily limit only ${((c.dailyBudgetCents * days) / 100).toFixed(2)} can be spent in ${days} days.`, severity: 'warning' });
    }
    if (periodOf(c.endAt) !== c.budgetPeriod) issues.push({ field: 'endAt', message: `The campaign runs past ${c.budgetPeriod}; all of it counts against that month's budget.`, severity: 'warning' });
  }
  if (asStringArray(asObject(c.audience).countries).length === 0) issues.push({ field: 'audience', message: 'Pick at least one country.', severity: 'error' });
  if (c.creative?.postResolutionId) {
    const res = await prisma.adPostResolution.findUnique({ where: { id: c.creative.postResolutionId } });
    if (!res || res.status !== 'RESOLVED' || !res.eligible) issues.push({ field: 'creative', message: 'The post it promotes is no longer eligible.', severity: 'error' });
  }
  const room = await campaignRoom(c.brandId, c.platform, c.budgetPeriod, c.currency, c.id);
  if (!room.ok) issues.push({ field: 'budget', message: room.reason, severity: 'error' });
  else if (c.totalBudgetCents > room.remaining) {
    issues.push({ field: 'budget', message: `Only ${(room.remaining / 100).toFixed(2)} ${c.currency} of this month's ${c.platform} budget is left.`, severity: 'error' });
  }
  if (c.adAccount.status !== 'VERIFIED') {
    issues.push({ field: 'adAccount', message: `The ad account has not been checked successfully (${c.adAccount.status}). It must be before launch.`, severity: 'warning' });
  }
  return issues;
}

export async function checkCampaign(actor: AdActor, id: string) {
  const row = await campaignFor(actor, id);
  return validateCampaign(row);
}

/** Sends the current version for approval, after validation. */
export async function submitCampaign(actor: AdActor, id: string) {
  const row = await campaignFor(actor, id, 'campaigns.edit');
  if (!['DRAFT', 'VALIDATION_REQUIRED', 'REJECTED'].includes(row.status)) throw new AdRuleError(`A ${row.status.toLowerCase()} campaign cannot be sent for approval.`);
  if (campaignHashOf(row) !== row.configHash) throw new AdRuleError('This campaign changed underneath; reload it.');
  const issues = await validateCampaign(row);
  const blocking = issues.filter((i) => i.severity === 'error');
  if (blocking.length) {
    await prisma.adCampaign.update({ where: { id }, data: { status: 'VALIDATION_REQUIRED', validationIssues: issues as unknown as Prisma.InputJsonValue } });
    await audit(actor, 'campaign.validation_failed', { type: 'AdCampaign', id, brandId: row.brandId }, { issues: blocking.map((i) => i.field) });
    return { submitted: false as const, issues };
  }
  await prisma.adCampaign.update({ where: { id }, data: { status: 'PENDING_APPROVAL', validationIssues: issues as unknown as Prisma.InputJsonValue } });
  const request = await requestApproval(actor, {
    brandId: row.brandId,
    kind: 'CAMPAIGN_LAUNCH',
    subjectId: row.id,
    configVersion: row.configVersion,
    configHash: row.configHash,
    snapshot: {
      name: row.name,
      platform: row.platform,
      adAccount: { id: row.adAccount.id, externalAccountId: row.adAccount.externalAccountId, name: row.adAccount.name },
      objective: row.objective,
      currency: row.currency,
      dailyBudgetCents: row.dailyBudgetCents,
      totalBudgetCents: row.totalBudgetCents,
      startAt: row.startAt?.toISOString() ?? null,
      endAt: row.endAt?.toISOString() ?? null,
      audience: row.audience,
      placements: row.placements,
      creative: row.creative
        ? { id: row.creative.id, name: row.creative.name, existingPost: !!row.creative.postResolutionId, primaryText: row.creative.primaryText, headline: row.creative.headline, callToAction: row.creative.callToAction, destinationUrl: row.creative.destinationUrl }
        : null,
      warnings: issues.map((i) => i.message),
      createdByAi: row.createdByAi,
    } as Record<string, unknown>,
  });
  return { submitted: true as const, issues, requestId: request.id };
}

/**
 * Launch. Phase 0 has no campaign-creation adapter, so after every check
 * passes this stops and says so: nothing is sent to any platform. When a
 * Phase 1 adapter exists, it creates the campaign PAUSED, keyed by
 * remoteRequestKey so a retry can never create a second one.
 */
export async function launchCampaign(actor: AdActor, id: string) {
  const row = await campaignFor(actor, id, 'campaigns.launch');
  if (actor.kind !== 'USER') throw new AdAccessError('Only a person can launch a campaign.');
  if (row.status !== 'APPROVED') throw new AdRuleError('Only an approved campaign can be launched.');
  const hash = campaignHashOf(row);
  if (!row.approvedHash || row.approvedHash !== row.configHash || hash !== row.configHash) {
    throw new AdRuleError('The approval does not match the current settings. Send it for approval again.');
  }
  if (row.adAccount.status !== 'VERIFIED') throw new AdRuleError('The ad account must be checked successfully before launch.');
  const room = await campaignRoom(row.brandId, row.platform, row.budgetPeriod, row.currency, row.id);
  if (!room.ok || row.totalBudgetCents > room.remaining) throw new AdRuleError(room.ok ? 'Not enough approved budget left.' : room.reason);

  const adapter = adapterFor(row.platform);
  if (!adapter?.createPausedCampaign) {
    await audit(actor, 'campaign.launch_refused', { type: 'AdCampaign', id, brandId: row.brandId }, { reason: 'NO_ADAPTER', phase: isAdPlatform(row.platform) ? AD_PLATFORMS[row.platform].phase : null });
    throw new AdRuleError(`Creating campaigns on ${row.platform} is built in a later phase. Nothing was sent to the platform and no money was spent.`);
  }

  // Phase 1 path. The key is stored before the call, so a retry after a timeout finds it.
  const requestKey = row.remoteRequestKey ?? `${row.id}:${row.configHash.slice(0, 16)}`;
  if (!row.remoteRequestKey) await prisma.adCampaign.update({ where: { id }, data: { remoteRequestKey: requestKey } });
  const result = await adapter.createPausedCampaign({ externalAccountId: row.adAccount.externalAccountId, requestKey, config: row });
  const updated = await prisma.adCampaign.update({ where: { id }, data: { remoteCampaignId: result.remoteId, status: 'PAUSED' } });
  await audit(actor, 'campaign.created_remote_paused', { type: 'AdCampaign', id, brandId: row.brandId }, { remoteCampaignId: result.remoteId });
  return updated;
}

export async function archiveCampaign(actor: AdActor, id: string) {
  const row = await campaignFor(actor, id, 'campaigns.edit');
  if (row.remoteCampaignId || LIVE_STATUSES.includes(row.status)) throw new AdRuleError('A campaign on the platform is stopped there first; it is not archived from here.');
  await prisma.$transaction(async (tx) => {
    await supersedeApprovals(id, 'Campaign archived.', tx);
    await tx.adCampaign.update({ where: { id }, data: { status: 'ARCHIVED', archivedAt: new Date() } });
    await audit(actor, 'campaign.archived', { type: 'AdCampaign', id, brandId: row.brandId }, {}, tx);
  });
}

export async function getCampaign(actor: AdActor, id: string) {
  return campaignFor(actor, id);
}

export async function listCampaigns(actor: AdActor, opts: { brandId?: string; status?: string } = {}) {
  assertCan(actor, 'view');
  const scope = opts.brandId ? { brandId: (await brandFor(actor, opts.brandId)).id } : await brandScope(actor);
  return prisma.adCampaign.findMany({
    where: { ...scope, ...(opts.status ? { status: opts.status } : { status: { not: 'ARCHIVED' } }) },
    include: { creative: true, adAccount: true },
    orderBy: { updatedAt: 'desc' },
  });
}
