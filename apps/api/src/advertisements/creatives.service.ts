import { prisma } from '../prisma/client.js';
import { AdAccessError, AdRuleError, brandFor, type AdActor } from './access.js';
import { audit } from './audit.js';
import { creativeInLiveUse, refreshCampaignsForCreative } from './campaigns.service.js';
import { AD_PLATFORMS, isAdPlatform } from './platforms.js';
import { asObject, asStringArray, isHttpsUrl } from './util.js';

/**
 * Creatives: what an ad shows. Either a picked asset (Drive, a social post's
 * media, a Content Engine video) with new ad copy, or an existing published
 * post promoted as it is. For an existing post the post's own caption and
 * media are what people see: they cannot be edited here, so the copy
 * fields stay empty and only the button and destination are added.
 */

export interface CreativeInput {
  platform: string;
  name: string;
  assetRefId?: string | null;
  postResolutionId?: string | null;
  primaryText?: string;
  headline?: string;
  description?: string;
  callToAction?: string;
  destinationUrl?: string | null;
  utm?: Record<string, string>;
  placements?: string[];
}

const LIMITS = { primaryText: 2200, headline: 255, description: 255 };

async function check(actor: AdActor, brandId: string, input: CreativeInput) {
  if (!isAdPlatform(input.platform)) throw new AdRuleError('Pick a platform.');
  const spec = AD_PLATFORMS[input.platform];
  if (!input.name.trim()) throw new AdRuleError('Give the creative a name.');
  if (!!input.assetRefId === !!input.postResolutionId) throw new AdRuleError('Pick one piece of content, or one existing post.');
  if (input.assetRefId) {
    const asset = await prisma.adAssetRef.findUnique({ where: { id: input.assetRefId } });
    if (!asset || asset.brandId !== brandId) throw new AdAccessError();
  }
  if (input.postResolutionId) {
    const res = await prisma.adPostResolution.findUnique({ where: { id: input.postResolutionId } });
    if (!res || res.brandId !== brandId) throw new AdAccessError();
    if (res.status !== 'RESOLVED' || !res.eligible) throw new AdRuleError('That post could not be promoted. See the reasons shown with it.');
    if (!spec.promotesExistingPosts) throw new AdRuleError(`${spec.label} does not promote existing social posts.`);
    if (input.platform !== 'META' && (res.platform === 'INSTAGRAM' || res.platform === 'FACEBOOK')) throw new AdRuleError('Facebook and Instagram posts are promoted through Meta.');
    if (input.primaryText?.trim() || input.headline?.trim()) {
      throw new AdRuleError('An existing post keeps its own caption. Leave the ad text empty; add a button and link instead.');
    }
  }
  const cta = input.callToAction || 'LEARN_MORE';
  if (!(spec.callToActions as readonly string[]).includes(cta)) throw new AdRuleError('That button is not offered on this platform.');
  for (const key of ['primaryText', 'headline', 'description'] as const) {
    if ((input[key] ?? '').length > LIMITS[key]) throw new AdRuleError(`The ${key} is too long (max ${LIMITS[key]} characters).`);
  }
  if (input.destinationUrl && !isHttpsUrl(input.destinationUrl)) throw new AdRuleError('The landing page must be an https:// address.');
  const placements = input.placements ?? [];
  const allowed = spec.placements as readonly string[];
  const bad = placements.filter((p) => !allowed.includes(p));
  if (bad.length) throw new AdRuleError(`Not a ${spec.label} placement: ${bad.join(', ')}.`);
  return { cta, placements };
}

export async function createCreative(actor: AdActor, brandId: string, input: CreativeInput) {
  await brandFor(actor, brandId, 'creatives.edit');
  const { cta, placements } = await check(actor, brandId, input);
  const row = await prisma.adCreative.create({
    data: {
      brandId,
      platform: input.platform,
      name: input.name.trim(),
      assetRefId: input.assetRefId || null,
      postResolutionId: input.postResolutionId || null,
      primaryText: input.primaryText?.trim() ?? '',
      headline: input.headline?.trim() ?? '',
      description: input.description?.trim() ?? '',
      callToAction: cta,
      destinationUrl: input.destinationUrl?.trim() || null,
      utm: input.utm ?? {},
      placements,
      status: 'READY',
      createdBy: actor.id,
    },
  });
  await audit(actor, 'creative.created', { type: 'AdCreative', id: row.id, brandId }, { platform: row.platform, existingPost: !!row.postResolutionId });
  return row;
}

export async function updateCreative(actor: AdActor, id: string, patch: Partial<CreativeInput>) {
  const row = await prisma.adCreative.findUnique({ where: { id } });
  if (!row) throw new AdAccessError();
  await brandFor(actor, row.brandId, 'creatives.edit');
  if (await creativeInLiveUse(id)) throw new AdRuleError('A campaign on the platform uses this creative. Make a new creative instead of changing a live one.');
  const next: CreativeInput = {
    platform: row.platform,
    name: patch.name ?? row.name,
    assetRefId: row.assetRefId,
    postResolutionId: row.postResolutionId,
    primaryText: patch.primaryText ?? row.primaryText,
    headline: patch.headline ?? row.headline,
    description: patch.description ?? row.description,
    callToAction: patch.callToAction ?? row.callToAction,
    destinationUrl: patch.destinationUrl === undefined ? row.destinationUrl : patch.destinationUrl,
    utm: (patch.utm ?? asObject(row.utm)) as Record<string, string>,
    placements: patch.placements ?? asStringArray(row.placements),
  };
  const { cta, placements } = await check(actor, row.brandId, next);
  const updated = await prisma.adCreative.update({
    where: { id },
    data: {
      name: next.name.trim(),
      primaryText: next.primaryText?.trim() ?? '',
      headline: next.headline?.trim() ?? '',
      description: next.description?.trim() ?? '',
      callToAction: cta,
      destinationUrl: next.destinationUrl?.trim() || null,
      utm: next.utm ?? {},
      placements,
    },
  });
  await audit(actor, 'creative.updated', { type: 'AdCreative', id, brandId: row.brandId }, { fields: Object.keys(patch) });
  // A creative change is a campaign change: any approval of a campaign using it lapses.
  await refreshCampaignsForCreative(actor, id);
  return updated;
}

export async function listCreatives(actor: AdActor, brandId: string) {
  await brandFor(actor, brandId);
  return prisma.adCreative.findMany({
    where: { brandId, status: { not: 'ARCHIVED' } },
    include: { assetRef: true, postResolution: true },
    orderBy: { createdAt: 'desc' },
  });
}
