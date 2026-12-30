import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../prisma/client.js';
import { AdAccessError, AdRuleError, type AdActor } from './access.js';
import { setMetaLoginGateway } from './meta-login.js';
import { setAdSyncGateway, syncAdAccount, type MetricSummary, type RemoteAdTotals, type RemoteCampaign, type RemoteDaily } from './remote-sync.js';
import { adsPanel, answerDecision, compareAds, judgeCampaign, refreshDecisions, saveTargeting, taughtLines } from './panel.service.js';

// Local test database only; Meta is a stand-in, so nothing is sent anywhere.
const tag = `panel-${Date.now()}`;
const NOW = new Date();
const DAY = 86_400_000;
let accountId = '';
let gems = '';
let kids = '';
let other = '';
let otherAccount = '';
let adAccount = '';
let owner: AdActor;
let campaigns: RemoteCampaign[] = [];

const metric = (over: Partial<MetricSummary>): MetricSummary => ({ spendCents: null, impressions: null, reach: null, clicks: null, ctr: null, cpcCents: null, cpmCents: null, frequency: null, results: null, resultLabel: null, costPerResultCents: null, daysWithData: 7, ...over });
const judge = (now: Partial<MetricSummary>, before: Partial<MetricSummary> = {}, over: object = {}) =>
  judgeCampaign({ gone: false, status: 'ACTIVE', effectiveStatus: 'ACTIVE', objective: 'OUTCOME_LEADS', last7: metric(now), prev7: metric(before), ads: [], ...over }).state;
const campaign = (remoteId: string, name: string, over: Partial<RemoteCampaign> = {}): RemoteCampaign => ({ remoteId, name, objective: 'OUTCOME_LEADS', status: 'ACTIVE', effectiveStatus: 'ACTIVE', dailyBudgetCents: 1000, lifetimeBudgetCents: null, budgetRemainingCents: null, startTime: null, stopTime: null, createdTime: null, ...over });
const week = (campaignId: string, weeksAgo: number, row: Partial<RemoteDaily>): RemoteDaily => ({ campaignId, day: new Date(NOW.getTime() - (weeksAgo * 7 + 1) * DAY).toISOString().slice(0, 10), impressions: null, reach: null, clicks: null, spendCents: null, frequency: null, actions: [], ...row });
const leads = (value: number) => [{ action_type: 'lead', value }];

before(async () => {
  assert.ok(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? ''), 'only runs against a local database');
  accountId = (await prisma.account.create({ data: { name: tag } })).id;
  otherAccount = (await prisma.account.create({ data: { name: `${tag}-other` } })).id;
  const make = async (account: string, slug: string, audience = 'GENERAL') =>
    (await prisma.brand.create({ data: { accountId: account, slug: `${tag}-${slug}`, name: slug, niche: 'Gems', audience, enabledPlatforms: '[]' } })).id;
  gems = await make(accountId, 'gems');
  kids = await make(accountId, 'kids', 'MADE_FOR_KIDS');
  other = await make(otherAccount, 'other');
  adAccount = (await prisma.adAccount.create({ data: { accountId, brandId: gems, platform: 'META', externalAccountId: `${Date.now()}`, name: 'Gems ads', currency: 'USD', createdBy: 'test' } })).id;
  owner = { accountId, id: 'owner', kind: 'USER', role: 'SUPER_ADMIN', brandIds: 'ALL' };
  setMetaLoginGateway({ isConfigured: () => true, status: async () => ({ status: 'CONNECTED', label: null, connectedAt: null }), listAdAccounts: async () => [] });
  campaigns = [campaign('100001', 'Cheaper'), campaign('100002', 'Wasting'), campaign('100003', 'Sleeping', { status: 'PAUSED', effectiveStatus: 'PAUSED' }), campaign('100004', 'Testing')];
  const totals = (adId: string, clicks: number): RemoteAdTotals => ({ adId, impressions: 5000, clicks, spendCents: 500, actions: [] });
  setAdSyncGateway({
    isConfigured: () => true,
    listCampaigns: async () => campaigns,
    listAds: async () => ['200001', '200002', '200003', '200004'].map((remoteId, i) => ({ remoteId, name: `Ad ${i + 1}`, campaignId: i < 2 ? '100004' : '100003', adsetId: null, status: 'ACTIVE', effectiveStatus: 'ACTIVE' })),
    dailyInsights: async () => [
      week('100001', 0, { impressions: 5000, clicks: 100, spendCents: 1000, actions: leads(10) }),
      week('100001', 1, { impressions: 5000, clicks: 100, spendCents: 2000, actions: leads(10) }),
      week('100004', 0, { impressions: 10000, clicks: 200, spendCents: 1000, actions: leads(10) }),
      week('100002', 0, { impressions: 5000, clicks: 50, spendCents: 3000 }),
    ],
    adTotals: async () => [totals('200001', 50), totals('200002', 150), totals('200003', 50), totals('200004', 150)],
  });
});

