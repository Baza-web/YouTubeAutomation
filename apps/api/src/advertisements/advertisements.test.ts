/**
 * Acceptance tests for the Advertisements module (Phase 0).
 *
 * Runs against a LOCAL test database only. It refuses to start unless
 * DATABASE_URL points at localhost, because it wipes the advertising
 * tables and creates its own test businesses. Drive and the social
 * platforms are replaced by in-memory fakes that record every call, so
 * no real account is touched and nothing is posted, promoted or paid for.
 *
 *   DATABASE_URL=postgresql://postgres@localhost:5433/baza_ads_test \
 *   DIRECT_URL=$DATABASE_URL npm run test:ads -w @baza/api
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { prisma } from '../prisma/client.js';
import {
  AdAccessError,
  AdRuleError,
  type AdActor,
  type DriveEntry,
  type DriveGateway,
  type SocialGateway,
  type SocialPost,
  addDriveFolder,
  adOverview,
  archiveCampaign,
  browseDriveFolder,
  brandFor,
  captureLead,
  createCampaign,
  createCreative,
  createRecommendation,
  decideApproval,
  getAdAccount,
  launchCampaign,
  listAdAccounts,
  listApprovals,
  listCampaigns,
  listLeads,
  listSocialPosts,
  pickAsset,
  reconciliation,
  recordInvoice,
  recordSpend,
  removeContentSource,
  resolvePostUrl,
  seedInitialMetaMappings,
  setAdGateways,
  setBudget,
  submitCampaign,
  updateAdSettings,
  updateCampaign,
  updateCreative,
  verifyAdAccount,
  budgetSummary,
} from './index.js';

const url = process.env.DATABASE_URL ?? '';
if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) {
  throw new Error('These tests wipe advertising tables: DATABASE_URL must point at a local test database.');
}
delete process.env.META_ADS_ACCESS_TOKEN; // never reach Meta from a test

// ── Fakes ──────────────────────────────────────────────────────────────
const calls: string[] = [];

const FOLDER = 'application/vnd.google-apps.folder';
const driveFiles: Record<string, DriveEntry> = {
  folderA1root: { id: 'folderA1root', name: 'Approved Advertising Content', mimeType: FOLDER, isFolder: true, parents: ['myDrive'] },
  folderA1sub: { id: 'folderA1sub', name: 'Rings', mimeType: FOLDER, isFolder: true, parents: ['folderA1root'] },
  ringPhoto: { id: 'ringPhoto', name: 'ring.jpg', mimeType: 'image/jpeg', isFolder: false, parents: ['folderA1sub'] },
  privateFolder: { id: 'privateFolder', name: 'Accounts 2026', mimeType: FOLDER, isFolder: true, parents: ['myDrive'] },
  privateFile: { id: 'privateFile', name: 'salaries.jpg', mimeType: 'image/jpeg', isFolder: false, parents: ['privateFolder'] },
};

const fakeDrive: DriveGateway = {
  async connectionFor(brandId) {
    calls.push(`drive.connectionFor:${brandId}`);
    return brandId === ids.brandA1 ? { connectedAccountId: 'ca_drive_a1' } : null;
  },
  async list(_slug, _ca, folderId) {
    calls.push(`drive.list:${folderId}`);
    return Object.values(driveFiles).filter((f) => f.parents?.includes(folderId));
  },
  async get(_slug, _ca, fileId) {
    calls.push(`drive.get:${fileId}`);
    return driveFiles[fileId] ?? null;
  },
};

const post = (p: Partial<SocialPost> & Pick<SocialPost, 'id' | 'platform'>): SocialPost => ({
  permalink: null,
  caption: 'A post',
  mediaType: 'IMAGE',
  productType: 'FEED',
  mediaUrl: null,
  thumbnailUrl: null,
  publishedAt: '2026-12-01T10:00:00Z',
  likes: 10,
  comments: 2,
  ...p,
});

const socialPosts: Record<string, SocialPost[]> = {};
const fakeSocial: SocialGateway = {
  async connection(brandId, platform) {
    calls.push(`social.connection:${brandId}:${platform}`);
    const connected = (socialPosts[`${brandId}:${platform}`] ?? null) !== null;
    return { connected, note: connected ? 'ok' : `${platform} is not connected for this brand.` };
  },
  async listPosts(brand, platform) {
    calls.push(`social.listPosts:${brand.id}:${platform}`);
    return socialPosts[`${brand.id}:${platform}`] ?? [];
  },
};

// ── Fixtures ───────────────────────────────────────────────────────────
const ids = { acctA: '', acctB: '', brandA1: '', brandA2: '', brandB1: '' };
let owner: AdActor, approver: AdActor, finance: AdActor, manager: AdActor, ai: AdActor, ownerB: AdActor, viewer: AdActor, leadMgr: AdActor;

async function wipe() {
  await prisma.adLeadActivity.deleteMany();
  await prisma.adLead.deleteMany();
  await prisma.adRecommendation.deleteMany();
  await prisma.adApprovalRequest.deleteMany();
  await prisma.adSpendRecord.deleteMany();
  await prisma.adBillingRecord.deleteMany();
  await prisma.adBudget.deleteMany();
  await prisma.adCampaign.deleteMany();
  await prisma.adCreative.deleteMany();
  await prisma.adPostResolution.deleteMany();
  await prisma.adAssetRef.deleteMany();
  await prisma.adContentSource.deleteMany();
  await prisma.adAccount.deleteMany();
  await prisma.adSettings.deleteMany();
  await prisma.adAuditLog.deleteMany();
  const testAccounts = await prisma.account.findMany({ where: { email: { endsWith: '@ads-test.local' } }, select: { id: true } });
  const acctIds = testAccounts.map((a) => a.id);
  await prisma.contentItem.deleteMany({ where: { brand: { accountId: { in: acctIds } } } });
  await prisma.brand.deleteMany({ where: { accountId: { in: acctIds } } });
  await prisma.account.deleteMany({ where: { id: { in: acctIds } } });
}

const rejects = async (fn: () => Promise<unknown>, kind: typeof AdAccessError | typeof AdRuleError, match?: RegExp) => {
  await assert.rejects(fn, (err: Error) => {
    assert.ok(err instanceof kind, `expected ${kind.name}, got ${err.name}: ${err.message}`);
    if (match) assert.match(err.message, match);
    return true;
  });
};

before(async () => {
  await wipe();
  const a = await prisma.account.create({ data: { name: 'Test House', email: 'house@ads-test.local', passwordHash: 'not-a-real-hash' } });
  const b = await prisma.account.create({ data: { name: 'Other Business', email: 'other@ads-test.local', passwordHash: 'not-a-real-hash' } });
  ids.acctA = a.id;
  ids.acctB = b.id;
  ids.brandA1 = (await prisma.brand.create({ data: { accountId: a.id, slug: 'ads-test-baza', name: 'Baza Boutique Test', niche: 'jewellery', enabledPlatforms: 'INSTAGRAM,FACEBOOK' } })).id;
  ids.brandA2 = (await prisma.brand.create({ data: { accountId: a.id, slug: 'ads-test-maison', name: 'Maison Dor Jewelry', niche: 'jewellery', enabledPlatforms: 'INSTAGRAM,FACEBOOK' } })).id;
  ids.brandB1 = (await prisma.brand.create({ data: { accountId: b.id, slug: 'ads-test-other', name: 'Other Shop', niche: 'shoes', enabledPlatforms: 'INSTAGRAM' } })).id;

  owner = { accountId: a.id, id: 'owner', kind: 'USER', role: 'SUPER_ADMIN', brandIds: 'ALL' };
  approver = { accountId: a.id, id: 'approver', kind: 'USER', role: 'CAMPAIGN_APPROVER', brandIds: 'ALL' };
  finance = { accountId: a.id, id: 'finance', kind: 'USER', role: 'FINANCIAL_CONTROLLER', brandIds: 'ALL' };
  manager = { accountId: a.id, id: 'manager-a1', kind: 'USER', role: 'BRAND_ADVERTISING_MANAGER', brandIds: [ids.brandA1] };
  ai = { accountId: a.id, id: 'ai-agent', kind: 'AI', role: 'SUPER_ADMIN', brandIds: 'ALL' };
  ownerB = { accountId: b.id, id: 'owner-b', kind: 'USER', role: 'SUPER_ADMIN', brandIds: 'ALL' };
  viewer = { accountId: a.id, id: 'viewer', kind: 'USER', role: 'ADVERTISING_ANALYST', brandIds: 'ALL' };
  leadMgr = { accountId: a.id, id: 'lead-manager', kind: 'USER', role: 'LEAD_MANAGER', brandIds: 'ALL' };

  setAdGateways({ drive: fakeDrive, social: fakeSocial });
  socialPosts[`${ids.brandA1}:INSTAGRAM`] = [
    post({ platform: 'INSTAGRAM', id: '17900000000000001', shortcode: 'BazaRing01', permalink: 'https://www.instagram.com/p/BazaRing01/', mediaType: 'VIDEO', productType: 'REELS' }),
    post({ platform: 'INSTAGRAM', id: '17900000000000002', shortcode: 'BazaStory1', permalink: 'https://www.instagram.com/stories/baza/17900000000000002/', productType: 'STORY' }),
  ];
  socialPosts[`${ids.brandA1}:FACEBOOK`] = [
    post({ platform: 'FACEBOOK', id: '119251994606361_555', pageId: '119251994606361', permalink: 'https://www.facebook.com/119251994606361/posts/555' }),
  ];
  socialPosts[`${ids.brandA2}:INSTAGRAM`] = [post({ platform: 'INSTAGRAM', id: '17900000000000099', shortcode: 'MaisonPost', permalink: 'https://www.instagram.com/p/MaisonPost/' })];
});

after(async () => {
  await wipe();
  await prisma.$disconnect();
});

const PERIOD = '2026-12';
let metaA1 = '';
let metaA2 = '';

describe('Advertisements Phase 0', () => {
  test('setup: supplied Meta mappings are matched by brand name only when unambiguous', async () => {
    const results = await seedInitialMetaMappings(owner);
    const byName = Object.fromEntries(results.map((r) => [r.business, r.brand]));
    assert.equal(byName['Baza Boutique'], ids.brandA1);
    assert.equal(byName["Maison D'or"], ids.brandA2);
    assert.equal(byName['Ceylon Gem Boutique'], null, 'no brand is called Ceylon Gem Boutique, so it stays unassigned');
    const again = await seedInitialMetaMappings(owner);
    assert.ok(again.every((r) => !r.created), 'running it twice creates nothing new');
    metaA1 = (await prisma.adAccount.findFirstOrThrow({ where: { brandId: ids.brandA1 } })).id;
    metaA2 = (await prisma.adAccount.findFirstOrThrow({ where: { brandId: ids.brandA2 } })).id;
    const check = await verifyAdAccount(owner, metaA1);
    assert.equal(check.status, 'AWAITING_CREDENTIALS', 'without a token the app says so instead of pretending it checked');
  });

  test('1. brand isolation is enforced on the server', async () => {
    await rejects(() => brandFor(manager, ids.brandA2), AdAccessError);
    await rejects(() => listCampaigns(manager, { brandId: ids.brandA2 }), AdAccessError);
    await rejects(() => getAdAccount(manager, metaA2), AdAccessError);
    const visible = await listAdAccounts(manager);
    assert.ok(visible.every((a) => a.brandId === ids.brandA1), 'a brand manager sees only their brand’s accounts, not unassigned ones');
    // Another business guessing ids gets "not found", never data.
    await rejects(() => brandFor(ownerB, ids.brandA1), AdAccessError, /Not found/);
    await rejects(() => getAdAccount(ownerB, metaA1), AdAccessError, /Not found/);
    assert.equal((await listAdAccounts(ownerB)).length, 0);
  });

  test('2. Drive: only files inside the brand’s registered folders, read-only', async () => {
    await rejects(() => addDriveFolder(owner, ids.brandA2, { folder: 'folderA1root' }), AdRuleError, /not connected/);
    const source = await addDriveFolder(manager, ids.brandA1, { folder: 'https://drive.google.com/drive/folders/folderA1root', category: 'Approved Advertising Content' });
    const root = await browseDriveFolder(manager, ids.brandA1, 'folderA1root');
    assert.deepEqual(root.folders.map((f) => f.id), ['folderA1sub']);
    const sub = await browseDriveFolder(manager, ids.brandA1, 'folderA1sub');
    assert.deepEqual(sub.files.map((f) => f.id), ['ringPhoto']);
    await rejects(() => browseDriveFolder(manager, ids.brandA1, 'privateFolder'), AdAccessError);
    await rejects(() => pickAsset(manager, ids.brandA1, { sourceType: 'DRIVE', sourceRef: 'privateFile' }), AdAccessError);
    const asset = await pickAsset(manager, ids.brandA1, { sourceType: 'DRIVE', sourceRef: 'ringPhoto' });
    assert.equal(asset.sourceUrl, null, 'private Drive links are not stored');
    await removeContentSource(manager, source.id);
    await rejects(() => browseDriveFolder(manager, ids.brandA1, 'folderA1root'), AdAccessError);
    assert.ok(calls.filter((c) => c.startsWith('drive.')).every((c) => /^drive\.(get|list|connectionFor):/.test(c)), 'only reads were made against Drive');
  });

  test('3. budgets: approvals, hierarchy limits, no self-approval, no currency mixing', async () => {
    await setBudget(owner, { level: 'ORG', period: PERIOD, currency: 'USD', requestedCents: 100_000 });
    const [orgReq] = await listApprovals(owner, { status: 'PENDING' });
    assert.equal(orgReq!.kind, 'BUDGET');
    await rejects(() => decideApproval(owner, orgReq!.id, 'APPROVED'), AdRuleError, /someone else/);
    await rejects(() => decideApproval(approver, orgReq!.id, 'APPROVED'), AdAccessError, /budgets.approve/);
    await decideApproval(finance, orgReq!.id, 'APPROVED');

    await setBudget(owner, { level: 'BRAND', brandId: ids.brandA1, period: PERIOD, currency: 'USD', requestedCents: 60_000 });
    await setBudget(owner, { level: 'BRAND', brandId: ids.brandA2, period: PERIOD, currency: 'USD', requestedCents: 50_000 });
    const pending = await listApprovals(owner, { status: 'PENDING' });
    const a1 = pending.find((p) => p.brandId === ids.brandA1)!;
    const a2 = pending.find((p) => p.brandId === ids.brandA2)!;
    await decideApproval(finance, a1.id, 'APPROVED');
    await rejects(() => decideApproval(finance, a2.id, 'APPROVED'), AdRuleError, /Not enough room/);
    const a2Budget = await prisma.adBudget.findUniqueOrThrow({ where: { scopeKey: `BRAND|${ids.brandA2}|${PERIOD}` } });
    assert.equal(a2Budget.approvedCents, 0, 'an over-limit budget stays unapproved');

    await setBudget(owner, { level: 'PLATFORM', brandId: ids.brandA1, platform: 'META', period: PERIOD, currency: 'USD', requestedCents: 30_000 });
    const plat = (await listApprovals(owner, { status: 'PENDING' })).find((p) => (p.snapshot as { level?: string }).level === 'PLATFORM')!;
    await decideApproval(finance, plat.id, 'APPROVED');

    await rejects(() => setBudget(owner, { level: 'BRAND', brandId: ids.brandA1, period: PERIOD, currency: 'LKR', requestedCents: 1 }), AdRuleError, /not converted/);
    await rejects(() => setBudget(owner, { level: 'BRAND', brandId: ids.brandA1, period: PERIOD, currency: 'USD', requestedCents: 10_000 }), AdRuleError, /cannot go below/);
    await rejects(() => setBudget(ai, { level: 'BRAND', brandId: ids.brandA1, period: PERIOD, currency: 'USD', requestedCents: 90_000 }), AdAccessError);
  });

  let campaignId = '';
  let creativeId = '';

  test('8. an existing post is promoted as it is, by reference', async () => {
    const res = await resolvePostUrl(manager, ids.brandA1, 'https://www.instagram.com/reel/BazaRing01/?igsh=abc');
    assert.equal(res.status, 'RESOLVED');
    assert.equal(res.eligible, true);
    assert.deepEqual(res.promotionRef, { field: 'source_instagram_media_id', value: '17900000000000001' });
    const fb = await resolvePostUrl(manager, ids.brandA1, 'https://www.facebook.com/119251994606361/posts/555');
    assert.equal(fb.status, 'RESOLVED');
    assert.deepEqual(fb.promotionRef, { field: 'object_story_id', value: '119251994606361_555' });

    await rejects(
      () => createCreative(manager, ids.brandA1, { platform: 'META', name: 'Ring reel', postResolutionId: res.id, primaryText: 'Rewritten caption' }),
      AdRuleError,
      /keeps its own caption/,
    );
    const creative = await createCreative(manager, ids.brandA1, { platform: 'META', name: 'Ring reel boost', postResolutionId: res.id, callToAction: 'SHOP_NOW', destinationUrl: 'https://baza-boutique.com/rings', placements: ['INSTAGRAM_REELS'] });
    creativeId = creative.id;
    assert.equal(creative.primaryText, '');
  });

  test('9. ineligible and unsupported posts are rejected with a reason', async () => {
    const story = await resolvePostUrl(manager, ids.brandA1, 'https://www.instagram.com/p/BazaStory1/');
    // the Story isn't addressable by /p/; it simply is not found among feed posts
    assert.notEqual(story.eligible, true);
    const share = await resolvePostUrl(manager, ids.brandA1, 'https://www.facebook.com/share/p/AbCdEf/');
    assert.equal(share.status, 'UNSUPPORTED');
    const tiktok = await resolvePostUrl(manager, ids.brandA1, 'https://www.tiktok.com/@baza/video/7300000000000000000');
    assert.equal(tiktok.status, 'UNSUPPORTED');
    assert.match((tiktok.reasons as string[])[0]!, /Phase 4/);
    const junk = await resolvePostUrl(manager, ids.brandA1, 'not a link');
    assert.equal(junk.status, 'INVALID_URL');
    // A brand with no Meta ad account cannot promote, even its own post.
    await prisma.adAccount.update({ where: { id: metaA2 }, data: { status: 'DISABLED' } });
    const maison = await resolvePostUrl(owner, ids.brandA2, 'https://www.instagram.com/p/MaisonPost/');
    assert.equal(maison.status, 'RESOLVED');
    assert.equal(maison.eligible, false);
    assert.match((maison.reasons as string[]).join(' '), /no Meta ad account/);
    await prisma.adAccount.update({ where: { id: metaA2 }, data: { status: 'CONFIGURED' } });
    const { checkEligibility } = await import('./post-url.service.js');
    const storyCheck = await checkEligibility(ids.brandA1, socialPosts[`${ids.brandA1}:INSTAGRAM`]![1]!);
    assert.equal(storyCheck.eligible, false);
    assert.match(storyCheck.reasons.join(' '), /Stories/);
  });

  test('10. one brand cannot reach another brand’s posts or media', async () => {
    const other = await resolvePostUrl(owner, ids.brandA2, 'https://www.instagram.com/reel/BazaRing01/');
    assert.equal(other.status, 'NOT_FOUND', 'Baza’s post is not Maison’s to promote');
    const item = await prisma.contentItem.create({ data: { brandId: ids.brandA1, platform: 'YOUTUBE', topic: 'Ring video', assetPath: 'https://example.invalid/ring.mp4' } });
    await rejects(() => pickAsset(owner, ids.brandA2, { sourceType: 'MEDIA_LIBRARY', sourceRef: item.id }), AdAccessError);
    await rejects(() => pickAsset(owner, ids.brandA2, { sourceType: 'SOCIAL_POST', platform: 'INSTAGRAM', sourceRef: '17900000000000001' }), AdAccessError);
    await rejects(() => createCampaign(manager, ids.brandA1, { adAccountId: metaA2, name: 'x', objective: 'SALES', dailyBudgetCents: 100, totalBudgetCents: 100 }), AdAccessError);
    const notConnected = await listSocialPosts(owner, ids.brandA2, 'FACEBOOK');
    assert.equal(notConnected.connected, false);
  });

  test('7. social content: only the brand’s own connected accounts, read-only', async () => {
    const own = await listSocialPosts(manager, ids.brandA1, 'INSTAGRAM');
    assert.equal(own.posts.length, 2);
    assert.ok(own.posts.every((p) => p.id.startsWith('179000000000000')));
    assert.ok(calls.filter((c) => c.startsWith('social.')).every((c) => /^social\.(connection|listPosts):/.test(c)), 'no write calls to any social platform');
  });

  test('4. approval integrity: hash-bound, invalidated by any change, no self-approval, no launch in Phase 0', async () => {
    const c = await createCampaign(manager, ids.brandA1, {
      adAccountId: metaA1,
      name: 'December rings',
      objective: 'SALES',
      creativeId,
      audience: { countries: ['LK', 'AE'] },
      placements: ['INSTAGRAM_REELS'],
      dailyBudgetCents: 2_000,
      totalBudgetCents: 20_000,
      startAt: '2026-12-15T00:00:00Z',
      endAt: '2026-12-25T00:00:00Z',
    });
    campaignId = c.id;
    assert.equal(c.status, 'DRAFT');
    assert.equal(c.currency, 'USD');

    const sub = await submitCampaign(manager, c.id);
    assert.equal(sub.submitted, true, JSON.stringify(sub.issues));
    const req = (await listApprovals(owner, { status: 'PENDING' })).find((r) => r.subjectId === c.id)!;
    await rejects(() => decideApproval(manager, req.id, 'APPROVED'), AdRuleError, /someone else/);
    await rejects(() => decideApproval(ai, req.id, 'APPROVED'), AdAccessError);
    await decideApproval(approver, req.id, 'APPROVED');
    let row = await prisma.adCampaign.findUniqueOrThrow({ where: { id: c.id } });
    assert.equal(row.status, 'APPROVED');
    assert.equal(row.approvedHash, row.configHash);

    // A material change drops the approval.
    await updateCampaign(manager, c.id, { totalBudgetCents: 25_000 });
    row = await prisma.adCampaign.findUniqueOrThrow({ where: { id: c.id } });
    assert.equal(row.status, 'DRAFT');
    assert.equal(row.approvedHash, null);
    assert.equal(row.configVersion, 2);

    // Approve again, then a creative edit drops it too.
    await submitCampaign(manager, c.id);
    const req2 = (await listApprovals(owner, { status: 'PENDING' })).find((r) => r.subjectId === c.id)!;
    await updateCampaign(manager, c.id, { name: 'December rings v3' });
    await rejects(() => decideApproval(approver, req2.id, 'APPROVED'), AdRuleError, /already superseded|changed/);
    await submitCampaign(manager, c.id);
    const req3 = (await listApprovals(owner, { status: 'PENDING' })).find((r) => r.subjectId === c.id)!;
    await decideApproval(approver, req3.id, 'APPROVED');
    await updateCreative(manager, creativeId, { destinationUrl: 'https://baza-boutique.com/rings?sale=1' });
    row = await prisma.adCampaign.findUniqueOrThrow({ where: { id: c.id } });
    assert.equal(row.approvedHash, null, 'editing the creative invalidated the approval');

    // Approve the final version and try to launch.
    await submitCampaign(manager, c.id);
    const req4 = (await listApprovals(owner, { status: 'PENDING' })).find((r) => r.subjectId === c.id)!;
    await decideApproval(approver, req4.id, 'APPROVED');
    await rejects(() => launchCampaign(approver, c.id), AdRuleError, /checked successfully/);
    await prisma.adAccount.update({ where: { id: metaA1 }, data: { status: 'VERIFIED' } });
    await rejects(() => launchCampaign(ai, c.id), AdAccessError);
    // A Sales goal (no pixel here) or no Facebook login: stops before anything is sent.
    await rejects(() => launchCampaign(approver, c.id), AdRuleError, /Sign in with Facebook|Connections are not set up|need a Meta pixel/);
    assert.equal(await prisma.adLaunch.count({ where: { campaignId: c.id } }), 0);
    row = await prisma.adCampaign.findUniqueOrThrow({ where: { id: c.id } });
    assert.equal(row.remoteCampaignId, null);
    assert.equal(row.remoteRequestKey, null);
    assert.equal(row.status, 'APPROVED');

    // Budget protection reaches campaigns: a second campaign cannot exceed what is left.
    const big = await createCampaign(manager, ids.brandA1, {
      adAccountId: metaA1, name: 'Too big', objective: 'SALES', creativeId, audience: { countries: ['LK'] },
      dailyBudgetCents: 2_000, totalBudgetCents: 20_000, startAt: '2026-12-15T00:00:00Z', endAt: '2026-12-25T00:00:00Z',
    });
    const bigSub = await submitCampaign(manager, big.id);
    assert.equal(bigSub.submitted, false);
    assert.ok(bigSub.issues.some((i) => i.field === 'budget'));
    await archiveCampaign(manager, big.id);
  });

  test('5. reconciliation keeps spend and invoices apart and shows every gap', async () => {
    let lines = await reconciliation(finance, PERIOD);
    assert.equal(lines.find((l) => l.adAccountId === metaA1)!.status, 'NO_DATA');
    assert.equal(lines.find((l) => l.adAccountId === metaA1)!.spentCents, null, 'nothing recorded shows as N/A, not zero');

    await recordSpend(finance, { adAccountId: metaA1, day: '2026-12-15', amountCents: 10_000, currency: 'USD', reference: 'Ads Manager export 16 Dec' });
    await rejects(() => recordSpend(finance, { adAccountId: metaA1, day: '2026-12-15', amountCents: 10_000, currency: 'USD', reference: 'Ads Manager export 16 Dec' }), AdRuleError, /already recorded/);
    await rejects(() => recordSpend(finance, { adAccountId: metaA1, day: '2026-12-15', amountCents: 1, currency: 'LKR', reference: 'x' }), AdRuleError);
    lines = await reconciliation(finance, PERIOD);
    assert.equal(lines.find((l) => l.adAccountId === metaA1)!.status, 'MISSING_INVOICE');

    await recordInvoice(finance, { adAccountId: metaA1, period: PERIOD, invoiceRef: 'FBADS-001', amountCents: 9_500, taxCents: 0, currency: 'USD' });
    lines = await reconciliation(finance, PERIOD);
    const l = lines.find((x) => x.adAccountId === metaA1)!;
    assert.equal(l.status, 'MISMATCH');
    assert.equal(l.differenceCents, -500);
    await rejects(() => recordInvoice(finance, { adAccountId: metaA1, period: PERIOD, invoiceRef: 'FBADS-001', amountCents: 10_000, currency: 'USD' }), AdRuleError, /never overwritten/);
    await recordInvoice(finance, { adAccountId: metaA1, period: PERIOD, invoiceRef: 'FBADS-002', amountCents: 500, currency: 'USD' });
    lines = await reconciliation(finance, PERIOD);
    assert.equal(lines.find((x) => x.adAccountId === metaA1)!.status, 'MATCHED');
    await rejects(() => recordSpend(viewer, { adAccountId: metaA1, day: '2026-12-16', amountCents: 1, currency: 'USD', reference: 'y' }), AdAccessError);

    const summary = await budgetSummary(finance, PERIOD, ids.brandA1);
    const brandLine = summary.find((s) => s.level === 'BRAND')!;
    assert.equal(brandLine.spent, 10_000);
    assert.equal(brandLine.committed, 25_000);
  });

  test('6. AI recommendations must rest on real records of the same brand', async () => {
    await rejects(() => createRecommendation(ai, ids.brandA1, { issue: 'CTR is low', evidence: [], action: 'Try a new hook', confidence: 'MEDIUM' }), AdRuleError, /real records/);
    const otherBrandCampaign = await createCampaign(owner, ids.brandA2, { adAccountId: metaA2, name: 'Maison test', objective: 'AWARENESS', dailyBudgetCents: 100, totalBudgetCents: 100 });
    await rejects(
      () => createRecommendation(ai, ids.brandA1, { issue: 'x', evidence: [{ type: 'campaign', id: otherBrandCampaign.id }], action: 'y', confidence: 'LOW' }),
      AdRuleError,
      /not a record of this brand/,
    );
    await rejects(() => createRecommendation(ai, ids.brandA1, { issue: 'x', evidence: [{ type: 'campaign', id: 'made-up-id' }], action: 'y', confidence: 'LOW' }), AdRuleError);
    const rec = await createRecommendation(ai, ids.brandA1, {
      issue: 'Spend reached 40% of the December rings budget in one day.',
      evidence: [{ type: 'campaign', id: campaignId }],
      action: 'Lower the daily limit to 15.00 USD.',
      confidence: 'MEDIUM',
      risks: 'Fewer people reached.',
    });
    assert.equal(rec.status, 'UNDER_REVIEW');
    assert.equal(rec.requiresApproval, true);
    const req = (await listApprovals(owner, { status: 'PENDING' })).find((r) => r.subjectId === rec.id)!;
    await rejects(() => decideApproval(ai, req.id, 'APPROVED'), AdAccessError);
    await decideApproval(approver, req.id, 'APPROVED');
    const campaign = await prisma.adCampaign.findUniqueOrThrow({ where: { id: campaignId } });
    assert.equal(campaign.dailyBudgetCents, 2_000, 'accepting advice changes nothing by itself');
  });

  test('11. the original post is never changed', async () => {
    const res = await prisma.adPostResolution.findFirstOrThrow({ where: { brandId: ids.brandA1, status: 'RESOLVED', platform: 'INSTAGRAM' } });
    assert.equal((res.details as { caption?: string }).caption, 'A post', 'the post’s caption is kept exactly as published');
    const creative = await prisma.adCreative.findUniqueOrThrow({ where: { id: creativeId } });
    assert.equal(creative.primaryText, '');
    assert.equal(creative.headline, '');
    assert.ok(!calls.some((c) => /publish|create|update|delete|edit/i.test(c)), 'no write call reached Drive or a social platform');
  });

  test('12. AI and financial controls', async () => {
    const draft = await createCampaign(ai, ids.brandA1, { adAccountId: metaA1, name: 'AI draft', objective: 'TRAFFIC', dailyBudgetCents: 500, totalBudgetCents: 500 });
    assert.equal(draft.createdByAi, true);
    assert.equal(draft.status, 'DRAFT');
    await rejects(() => launchCampaign(ai, draft.id), AdAccessError);
    await rejects(() => updateAdSettings(ai, { allowSelfApproval: true }), AdAccessError);
    await rejects(() => setBudget(ai, { level: 'ORG', period: PERIOD, currency: 'USD', requestedCents: 1 }), AdAccessError);
    const aiAudit = await prisma.adAuditLog.count({ where: { actor: 'ai-agent', actorType: 'AI' } });
    assert.ok(aiAudit >= 2, 'what the AI did is in the audit log, marked as AI');
    // Self-approval only when the business turns it on, and the change is logged.
    await updateAdSettings(owner, { allowSelfApproval: true });
    assert.equal(await prisma.adAuditLog.count({ where: { action: 'settings.updated' } }), 1);
    await updateAdSettings(owner, { allowSelfApproval: false });
    // Nothing moves money between brands: A2's budget is untouched by everything above.
    const a2 = await prisma.adBudget.findUniqueOrThrow({ where: { scopeKey: `BRAND|${ids.brandA2}|${PERIOD}` } });
    assert.equal(a2.approvedCents, 0);
    const audit = await prisma.adAuditLog.findMany({});
    assert.ok(!JSON.stringify(audit).match(/token|password/i) || audit.every((a) => !/"(token|password)":"[^[]/i.test(JSON.stringify(a.detail))));
  });

  test('leads: dedupe, round-robin assignment and masked contact details', async () => {
    await updateAdSettings(owner, { leadAssignees: ['Nimal', 'Ayesha'] });
    const first = await captureLead(leadMgr, ids.brandA1, { sourcePlatform: 'META_LEAD_AD', externalLeadId: 'L1', name: 'Kamal', phone: '+94 77 123 4567', campaignId });
    const retry = await captureLead(leadMgr, ids.brandA1, { sourcePlatform: 'META_LEAD_AD', externalLeadId: 'L1', name: 'Kamal', phone: '+94 77 123 4567' });
    assert.equal(retry.created, false, 'a webhook retry does not add a second lead');
    const again = await captureLead(leadMgr, ids.brandA1, { sourcePlatform: 'WHATSAPP', name: 'Kamal P', phone: '0094771234567' });
    assert.equal(again.duplicateOf, null, 'different digits: 0094… is not folded into +94… automatically');
    const dup = await captureLead(leadMgr, ids.brandA1, { sourcePlatform: 'WEBSITE', name: 'K', phone: '94-77-123-4567' });
    assert.equal(dup.duplicateOf, first.lead.id);
    assert.equal(dup.lead.assignedTo, first.lead.assignedTo, 'the same person stays with the same salesperson');
    const second = await captureLead(leadMgr, ids.brandA1, { sourcePlatform: 'WEBSITE', name: 'Ruwan', email: 'Ruwan@Example.com' });
    assert.notEqual(second.lead.assignedTo, null);
    const masked = await listLeads(viewer, { brandId: ids.brandA1 });
    assert.ok(masked.every((l) => l.masked && (!l.phone || l.phone.includes('•'))));
    const full = await listLeads(leadMgr, { brandId: ids.brandA1 });
    assert.ok(full.some((l) => l.phone === '+94 77 123 4567'));
    await rejects(() => listLeads(ownerB, { brandId: ids.brandA1 }), AdAccessError);
  });

  test('overview counts only real records and leaves platform metrics as N/A', async () => {
    const o = await adOverview(owner, { period: PERIOD });
    assert.equal(o.platformMetrics.impressions, null);
    assert.equal(o.unassignedAdAccounts, 1, 'Ceylon Gem Boutique is waiting for a brand');
    const usd = o.totals.find((t) => t.currency === 'USD')!;
    assert.equal(usd.approved, 60_000);
    assert.equal(usd.spent, 10_000);
    const b = await adOverview(ownerB, { period: PERIOD });
    assert.equal(b.brands.length, 1);
    assert.equal(b.totals.length, 0);
  });
});
