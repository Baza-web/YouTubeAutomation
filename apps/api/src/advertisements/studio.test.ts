/**
 * Tests for the Ad Studio (brand-first Advertisements). LOCAL test database
 * only; the AI words brain is a fake, and nothing is sent to Meta.
 *
 *   DATABASE_URL=postgresql://postgres@localhost:5433/baza_ads_test \
 *   DIRECT_URL=$DATABASE_URL npm run test:ad-studio -w @baza/api
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { prisma } from '../prisma/client.js';
import { AdAccessError, AdRuleError, type AdActor } from './access.js';
import { decideApproval } from './approvals.service.js';
import { createCreative } from './creatives.service.js';
import { adStudioBrand, adStudioDirectory, setAdWordsBrain, startAdFromStudio, suggestAdWords } from './studio.service.js';

const url = process.env.DATABASE_URL ?? '';
if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) {
  throw new Error('These tests write ad tables: DATABASE_URL must point at a local test database.');
}
delete process.env.META_ADS_ACCESS_TOKEN;
delete process.env.ANTHROPIC_API_KEY; // the real AI must never be called from here

const ids = { acctA: '', acctB: '', gems: '', kids: '', silver: '', other: '', gemsAccount: '', asset: '', creative: '', otherAsset: '' };
let owner: AdActor;
let ownerB: AdActor;
let finance: AdActor;
let approver: AdActor;
let analyst: AdActor;
let gemsOnly: AdActor;

async function wipe() {
  const accts = await prisma.account.findMany({ where: { email: { endsWith: '@studio-test.local' } }, select: { id: true } });
  const acctIds = accts.map((a) => a.id);
  const brandIds = (await prisma.brand.findMany({ where: { accountId: { in: acctIds } }, select: { id: true } })).map((b) => b.id);
  await prisma.adApprovalRequest.deleteMany({ where: { accountId: { in: acctIds } } });
  await prisma.adBudget.deleteMany({ where: { accountId: { in: acctIds } } });
  await prisma.adCampaign.deleteMany({ where: { brandId: { in: brandIds } } });
  await prisma.adCreative.deleteMany({ where: { brandId: { in: brandIds } } });
  await prisma.adAssetRef.deleteMany({ where: { brandId: { in: brandIds } } });
  await prisma.adAccount.deleteMany({ where: { accountId: { in: acctIds } } });
  await prisma.adAuditLog.deleteMany({ where: { brandId: { in: brandIds } } });
  await prisma.socialConnection.deleteMany({ where: { brandId: { in: brandIds } } });
  await prisma.brand.deleteMany({ where: { id: { in: brandIds } } });
  await prisma.account.deleteMany({ where: { id: { in: acctIds } } });
}

const rejects = async (fn: () => Promise<unknown>, kind: typeof AdAccessError | typeof AdRuleError, match?: RegExp) => {
  await assert.rejects(fn, (err: Error) => {
    assert.ok(err instanceof kind, `expected ${kind.name}, got ${err.name}: ${err.message}`);
    if (match) assert.match(err.message, match);
    return true;
  });
};

const levelOf = (b: { scopeKey: string }) => b.scopeKey.split('|')[0];
const input = (over: Partial<Parameters<typeof startAdFromStudio>[2]> = {}) => ({
  creativeId: ids.creative,
  adAccountId: ids.gemsAccount,
  objective: 'AWARENESS',
  dailyCents: 500,
  days: 2,
  countries: ['lk', 'GB'],
  ...over,
});

before(async () => {
  await wipe();
  const a = await prisma.account.create({ data: { name: 'Studio House', email: 'house@studio-test.local', passwordHash: 'not-a-real-hash' } });
  const b = await prisma.account.create({ data: { name: 'Studio Other', email: 'other@studio-test.local', passwordHash: 'not-a-real-hash' } });
  ids.acctA = a.id;
  ids.acctB = b.id;
  const brand = async (accountId: string, slug: string, name: string, niche: string) =>
    (await prisma.brand.create({ data: { accountId, slug, name, niche, enabledPlatforms: '[]' } })).id;
  ids.gems = await brand(a.id, 'studio-gems', 'Studio Gems', 'sapphire jewellery');
  ids.kids = await brand(a.id, 'studio-kids', 'Studio Kids', 'kids stories');
  ids.silver = await brand(a.id, 'studio-silver', 'Studio Silver', 'silver rings');
  ids.other = await brand(b.id, 'studio-other', 'Other Shoes', 'shoes');

  // Gems: Facebook signed in, an ad account, a picked photo and a saved ad.
  await prisma.socialConnection.create({ data: { brandId: ids.gems, platform: 'META_ADS', status: 'CONNECTED', externalLabel: 'Gem Owner', connectedAt: new Date() } });
  ids.gemsAccount = (
    await prisma.adAccount.create({
      data: { accountId: a.id, brandId: ids.gems, platform: 'META', externalAccountId: '7770001', name: 'Gems Ads', currency: 'USD', status: 'VERIFIED', isPrimary: true, pageId: '1', createdBy: 'owner' },
    })
  ).id;
  ids.asset = (
    await prisma.adAssetRef.create({ data: { brandId: ids.gems, sourceType: 'DRIVE', sourceRef: 'file-1', mediaType: 'IMAGE', name: 'Blue sapphire ring', metadata: { caption: 'Our new ring' }, createdBy: 'owner' } })
  ).id;
  ids.otherAsset = (
    await prisma.adAssetRef.create({ data: { brandId: ids.other, sourceType: 'DRIVE', sourceRef: 'file-9', mediaType: 'IMAGE', name: 'Shoe', createdBy: 'owner-b' } })
  ).id;
  // Kids: signed in, but no ad account chosen yet. Silver: nothing at all.
  await prisma.socialConnection.create({ data: { brandId: ids.kids, platform: 'META_ADS', status: 'CONNECTED', externalLabel: 'Kids Owner', connectedAt: new Date() } });

  owner = { accountId: a.id, id: 'owner', kind: 'USER', role: 'SUPER_ADMIN', brandIds: 'ALL' };
  ownerB = { accountId: b.id, id: 'owner-b', kind: 'USER', role: 'SUPER_ADMIN', brandIds: 'ALL' };
  finance = { accountId: a.id, id: 'finance', kind: 'USER', role: 'FINANCIAL_CONTROLLER', brandIds: 'ALL' };
  approver = { accountId: a.id, id: 'approver', kind: 'USER', role: 'CAMPAIGN_APPROVER', brandIds: 'ALL' };
  analyst = { accountId: a.id, id: 'analyst', kind: 'USER', role: 'ADVERTISING_ANALYST', brandIds: 'ALL' };
  gemsOnly = { accountId: a.id, id: 'manager-gems', kind: 'USER', role: 'BRAND_ADVERTISING_MANAGER', brandIds: [ids.gems] };

  ids.creative = (
    await createCreative(owner, ids.gems, { platform: 'META', name: 'Sapphire ring ad', assetRefId: ids.asset, primaryText: 'Hand-set blue sapphires.', headline: 'Blue sapphire ring', callToAction: 'SHOP_NOW' })
  ).id;
});

after(async () => {
  setAdWordsBrain(null);
  await wipe();
  await prisma.$disconnect();
});

describe('Ad Studio home', () => {
  test("shows only the business's own brands, each with its next step", async () => {
    const { cards, totals } = await adStudioDirectory(owner);
    assert.deepEqual(cards.map((c) => c.name).sort(), ['Studio Gems', 'Studio Kids', 'Studio Silver']);
    assert.equal(totals.brands, 3);
    const by = Object.fromEntries(cards.map((c) => [c.name, c]));
    assert.equal(by['Studio Silver'].nextStep, 'FACEBOOK');
    assert.equal(by['Studio Silver'].facebook, 'NOT_CONNECTED');
    assert.equal(by['Studio Kids'].nextStep, 'ACCOUNT');
    assert.equal(by['Studio Gems'].nextStep, 'CAMPAIGN', 'Gems has a saved ad, so budget and dates come next');
    assert.equal(by['Studio Gems'].done.WORDS, true);
    // The other business sees only its own brand.
    const other = await adStudioDirectory(ownerB);
    assert.deepEqual(other.cards.map((c) => c.name), ['Other Shoes']);
  });

  test('finds brands by name or niche, and a brand-limited person sees only that brand', async () => {
    assert.deepEqual((await adStudioDirectory(owner, { q: 'SAPPHIRE' })).cards.map((c) => c.name), ['Studio Gems']);
    assert.deepEqual((await adStudioDirectory(owner, { q: 'silver' })).cards.map((c) => c.name), ['Studio Silver']);
    assert.equal((await adStudioDirectory(owner, { q: 'shoes' })).cards.length, 0, "another business's brand is never found");
    assert.deepEqual((await adStudioDirectory(owner, { show: 'setup' })).cards.map((c) => c.name).sort(), ['Studio Kids', 'Studio Silver']);
    assert.deepEqual((await adStudioDirectory(gemsOnly)).cards.map((c) => c.name), ['Studio Gems']);
  });

  test("a brand page refuses another business's brand", async () => {
    const page = await adStudioBrand(owner, ids.gems);
    assert.equal(page.brand.name, 'Studio Gems');
    assert.equal(page.accounts.length, 1);
    await rejects(() => adStudioBrand(owner, ids.other), AdAccessError);
    await rejects(() => adStudioBrand(gemsOnly, ids.kids), AdAccessError);
  });
});

describe('Start the ad', () => {
  test('checks the plain settings before saving anything', async () => {
    await rejects(() => startAdFromStudio(owner, ids.gems, input({ days: 0 })), AdRuleError, /1 to 90 days/);
    await rejects(() => startAdFromStudio(owner, ids.gems, input({ days: 91 })), AdRuleError, /1 to 90 days/);
    await rejects(() => startAdFromStudio(owner, ids.gems, input({ dailyCents: 50 })), AdRuleError, /at least/);
    await rejects(() => startAdFromStudio(owner, ids.gems, input({ countries: ['', 'Sri Lanka'] })), AdRuleError, /country/);
    await rejects(() => startAdFromStudio(owner, ids.gems, input({ startDay: '2020-01-01' })), AdRuleError, /past/);
    await rejects(() => startAdFromStudio(owner, ids.gems, input({ objective: 'MONEY' })), AdRuleError, /what the ad is for/);
    await rejects(() => startAdFromStudio(analyst, ids.gems, input()), AdAccessError);
    await rejects(() => startAdFromStudio(ownerB, ids.gems, input()), AdAccessError);
    // A saved ad of another brand cannot be used, even by the same business.
    await rejects(() => startAdFromStudio(owner, ids.kids, input()), AdAccessError);
    assert.equal(await prisma.adCampaign.count({ where: { brandId: ids.gems } }), 0, 'nothing was saved by a refused start');
  });

  test('saves a draft and asks for the budget, but approves no money itself', async () => {
    const result = await startAdFromStudio(owner, ids.gems, input());
    assert.equal(result.sent, false);
    assert.equal(result.budgetAsked, true);
    assert.deepEqual(result.problems, []);
    const c = await prisma.adCampaign.findUniqueOrThrow({ where: { id: result.campaignId } });
    assert.equal(c.status, 'DRAFT');
    assert.equal(c.totalBudgetCents, 1000, 'total is the daily amount times the days');
    assert.deepEqual((c.audience as { countries: string[] }).countries, ['LK', 'GB']);
    assert.equal(c.remoteCampaignId, null, 'nothing is created on Meta');
    const budgets = await prisma.adBudget.findMany({ where: { accountId: ids.acctA } });
    assert.deepEqual(budgets.map(levelOf).sort(), ['BRAND', 'ORG', 'PLATFORM']);
    assert.ok(budgets.every((b) => b.approvedCents === 0 && b.requestedCents === 1000));
    const pending = await prisma.adApprovalRequest.findMany({ where: { accountId: ids.acctA, status: 'PENDING', kind: 'BUDGET' } });
    assert.equal(pending.length, 3);
    // The person who asked cannot approve their own budget.
    await rejects(() => decideApproval(owner, pending[0].id, 'APPROVED'), AdRuleError, /someone else/);
  });

  test('once someone else approves the budget, the next ad goes straight to approval; the creator cannot approve it', async () => {
    const budgets = await prisma.adBudget.findMany({ where: { accountId: ids.acctA } });
    for (const level of ['ORG', 'BRAND', 'PLATFORM']) {
      const row = budgets.find((b) => levelOf(b) === level)!;
      const req = await prisma.adApprovalRequest.findFirstOrThrow({ where: { subjectId: row.id, status: 'PENDING' } });
      await decideApproval(finance, req.id, 'APPROVED');
    }
    const result = await startAdFromStudio(owner, ids.gems, input({ days: 1, dailyCents: 400 }));
    assert.equal(result.sent, true, result.problems.join(' '));
    const c = await prisma.adCampaign.findUniqueOrThrow({ where: { id: result.campaignId } });
    assert.equal(c.status, 'PENDING_APPROVAL');
    const req = await prisma.adApprovalRequest.findFirstOrThrow({ where: { subjectId: c.id, status: 'PENDING' } });
    await rejects(() => decideApproval(owner, req.id, 'APPROVED'), AdRuleError, /someone else/);
    await decideApproval(approver, req.id, 'APPROVED');
    const approved = await prisma.adCampaign.findUniqueOrThrow({ where: { id: c.id } });
    assert.equal(approved.status, 'APPROVED');
    assert.equal(approved.remoteCampaignId, null, 'approval alone sends nothing to Meta');
    const card = (await adStudioDirectory(owner, { q: 'gems' })).cards[0];
    assert.equal(card.done.APPROVAL, true);
    assert.equal(card.done.LIVE, false);
  });
});

describe('AI words', () => {
  test('returns up to three cleaned options and never saves anything', async () => {
    let seen = { system: '', user: '' };
    setAdWordsBrain(async (req) => {
      seen = req;
      return {
        model: 'fake-model',
        text: `Here you go: {"options":[{"primaryText":"  Blue sapphires, hand-set.  ","headline":"Blue sapphire ring","description":"Ask us"},{"primaryText":"x","headline":""},{"primaryText":"Second","headline":"Two"},{"primaryText":"Third","headline":"Three"},{"primaryText":"Fourth","headline":"Four"}]}`,
      };
    });
    const before = await prisma.adCreative.count({ where: { brandId: ids.gems } });
    const result = await suggestAdWords(owner, ids.gems, { assetId: ids.asset, note: 'new rings' });
    assert.ok(result);
    assert.equal(result.options.length, 3);
    assert.equal(result.options[0].primaryText, 'Blue sapphires, hand-set.');
    assert.deepEqual(result.options.map((o) => o.headline), ['Blue sapphire ring', 'Two', 'Three']);
    assert.match(seen.user, /Studio Gems/);
    assert.match(seen.user, /Blue sapphire ring/);
    assert.match(seen.user, /new rings/);
    assert.match(seen.system, /Never invent facts: no prices/);
    assert.equal(await prisma.adCreative.count({ where: { brandId: ids.gems } }), before);
  });

  test("says nothing when the AI has no answer, and refuses other brands' pictures", async () => {
    setAdWordsBrain(async () => null);
    assert.equal(await suggestAdWords(owner, ids.gems, { assetId: ids.asset }), null);
    setAdWordsBrain(async () => ({ model: 'fake', text: 'not json' }));
    assert.equal(await suggestAdWords(owner, ids.gems, {}), null);
    await rejects(() => suggestAdWords(owner, ids.gems, { assetId: ids.otherAsset }), AdAccessError);
    await rejects(() => suggestAdWords(ownerB, ids.gems, {}), AdAccessError);
    await rejects(() => suggestAdWords(analyst, ids.gems, {}), AdAccessError);
  });
});