after(async () => {
  setAdSyncGateway(null);
  setMetaLoginGateway(null);
  const brandId = { in: [gems, kids, other] };
  const accounts = { in: [accountId, otherAccount] };
  await prisma.adDecision.deleteMany({ where: { brandId } });
  await prisma.adAgentBrand.deleteMany({ where: { brandId } });
  await prisma.adRemoteDaily.deleteMany({ where: { brandId } });
  await prisma.adRemoteAd.deleteMany({ where: { brandId } });
  await prisma.adRemoteCampaign.deleteMany({ where: { brandId } });
  await prisma.adSyncRun.deleteMany({ where: { brandId } });
  await prisma.adAccount.deleteMany({ where: { accountId: accounts } });
  await prisma.adAuditLog.deleteMany({ where: { accountId: accounts } });
  await prisma.postMeasurement.deleteMany({ where: { brandId } });
  await prisma.publishLog.deleteMany({ where: { contentItem: { brandId } } });
  await prisma.contentItem.deleteMany({ where: { brandId } });
  await prisma.brand.deleteMany({ where: { id: brandId } });
  await prisma.account.deleteMany({ where: { id: accounts } });
  await prisma.$disconnect();
});

test('judges an ad only when there is enough to go on', () => {
  assert.equal(judge({ impressions: 900, results: 5, costPerResultCents: 10 }), 'TOO_EARLY');
  assert.equal(judge({ impressions: 5000 }), 'NOT_WORKING');
  assert.equal(judge({ impressions: 5000, results: 5, costPerResultCents: 80 }, { costPerResultCents: 100 }), 'WORKING');
  assert.equal(judge({ impressions: 5000, results: 5, costPerResultCents: 160 }, { costPerResultCents: 100 }), 'NOT_WORKING');
  assert.equal(judge({ impressions: 5000, results: 5, costPerResultCents: 160 }), 'STEADY');
  // A kind of campaign whose results are not counted here is never blamed for having none.
  assert.equal(judge({ impressions: 5000, ctr: 1 }, {}, { objective: 'LINK_CLICKS' }), 'STEADY');
  assert.equal(judge({}, {}, { effectiveStatus: 'PAUSED' }), 'OFF');
  assert.equal(judge({ impressions: 5000 }, {}, { ads: [{ remoteId: '1', name: 'a', status: 'ACTIVE', effectiveStatus: 'DISAPPROVED', gone: false, last7: null }] }), 'PROBLEM');
});

test('names a winner only when the gap is more than chance', () => {
  const ad = (remoteId: string, impressions: number, clicks: number) => ({ remoteId, name: remoteId, status: 'ACTIVE', effectiveStatus: 'ACTIVE', gone: false, last7: metric({ impressions, clicks }) });
  assert.equal(compareAds([ad('a', 5000, 50), ad('b', 5000, 150)])?.winner, 'b');
  assert.equal(compareAds([ad('a', 5000, 100), ad('b', 5000, 110)])?.winner, null);
  assert.equal(compareAds([ad('a', 100, 0), ad('b', 100, 20)])?.winner, null);
  assert.equal(compareAds([ad('a', 5000, 50)]), null);
});

test('one panel for every brand, with a verdict per ad and nothing from another business', async () => {
  assert.equal((await syncAdAccount(adAccount, 'MANUAL', 'owner', NOW)).status, 'DONE');
  const view = await adsPanel(owner, { now: NOW });
  const states = Object.fromEntries(view.ads.map((ad) => [ad.name, ad.state]));
  assert.deepEqual(states, { Cheaper: 'WORKING', Wasting: 'NOT_WORKING', Sleeping: 'OFF', Testing: 'STEADY' });
  const testOf = (name: string) => view.ads.find((ad) => ad.name === name)?.test;
  assert.equal(testOf('Testing')?.ads[0]?.name, 'Ad 2');
  assert.equal(testOf('Sleeping'), null);
  assert.deepEqual(view.brands.map((b) => b.name).sort(), ['gems', 'kids']);
  assert.deepEqual(view.spend, [{ currency: 'USD', cents: 5000 }]);
  assert.equal((await adsPanel(owner, { now: NOW, platform: 'GOOGLE_ADS' })).ads.length, 0);
  await assert.rejects(() => adsPanel(owner, { brandId: other }), AdAccessError);
});

