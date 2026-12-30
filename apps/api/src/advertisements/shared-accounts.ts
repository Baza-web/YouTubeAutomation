import { Prisma } from '@prisma/client';
import { prisma } from '../prisma/client.js';
import { AdAccessError, AdRuleError, assertCan, brandFor, type AdActor } from './access.js';
import { audit } from './audit.js';

/**
 * One ad account used by several brands. Each campaign goes to the brand
 * whose code its name starts with ("SB Sales campaign 20/12" → SB). The
 * account keeps one home brand, whose Facebook login reads it. A name with
 * no known code, or with two ("SB/BB …"), is not guessed: it stays with the
 * home brand, marked as not sorted.
 */

/** Code (upper case) → brand id. */
export type CampaignCodes = Record<string, string>;

export const CODE_PATTERN = /^[A-Z0-9]{2,8}$/;
const MAX_CODES = 20;

export function parseCodes(raw: unknown): CampaignCodes {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw).filter((entry): entry is [string, string] => CODE_PATTERN.test(entry[0]) && typeof entry[1] === 'string'));
}

/** The brand a campaign name points to, or null when it does not say. */
export function brandOfName(name: string, codes: CampaignCodes): string | null {
  const first = name.trim().split(/[\s\-–—_:|[\]()]+/).find(Boolean)?.toUpperCase() ?? '';
  return Object.hasOwn(codes, first) ? codes[first]! : null;
}

type Shareable = { brandId: string | null; campaignCodes: unknown };

/** Whether any of these brands uses the ad account: as its home, or through a code. */
export function usedBy(account: Shareable, brandIds: string[]): boolean {
  return (account.brandId !== null && brandIds.includes(account.brandId)) || (account.brandId !== null && Object.values(parseCodes(account.campaignCodes)).some((id) => brandIds.includes(id)));
}

/** Database filter for accounts that may be used by these brands. Pass the rows through `usedBy` afterwards. */
export const mayBeUsedBy = (brandIds: string[]): Prisma.AdAccountWhereInput => ({
  OR: [{ brandId: { in: brandIds } }, { brandId: { not: null }, campaignCodes: { not: Prisma.DbNull } }],
});

/** Puts every campaign, ad and day the mirror holds for this ad account with the right brand. */
export async function sortCampaigns(tx: Prisma.TransactionClient, adAccountId: string): Promise<void> {
  const account = await tx.adAccount.findUniqueOrThrow({ where: { id: adAccountId } });
  if (!account.brandId) return;
  const saved = parseCodes(account.campaignCodes);
  // A code whose brand was deleted, or is not this business's, counts as unknown.
  const own = new Set((await tx.brand.findMany({ where: { accountId: account.accountId }, select: { id: true } })).map((b) => b.id));
  const codes = Object.fromEntries(Object.entries(saved).filter(([, brandId]) => own.has(brandId)));
  const shared = Object.keys(saved).length > 0;

  const campaigns = await tx.adRemoteCampaign.findMany({ where: { adAccountId }, select: { remoteId: true, name: true, localCampaignId: true } });
  const localIds = campaigns.flatMap((c) => (c.localCampaignId ? [c.localCampaignId] : []));
  const locals = new Map((localIds.length ? await tx.adCampaign.findMany({ where: { id: { in: localIds } }, select: { id: true, brandId: true } }) : []).map((c) => [c.id, c.brandId]));

  const groups = new Map<string, { brandId: string; unsorted: boolean; ids: string[] }>();
  for (const c of campaigns) {
    // One made in this app already has its brand, whatever it is called.
    const brandId = (c.localCampaignId && locals.get(c.localCampaignId)) || brandOfName(c.name, codes);
    const unsorted = shared && !brandId;
    const target = brandId ?? account.brandId;
    const key = `${target}:${unsorted}`;
    const group = groups.get(key) ?? { brandId: target, unsorted, ids: [] };
    group.ids.push(c.remoteId);
    groups.set(key, group);
  }
  for (const { brandId, unsorted, ids } of groups.values()) {
    await tx.adRemoteCampaign.updateMany({ where: { adAccountId, remoteId: { in: ids } }, data: { brandId, unsorted } });
    await tx.adRemoteAd.updateMany({ where: { adAccountId, remoteCampaignId: { in: ids } }, data: { brandId } });
    await tx.adRemoteDaily.updateMany({ where: { adAccountId, remoteCampaignId: { in: ids } }, data: { brandId } });
  }
}

/** Saves which code belongs to which brand and sorts what is already here. Nothing changes on the ad platform. */
export async function saveCampaignCodes(actor: AdActor, adAccountId: string, entries: Array<{ code: string; brandId: string }>): Promise<number> {
  assertCan(actor, 'accounts.manage');
  if (actor.kind !== 'USER') throw new AdAccessError();
  const account = await prisma.adAccount.findUnique({ where: { id: adAccountId } });
  if (!account || account.accountId !== actor.accountId || account.removedAt) throw new AdAccessError();
  if (!account.brandId) throw new AdRuleError('Give this ad account a brand first. That brand’s Facebook login is the one that reads it.');
  await brandFor(actor, account.brandId, 'accounts.manage');

  const before = parseCodes(account.campaignCodes);
  const codes: CampaignCodes = {};
  for (const entry of entries) {
    const code = entry.code.trim().toUpperCase();
    if (!code && !entry.brandId) continue;
    if (!code || !entry.brandId) throw new AdRuleError('Each line needs both a code and a brand. Clear both to remove a line.');
    if (!CODE_PATTERN.test(code)) throw new AdRuleError(`"${code.slice(0, 20)}" cannot be used as a code. Use 2 to 8 letters or numbers, such as BB.`);
    if (codes[code]) throw new AdRuleError(`The code ${code} is there twice.`);
    codes[code] = entry.brandId;
  }
  if (Object.keys(codes).length > MAX_CODES) throw new AdRuleError(`At most ${MAX_CODES} codes.`);
  // Both the brands that gain campaigns and those that lose them.
  for (const brandId of new Set([...Object.values(codes), ...Object.values(before)])) {
    const exists = await prisma.brand.count({ where: { id: brandId, accountId: actor.accountId } });
    if (exists || Object.values(codes).includes(brandId)) await brandFor(actor, brandId, 'accounts.manage');
  }

  await prisma.$transaction(async (tx) => {
    await tx.adAccount.update({ where: { id: adAccountId }, data: { campaignCodes: Object.keys(codes).length ? codes : Prisma.DbNull } });
    await sortCampaigns(tx, adAccountId);
  }, { timeout: 60_000 });
  await audit(actor, 'ad_account.codes_saved', { type: 'AdAccount', id: adAccountId, brandId: account.brandId }, { before, after: codes });
  return Object.keys(codes).length;
}
