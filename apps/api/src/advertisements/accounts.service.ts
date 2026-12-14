import { prisma } from '../prisma/client.js';
import { AdAccessError, AdRuleError, assertCan, brandFor, seesAllBrands, visibleBrands, type AdActor } from './access.js';
import { audit } from './audit.js';
import { adapterFor } from './meta-ads.adapter.js';
import { checkThroughBrandLogin } from './meta-login.js';
import { isAdPlatform, isCurrency } from './platforms.js';

/**
 * Advertising accounts. A brand can have any number, several on the same
 * platform. An account nobody has given a brand yet (brandId null) is only
 * visible to someone who sees every brand of the business.
 */

export interface AdAccountInput {
  brandId?: string | null;
  platform: string;
  externalAccountId: string;
  name: string;
  currency: string;
  pageId?: string | null;
  isPrimary?: boolean;
}

function cleanExternalId(value: string): string {
  return value.trim().replace(/^act_/i, '');
}

async function accountFor(actor: AdActor, id: string) {
  const row = await prisma.adAccount.findUnique({ where: { id } });
  if (!row || row.accountId !== actor.accountId || row.removedAt) throw new AdAccessError();
  if (row.brandId) await brandFor(actor, row.brandId);
  else if (!seesAllBrands(actor)) throw new AdAccessError();
  return row;
}

export async function listAdAccounts(actor: AdActor, brandId?: string) {
  if (brandId) await brandFor(actor, brandId);
  const brands = await visibleBrands(actor);
  const ids = brands.map((b) => b.id);
  return prisma.adAccount.findMany({
    where: {
      accountId: actor.accountId,
      removedAt: null,
      ...(brandId
        ? { brandId }
        : { OR: [{ brandId: { in: ids } }, ...(seesAllBrands(actor) ? [{ brandId: null }] : [])] }),
    },
    orderBy: [{ platform: 'asc' }, { createdAt: 'asc' }],
  });
}

export async function getAdAccount(actor: AdActor, id: string) {
  return accountFor(actor, id);
}

function validate(input: AdAccountInput): void {
  if (!isAdPlatform(input.platform)) throw new AdRuleError('Pick a platform from the list.');
  if (!/^[\w-]{3,40}$/.test(cleanExternalId(input.externalAccountId))) throw new AdRuleError('The account id looks wrong.');
  if (!input.name.trim()) throw new AdRuleError('Give the account a name.');
  if (!isCurrency(input.currency)) throw new AdRuleError('Currency is a three-letter code such as USD or LKR.');
  if (input.pageId && !/^\d{5,25}$/.test(input.pageId.trim())) throw new AdRuleError('A Facebook Page id is digits only.');
}

export async function addAdAccount(actor: AdActor, input: AdAccountInput) {
  assertCan(actor, 'accounts.manage');
  validate(input);
  if (input.brandId) await brandFor(actor, input.brandId, 'accounts.manage');
  else if (!seesAllBrands(actor)) throw new AdAccessError();
  const externalAccountId = cleanExternalId(input.externalAccountId);
  const existing = await prisma.adAccount.findUnique({
    where: { accountId_platform_externalAccountId: { accountId: actor.accountId, platform: input.platform, externalAccountId } },
  });
  if (existing && !existing.removedAt) throw new AdRuleError('That account is already set up.');
  const data = {
    brandId: input.brandId || null,
    name: input.name.trim(),
    currency: input.currency,
    pageId: input.pageId?.trim() || null,
    isPrimary: !!input.isPrimary,
    status: 'CONFIGURED',
    statusNote: 'Not checked yet.',
    removedAt: null,
  };
  const row = existing
    ? await prisma.adAccount.update({ where: { id: existing.id }, data })
    : await prisma.adAccount.create({
        data: { ...data, accountId: actor.accountId, platform: input.platform, externalAccountId, createdBy: actor.id },
      });
  await audit(actor, 'ad_account.added', { type: 'AdAccount', id: row.id, brandId: row.brandId }, { platform: row.platform, externalAccountId });
  return row;
}

export async function updateAdAccount(actor: AdActor, id: string, input: Partial<Omit<AdAccountInput, 'platform' | 'externalAccountId'>>) {
  assertCan(actor, 'accounts.manage');
  const row = await accountFor(actor, id);
  if (input.brandId) await brandFor(actor, input.brandId, 'accounts.manage');
  if (input.brandId === null && !seesAllBrands(actor)) throw new AdAccessError();
  const next = {
    platform: row.platform,
    externalAccountId: row.externalAccountId,
    name: input.name ?? row.name,
    currency: input.currency ?? row.currency,
    pageId: input.pageId === undefined ? row.pageId : input.pageId,
  };
  validate(next);
  const updated = await prisma.adAccount.update({
    where: { id },
    data: {
      name: next.name.trim(),
      currency: next.currency,
      pageId: next.pageId?.trim() || null,
      ...(input.brandId !== undefined ? { brandId: input.brandId || null } : {}),
      ...(input.isPrimary !== undefined ? { isPrimary: input.isPrimary } : {}),
    },
  });
  await audit(actor, 'ad_account.updated', { type: 'AdAccount', id, brandId: updated.brandId }, { before: { brandId: row.brandId, name: row.name, currency: row.currency, pageId: row.pageId }, after: input });
  return updated;
}