test('someone who may not see money still gets the verdict, without amounts', async () => {
  const view = await adsPanel({ ...owner, id: 'staff', role: 'VIEWER' }, { now: NOW });
  const ad = view.ads.find((one) => one.name === 'Cheaper')!;
  assert.equal(ad.state, 'WORKING');
  assert.equal(ad.last7.spendCents, null);
  assert.equal(ad.dailyBudgetCents, null);
  assert.deepEqual(view.spend, []);
  assert.equal(view.canAnswer, false);
});

test('notices a budget changed on the platform', async () => {
  campaigns[0] = campaign('100001', 'Cheaper', { dailyBudgetCents: 1500 });
  await syncAdAccount(adAccount, 'MANUAL', 'owner', NOW);
  const ad = (await adsPanel(owner, { now: NOW })).ads.find((one) => one.name === 'Cheaper')!;
  assert.deepEqual(ad.change?.budget, [1000, 1500]);
});

test('suggests once, takes one answer from a person, and leaves the ad alone', async () => {
  await refreshDecisions(accountId, NOW);
  await refreshDecisions(accountId, NOW);
  const { waiting } = await adsPanel(owner, { now: NOW });
  assert.deepEqual(waiting.map((d) => d.kind).sort(), ['PAUSE', 'PICK_WINNER', 'RAISE_BUDGET']);
  const pause = waiting.find((d) => d.kind === 'PAUSE')!;
  await assert.rejects(() => answerDecision({ ...owner, kind: 'AI' }, pause.id, true), AdAccessError);
  await assert.rejects(() => answerDecision({ ...owner, role: 'VIEWER' }, pause.id, true), AdAccessError);
  await assert.rejects(() => answerDecision({ ...owner, accountId: otherAccount }, pause.id, true), AdAccessError);
  await answerDecision(owner, pause.id, false, 'Leads come by phone');
  await assert.rejects(() => answerDecision(owner, pause.id, true), AdRuleError);
  await refreshDecisions(accountId, NOW);
  assert.deepEqual((await adsPanel(owner, { now: NOW })).waiting.map((d) => d.kind).sort(), ['PICK_WINNER', 'RAISE_BUDGET']);
  assert.match((await taughtLines(gems)).join('\n'), /said no to: Pause "Wasting"\. Reason: Leads come by phone/);
  assert.equal((await prisma.adRemoteCampaign.findFirstOrThrow({ where: { adAccountId: adAccount, name: 'Wasting' } })).status, 'ACTIVE');
});

test('stops offering advice the owner keeps refusing', async () => {
  await prisma.adDecision.createMany({
    data: ['x', 'y', 'z'].map((subjectKey) => ({ accountId, brandId: gems, kind: 'RAISE_BUDGET', subjectKey, title: 't', why: 'w', status: 'DECLINED', answeredAt: NOW, lastSeenAt: NOW })),
  });
  await refreshDecisions(accountId, NOW);
  assert.deepEqual((await adsPanel(owner, { now: NOW })).waiting.map((d) => d.kind), ['PICK_WINNER']);
});

test('suggests the post that did far better than usual, never on a children’s channel', async () => {
  for (const brandId of [gems, kids]) {
    for (let i = 0; i < 6; i++) {
      const externalId = `${tag}-${brandId}-${i}`;
      const item = await prisma.contentItem.create({ data: { brandId, platform: 'INSTAGRAM', topic: `Post ${i}`, status: 'PUBLISHED' } });
      await prisma.publishLog.create({ data: { contentItemId: item.id, platform: 'INSTAGRAM', externalId, url: 'https://example.com' } });
      await prisma.postMeasurement.create({ data: { brandId, platform: 'INSTAGRAM', externalId, publishedAt: new Date(NOW.getTime() - 3 * DAY), views: i === 4 ? 5000 : 500, likes: 1, comments: 0, ageHours: 48 } });
    }
  }
  await refreshDecisions(accountId, NOW);
  const { waiting } = await adsPanel(owner, { now: NOW });
  assert.deepEqual(waiting.filter((d) => d.kind === 'PROMOTE').map((d) => [d.brandName, d.title]), [['gems', 'Promote "Post 4"']]);
  assert.match(waiting.find((d) => d.kind === 'PROMOTE')!.why, /10\.0 times/);
});

test('what the owner teaches is kept per brand and reaches the ad helpers', async () => {
  await saveTargeting(owner, gems, { customers: 'Jewellery shops', areas: 'Bangkok' });
  assert.match((await taughtLines(gems)).join('\n'), /Jewellery shops[^]*Bangkok/);
  assert.deepEqual(await taughtLines(kids), []);
  assert.equal((await adsPanel(owner, { now: NOW, brandId: gems })).brands[0]!.taughtCount, 2);
  await assert.rejects(() => saveTargeting(owner, other, { customers: 'x' }), AdAccessError);
  await assert.rejects(() => saveTargeting({ ...owner, role: 'VIEWER' }, gems, { customers: 'x' }), AdAccessError);
});