export async function setAdAccountDisabled(actor: AdActor, id: string, disabled: boolean) {
  assertCan(actor, 'accounts.manage');
  const row = await accountFor(actor, id);
  const updated = await prisma.adAccount.update({
    where: { id },
    data: { status: disabled ? 'DISABLED' : 'CONFIGURED', statusNote: disabled ? 'Turned off here. Nothing runs from it.' : 'Turned back on. Not checked yet.' },
  });
  await audit(actor, disabled ? 'ad_account.disabled' : 'ad_account.enabled', { type: 'AdAccount', id, brandId: row.brandId });
  return updated;
}

/** Removes the account from this module only. Nothing is changed on the platform. */
export async function removeAdAccount(actor: AdActor, id: string) {
  assertCan(actor, 'accounts.manage');
  const row = await accountFor(actor, id);
  const live = await prisma.adCampaign.count({ where: { adAccountId: id, status: { in: ['APPROVED', 'SCHEDULED', 'ACTIVE', 'PAUSED'] } } });
  if (live > 0) throw new AdRuleError('This account has approved or running campaigns. Archive them first.');
  await prisma.adAccount.update({ where: { id }, data: { removedAt: new Date(), isPrimary: false } });
  await audit(actor, 'ad_account.removed', { type: 'AdAccount', id, brandId: row.brandId });
}

/** Asks the platform itself whether the account can be reached. Read-only. */
export async function verifyAdAccount(actor: AdActor, id: string) {
  assertCan(actor, 'accounts.manage');
  const row = await accountFor(actor, id);
  // A brand with its own Facebook login for ads is checked through that
  // login; otherwise through the server-wide token, if there is one.
  const brand = row.platform === 'META' && row.brandId ? await prisma.brand.findUnique({ where: { id: row.brandId }, select: { id: true, slug: true } }) : null;
  const viaLogin = brand ? await checkThroughBrandLogin(brand, row.externalAccountId) : null;
  const adapter = adapterFor(row.platform);
  const check = viaLogin
    ? viaLogin
    : adapter
      ? await adapter.verifyAccount(row.externalAccountId)
      : { ok: false, status: 'AWAITING_CREDENTIALS' as const, note: 'No code for this platform yet (a later phase).' };
  const currencyMismatch = check.currency && check.currency !== row.currency ? ` The platform says the currency is ${check.currency}, not ${row.currency}.` : '';
  const updated = await prisma.adAccount.update({
    where: { id },
    data: {
      status: row.status === 'DISABLED' ? 'DISABLED' : check.status,
      statusNote: check.note + currencyMismatch,
      lastVerifiedAt: new Date(),
    },
  });
  await audit(actor, 'ad_account.verified', { type: 'AdAccount', id, brandId: row.brandId }, { result: check.status, note: check.note });
  return updated;
}

/**
 * The three Meta accounts the business supplied. Each is linked to a brand
 * only when exactly one brand's name clearly matches; otherwise it is left
 * unassigned for a person to pick. Running it again changes nothing.
 */
export const INITIAL_META_MAPPINGS = [
  { business: 'Baza Boutique', match: 'bazaboutique', externalAccountId: '634596352612085', pageId: '119251994606361', currency: 'USD', isPrimary: true },
  { business: 'Ceylon Gem Boutique', match: 'ceylongemboutique', externalAccountId: '1159333219066886', pageId: '253273208016510', currency: 'USD', isPrimary: false },
  { business: "Maison D'or", match: 'maisondor', externalAccountId: '681976447720149', pageId: '108193617800267', currency: 'USD', isPrimary: false },
] as const;

const squash = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '');

export async function seedInitialMetaMappings(actor: AdActor) {
  assertCan(actor, 'accounts.manage');
  if (!seesAllBrands(actor)) throw new AdAccessError();
  const brands = await visibleBrands(actor);
  const results: { business: string; brand: string | null; created: boolean }[] = [];
  for (const mapping of INITIAL_META_MAPPINGS) {
    const matches = brands.filter((b) => squash(b.name).includes(mapping.match));
    const brand = matches.length === 1 ? matches[0]! : null;
    const existing = await prisma.adAccount.findUnique({
      where: { accountId_platform_externalAccountId: { accountId: actor.accountId, platform: 'META', externalAccountId: mapping.externalAccountId } },
    });
    if (existing) {
      results.push({ business: mapping.business, brand: existing.brandId, created: false });
      continue;
    }
    const row = await prisma.adAccount.create({
      data: {
        accountId: actor.accountId,
        brandId: brand?.id ?? null,
        platform: 'META',
        externalAccountId: mapping.externalAccountId,
        name: mapping.business,
        currency: mapping.currency,
        pageId: mapping.pageId,
        isPrimary: mapping.isPrimary,
        status: 'CONFIGURED',
        statusNote: brand
          ? 'Supplied mapping. Not checked from the app yet.'
          : `Supplied mapping for "${mapping.business}". No brand here has that name, so pick the brand it belongs to.`,
        createdBy: actor.id,
      },
    });
    await audit(actor, 'ad_account.seeded', { type: 'AdAccount', id: row.id, brandId: row.brandId }, { business: mapping.business });
    results.push({ business: mapping.business, brand: brand?.id ?? null, created: true });
  }
  return results;
}
