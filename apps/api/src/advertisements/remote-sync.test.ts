/**
 * Tests for the read-only sync of what runs on Meta, and the performance
 * coach's built-in checks. LOCAL test database only; Meta is replaced by
 * fakes, so nothing is sent anywhere.
 *
 *   DATABASE_URL=postgresql://postgres@localhost:5433/baza_ads_test \
 *   DIRECT_URL=$DATABASE_URL npm run test:ad-sync -w @baza/api
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { prisma } from '../prisma/client.js';
import { AdAccessError, AdRuleError, type AdActor } from './access.js';
import { setMetaLoginGateway } from './meta-login.js';
import {
  parseCampaigns,
  parseDailyInsights,
  runAdSyncPass,
  runningAds,
  setAdSyncGateway,
  summarise,
  syncAdAccount,
  syncBrandAdsNow,
  type RemoteAd,
  type RemoteCampaign,
  type RemoteDaily,
} from './remote-sync.js';
import { saveCampaignCodes } from './shared-accounts.js';
import { brandFacts } from './agents/brand-facts.js';
import { runAdAgentNow, setAgentBrain } from './agents/ad-agents.service.js';

const url = process.env.DATABASE_URL ?? '';
if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) {
  throw new Error('These tests write ad tables: DATABASE_URL must point at a local test database.');
}
delete process.env.ANTHROPIC_API_KEY;

// Today, not a fixed day: the coach looks at the last days before the real clock.
const NOW = new Date();
const ids = { acctA: '', acctB: '', gems: '', kids: '', other: '', gemsAds: '', kidsAds: '', otherAds: '' };
let owner: AdActor;
let ownerB: AdActor;
let kidsOnly: AdActor;
let viewer: AdActor;

/** The fake Meta, by external account id. */
const meta = new Map<string, { campaigns: RemoteCampaign[]; ads: RemoteAd[]; daily: RemoteDaily[]; fail?: boolean }>();
const connected = new Set<string>();
const calls: string[] = [];

const campaign = (id: string, name: string, extra: Partial<RemoteCampaign> = {}): RemoteCampaign => ({
  remoteId: id,
  name,
  objective: 'OUTCOME_SALES',
  status: 'ACTIVE',
  effectiveStatus: 'ACTIVE',
  dailyBudgetCents: 1000,
  lifetimeBudgetCents: null,
  budgetRemainingCents: null,
  startTime: new Date('2026-10-01T00:00:00Z'),
  stopTime: null,
  createdTime: new Date('2026-10-01T00:00:00Z'),
  ...extra,
});

function days(campaignId: string, from: number, to: number, row: Partial<RemoteDaily>): RemoteDaily[] {
  const out: RemoteDaily[] = [];
  for (let ago = from; ago <= to; ago++) {
    const d = new Date(NOW.getTime() - ago * 86_400_000).toISOString().slice(0, 10);
    out.push({ campaignId, day: d, impressions: null, reach: null, clicks: null, spendCents: null, frequency: null, actions: [], ...row });
  }
  return out;
}

async function wipe() {
  const accts = await prisma.account.findMany({ where: { email: { endsWith: '@adsync-test.local' } }, select: { id: true } });
  const acctIds = accts.map((a) => a.id);
  const brandIds = (await prisma.brand.findMany({ where: { accountId: { in: acctIds } }, select: { id: true } })).map((b) => b.id);
  await prisma.adRemoteDaily.deleteMany({ where: { brandId: { in: brandIds } } });
  await prisma.adRemoteAd.deleteMany({ where: { accountId: { in: acctIds } } });
  await prisma.adRemoteCampaign.deleteMany({ where: { accountId: { in: acctIds } } });
  await prisma.adSyncRun.deleteMany({ where: { accountId: { in: acctIds } } });
  await prisma.adInsight.deleteMany({ where: { brandId: { in: brandIds } } });
  await prisma.adAgentRun.deleteMany({ where: { brandId: { in: brandIds } } });
  await prisma.adCampaign.deleteMany({ where: { brandId: { in: brandIds } } });
  await prisma.adAccount.deleteMany({ where: { accountId: { in: acctIds } } });
  await prisma.adAuditLog.deleteMany({ where: { brandId: { in: brandIds } } });
  await prisma.brand.deleteMany({ where: { id: { in: brandIds } } });
  await prisma.account.deleteMany({ where: { id: { in: acctIds } } });
}

before(async () => {
  await wipe();
  const a = await prisma.account.create({ data: { name: 'Sync House', email: 'house@adsync-test.local', passwordHash: 'not-a-real-hash' } });
  const b = await prisma.account.create({ data: { name: 'Sync Other', email: 'other@adsync-test.local', passwordHash: 'not-a-real-hash' } });
  ids.acctA = a.id;
  ids.acctB = b.id;
  ids.gems = (await prisma.brand.create({ data: { accountId: a.id, slug: 'adsync-gems', name: 'Gems', niche: 'gems', enabledPlatforms: '[]' } })).id;
  ids.kids = (await prisma.brand.create({ data: { accountId: a.id, slug: 'adsync-kids', name: 'Kids', niche: 'kids', enabledPlatforms: '[]' } })).id;
  ids.other = (await prisma.brand.create({ data: { accountId: b.id, slug: 'adsync-other', name: 'Other', niche: 'shoes', enabledPlatforms: '[]' } })).id;
  const mk = (accountId: string, brandId: string, ext: string, name: string) =>
    prisma.adAccount.create({ data: { accountId, brandId, platform: 'META', externalAccountId: ext, name, currency: 'USD', status: 'VERIFIED', createdBy: 'owner' } });
  ids.gemsAds = (await mk(a.id, ids.gems, '7770001', 'Gems Ads')).id;
  ids.kidsAds = (await mk(a.id, ids.kids, '7770002', 'Kids Ads')).id;
  ids.otherAds = (await mk(b.id, ids.other, '7770003', 'Other Ads')).id;
  // A draft this app pushed to Meta (paused) earlier.
  await prisma.adCampaign.create({
    data: {
      brandId: ids.gems,
      adAccountId: ids.gemsAds,
      platform: 'META',
      name: 'Made here',
      objective: 'OUTCOME_TRAFFIC',
      status: 'PAUSED',
      currency: 'USD',
      dailyBudgetCents: 500,
      totalBudgetCents: 3500,
      budgetPeriod: 'DAILY',
      configHash: 'adsync-test',
      remoteCampaignId: '900003',
      remoteRequestKey: 'adsync-test-key',
      createdBy: 'owner',
    },
  });

  owner = { accountId: a.id, id: 'owner', kind: 'USER', role: 'SUPER_ADMIN', brandIds: 'ALL' };
  ownerB = { accountId: b.id, id: 'owner-b', kind: 'USER', role: 'SUPER_ADMIN', brandIds: 'ALL' };
  kidsOnly = { accountId: a.id, id: 'kids-mgr', kind: 'USER', role: 'BRAND_ADVERTISING_MANAGER', brandIds: [ids.kids] };
  viewer = { accountId: a.id, id: 'viewer', kind: 'USER', role: 'VIEWER', brandIds: 'ALL' };

  connected.add(ids.gems);
  connected.add(ids.other);
  setMetaLoginGateway({
    isConfigured: () => true,
    status: async (brandId) => (connected.has(brandId) ? { status: 'CONNECTED', label: 'Fake', connectedAt: new Date() } : { status: 'NOT_CONNECTED', label: null, connectedAt: null }),
    listAdAccounts: async () => [],
  });
  const pick = (ext: string) => {
    const m = meta.get(ext);
    if (!m) throw new AdRuleError('Facebook refused the request for this ad account.');
    if (m.fail) throw new Error('raw provider error with token=abc123');
    return m;
  };
  setAdSyncGateway({
    isConfigured: () => true,
    listCampaigns: async (brand, ext) => {
      calls.push(`campaigns:${brand.slug}:${ext}`);
      return pick(ext).campaigns;
    },
    listAds: async (brand, ext) => {
      calls.push(`ads:${brand.slug}:${ext}`);
      return pick(ext).ads;
    },
    dailyInsights: async (brand, ext) => {
      calls.push(`insights:${brand.slug}:${ext}`);
      return pick(ext).daily;
    },
  });

  meta.set('7770001', {
    campaigns: [
      campaign('900001', 'Bridal sapphires', { dailyBudgetCents: 2500 }),
      campaign('900002', 'Lead form', { objective: 'OUTCOME_LEADS' }),
      campaign('900003', 'Made here', { objective: 'OUTCOME_TRAFFIC', status: 'PAUSED', effectiveStatus: 'PAUSED' }),
    ],
    ads: [
      { remoteId: '910001', name: 'Ring video', campaignId: '900001', adsetId: '920001', status: 'ACTIVE', effectiveStatus: 'ACTIVE' },
      { remoteId: '910002', name: 'Ring photo', campaignId: '900001', adsetId: '920001', status: 'ACTIVE', effectiveStatus: 'DISAPPROVED' },
    ],
    daily: [
      // Bridal: tired audience and falling clicks this week.
      ...days('900001', 0, 6, { impressions: 2000, reach: 500, clicks: 10, spendCents: 2500, frequency: 4.2, actions: [{ action_type: 'offsite_conversion.fb_pixel_purchase', value: 1 }] }),
      ...days('900001', 7, 13, { impressions: 2000, reach: 1500, clicks: 40, spendCents: 2500, frequency: 1.3, actions: [{ action_type: 'offsite_conversion.fb_pixel_purchase', value: 2 }] }),
      // Lead form: spends, no leads reported, and Meta gave no reach.
      ...days('900002', 0, 6, { impressions: 900, clicks: 9, spendCents: 1000, actions: [] }),
    ],
  });
  meta.set('7770003', { campaigns: [campaign('930001', 'Other shop sale')], ads: [], daily: days('930001', 0, 2, { impressions: 100, clicks: 1, spendCents: 300 }) });
});

after(async () => {
  setAdSyncGateway(null);
  setMetaLoginGateway(null);
  setAgentBrain(null);
  await wipe();
  await prisma.$disconnect();
});

describe('reading Meta answers', () => {
  test('missing numbers stay null (N/A), never 0', () => {
    const [d] = parseDailyInsights({ data: [{ campaign_id: '123456', date_start: '2026-12-01', impressions: '1500', spend: '12.34', actions: [{ action_type: 'lead', value: '3' }] }] });
    assert.equal(d.impressions, 1500);
    assert.equal(d.spendCents, 1234);
    assert.equal(d.clicks, null);
    assert.equal(d.reach, null);
    assert.equal(d.frequency, null);
    assert.deepEqual(d.actions, [{ action_type: 'lead', value: 3 }]);
    const s = summarise([{ day: new Date(), impressions: null, reach: null, clicks: null, spendCents: null, frequency: null, actions: [] }], 'OUTCOME_SALES');
    assert.equal(s.spendCents, null);
    assert.equal(s.ctr, null);
    assert.equal(s.results, null);
  });

  test('campaign rows without a real id are dropped; budgets are kept in minor units', () => {
    const list = parseCampaigns({ data: [{ id: 'abc', name: 'x' }, { id: '120000000001', name: 'Real', daily_budget: '5000' }, { id: '120000000001', name: 'Dup' }] });
    assert.equal(list.length, 1);
    assert.equal(list[0].dailyBudgetCents, 5000);
  });
});

describe('sync', () => {
  test('mirrors campaigns from Ads Manager and from this app, with ads and daily numbers', async () => {
    const r = await syncAdAccount(ids.gemsAds, 'MANUAL', 'owner', NOW);
    assert.equal(r.status, 'DONE', r.note);
    assert.equal(r.campaigns, 3);
    assert.equal(r.ads, 2);
    const rows = await prisma.adRemoteCampaign.findMany({ where: { adAccountId: ids.gemsAds }, orderBy: { remoteId: 'asc' } });
    assert.equal(rows.length, 3);
    assert.equal(rows[0].localCampaignId, null, 'made in Ads Manager');
    assert.ok(rows[2].localCampaignId, 'the draft made here is recognised');
    const account = await prisma.adAccount.findUniqueOrThrow({ where: { id: ids.gemsAds } });
    assert.equal(account.lastSyncAt?.toISOString(), NOW.toISOString());
  });

  test('syncing again does not duplicate rows, and campaigns gone from Meta are marked, not deleted', async () => {
    const before = await prisma.adRemoteDaily.count({ where: { adAccountId: ids.gemsAds } });
    const m = meta.get('7770001')!;
    const dropped = m.campaigns.pop()!;
    const r = await syncAdAccount(ids.gemsAds, 'SCHEDULE', 'system', NOW);
    assert.equal(r.status, 'DONE');
    assert.equal(await prisma.adRemoteDaily.count({ where: { adAccountId: ids.gemsAds } }), before);
    assert.equal(await prisma.adRemoteCampaign.count({ where: { adAccountId: ids.gemsAds } }), 3);
    const gone = await prisma.adRemoteCampaign.findFirstOrThrow({ where: { adAccountId: ids.gemsAds, remoteId: dropped.remoteId } });
    assert.ok(gone.goneAt);
    m.campaigns.push(dropped);
    await syncAdAccount(ids.gemsAds, 'SCHEDULE', 'system', NOW);
    assert.equal((await prisma.adRemoteCampaign.findFirstOrThrow({ where: { id: gone.id } })).goneAt, null);
  });

  test('a brand without its own Facebook login is skipped, and nothing is read for it', async () => {
    calls.length = 0;
    const r = await syncAdAccount(ids.kidsAds, 'SCHEDULE', 'system', NOW);
    assert.equal(r.status, 'SKIPPED');
    assert.match(r.note, /Connect Facebook/);
    assert.equal(calls.length, 0);
  });

  test('each account is read through its own brand only', async () => {
    calls.length = 0;
    await syncAdAccount(ids.otherAds, 'MANUAL', 'owner-b', NOW);
    assert.ok(calls.every((c) => c.includes('adsync-other:7770003')), calls.join(' '));
  });

  test('a failure never shows the provider’s raw error, and keeps earlier numbers', async () => {
    const before = await prisma.adRemoteDaily.count({ where: { adAccountId: ids.otherAds } });
    meta.get('7770003')!.fail = true;
    const r = await syncAdAccount(ids.otherAds, 'MANUAL', 'owner-b', new Date(NOW.getTime() + 1000));
    meta.get('7770003')!.fail = false;
    assert.equal(r.status, 'FAILED');
    assert.doesNotMatch(r.note, /token|abc123|raw provider/);
    assert.equal(await prisma.adRemoteDaily.count({ where: { adAccountId: ids.otherAds } }), before);
    const run = await prisma.adSyncRun.findFirstOrThrow({ where: { adAccountId: ids.otherAds, status: 'FAILED' } });
    assert.doesNotMatch(run.note ?? '', /token|abc123/);
  });

  test('Sync now: only for brands the person may see, and only by a person', async () => {
    await assert.rejects(() => syncBrandAdsNow(ownerB, ids.gems), AdAccessError);
    await assert.rejects(() => syncBrandAdsNow(kidsOnly, ids.gems), AdAccessError);
    await assert.rejects(() => syncBrandAdsNow({ ...owner, kind: 'AI', id: 'ai' }, ids.gems), AdAccessError);
    const results = await syncBrandAdsNow(owner, ids.gems);
    assert.equal(results.length, 1);
    assert.equal(results[0].status, 'DONE');
  });

  test('the hourly pass skips accounts synced within the hour', async () => {
    const results = await runAdSyncPass({ now: new Date(), minAgeMinutes: 50, budgetMs: 10_000 });
    assert.ok(!results.some((r) => r.adAccountId === ids.gemsAds), 'just synced');
  });
});

describe('what people see', () => {
  test('numbers per campaign with N/A where Meta gave none; no other business’s campaigns', async () => {
    const view = await runningAds(owner, { now: NOW });
    const names = view.flatMap((b) => b.accounts.flatMap((a) => a.campaigns.map((c) => c.name)));
    assert.ok(names.includes('Bridal sapphires'));
    assert.ok(!names.includes('Other shop sale'));
    const lead = view.flatMap((b) => b.accounts.flatMap((a) => a.campaigns)).find((c) => c.name === 'Lead form')!;
    assert.equal(lead.last7.reach, null);
    assert.equal(lead.last7.results, null);
    assert.equal(lead.last7.spendCents, 7000);
    const made = view.flatMap((b) => b.accounts.flatMap((a) => a.campaigns)).find((c) => c.name === 'Made here')!;
    assert.equal(made.madeHere, true);
  });

  test('a brand-only person sees only their brand; a page-supplied brand id is checked', async () => {
    const view = await runningAds(kidsOnly, { now: NOW });
    assert.deepEqual(view.map((b) => b.brandName), ['Kids']);
    await assert.rejects(() => runningAds(kidsOnly, { brandId: ids.gems }), AdAccessError);
    await assert.rejects(() => runningAds(owner, { brandId: ids.other }), AdAccessError);
  });

  test('someone without budget rights sees campaigns but not money', async () => {
    const view = await runningAds(viewer, { brandId: ids.gems, now: NOW });
    const c = view[0].accounts[0].campaigns.find((x) => x.name === 'Bridal sapphires')!;
    assert.equal(view[0].showMoney, false);
    assert.equal(c.last7.spendCents, null);
    assert.equal(c.dailyBudgetCents, null);
    assert.equal(c.last7.impressions, 14000);
  });
});

describe('performance coach', () => {
  test('the built-in checks find a tired audience, falling clicks, spend without leads and a rejected ad', async () => {
    const f = await brandFacts(ids.gems);
    assert.equal(f.hasPerformance, true);
    const titles = f.perfChecks.map((c) => c.title).join(' | ');
    assert.match(titles, /seeing "Bridal sapphires" a lot/);
    assert.match(titles, /Fewer people are clicking "Bridal sapphires"/);
    assert.match(titles, /"Lead form" spent money with no results/);
    assert.match(titles, /"Ring photo" was rejected/);
    for (const c of f.perfChecks) assert.ok(c.facts.every((id) => f.facts.some((x) => x.id === id)));
  });

  test('without AI, the coach saves the built-in checks as advice and changes nothing on Meta', async () => {
    const r = await runAdAgentNow(owner, ids.gems, 'PERFORMANCE');
    assert.equal(r.status, 'DONE');
    assert.ok(r.saved >= 4);
    const tips = await prisma.adInsight.findMany({ where: { brandId: ids.gems, agent: 'PERFORMANCE' } });
    assert.ok(tips.every((t) => t.kind === 'PERFORMANCE_TIP'));
  });

  test('the coach cites only real facts; an answer without facts is dropped', async () => {
    setAgentBrain(async () => ({
      text: JSON.stringify({ items: [{ title: 'Invented', body: 'Made-up ROAS of 9x.', priority: 'HIGH', facts: ['F999'] }, { title: 'Refresh creative', body: 'Frequency 4.2.', priority: 'HIGH', facts: ['F2'] }] }),
      model: 'fake',
      usage: { inputTokens: 1, outputTokens: 1, webSearches: 0, webFetches: 0 },
      toolEvidence: '',
    }) as never);
    const r = await runAdAgentNow(owner, ids.gems, 'PERFORMANCE');
    setAgentBrain(null);
    assert.equal(r.saved, 1);
    const fresh = await prisma.adInsight.findMany({ where: { brandId: ids.gems, agent: 'PERFORMANCE', status: 'NEW' } });
    assert.deepEqual(fresh.map((t) => t.title), ['Refresh creative']);
  });

  test('a brand with no synced numbers gets a clear message, and no run is counted', async () => {
    const before = await prisma.adAgentRun.count({ where: { brandId: ids.kids } });
    await assert.rejects(() => runAdAgentNow(owner, ids.kids, 'PERFORMANCE'), /no numbers from Meta/);
    assert.equal(await prisma.adAgentRun.count({ where: { brandId: ids.kids } }), before);
  });
});

describe('one ad account used by several brands', () => {
  const chats = 'onsite_conversion.messaging_conversation_started_7d';
  const EXT = '7770009';
  let shared = '';

  before(async () => {
    shared = (await prisma.adAccount.create({ data: { accountId: ids.acctA, brandId: ids.gems, platform: 'META', externalAccountId: EXT, name: 'Shared Ads', currency: 'USD', status: 'VERIFIED', createdBy: 'owner' } })).id;
    const row = { impressions: 3000, clicks: 40, spendCents: 200 };
    meta.set(EXT, {
      campaigns: [campaign('950001', 'BB Sales campaign 17/12'), campaign('950002', 'SB Sales campaign 20/12 – Copy'), campaign('950003', 'SB/BB Engagement campaign 24/11'), campaign('950004', 'WS Traffic campaign 17/12'), campaign('950005', 'SBX sale')],
      ads: [{ remoteId: '960002', name: 'Silver video', campaignId: '950002', adsetId: null, status: 'ACTIVE', effectiveStatus: 'ACTIVE' }],
      daily: [
        ...days('950001', 0, 2, { ...row, actions: [{ action_type: chats, value: 20 }, { action_type: 'omni_purchase', value: 1 }] }),
        ...days('950002', 0, 2, row),
        ...days('950004', 0, 2, row),
      ],
    });
  });

  const namesOf = async (actor: AdActor, brandId: string) =>
    (await runningAds(actor, { brandId, now: NOW }))[0]!.accounts.filter((a) => a.adAccountId === shared).flatMap((a) => a.campaigns.map((c) => `${c.name}${c.unsorted ? ' (not sorted)' : ''}`)).sort();

  test('without codes everything belongs to the home brand, as before', async () => {
    assert.equal((await syncAdAccount(shared, 'MANUAL', 'owner', NOW)).status, 'DONE');
    assert.equal((await namesOf(owner, ids.gems)).length, 5);
    assert.equal((await namesOf(owner, ids.kids)).length, 0);
  });

  test('codes split what is already here at once, and unclear names are marked, not guessed', async () => {
    assert.equal(await saveCampaignCodes(owner, shared, [{ code: 'bb', brandId: ids.gems }, { code: 'SB', brandId: ids.kids }, { code: '', brandId: '' }]), 2);
    const check = async () => {
      assert.deepEqual(await namesOf(owner, ids.kids), ['SB Sales campaign 20/12 – Copy']);
      assert.deepEqual(await namesOf(owner, ids.gems), ['BB Sales campaign 17/12', 'SB/BB Engagement campaign 24/11 (not sorted)', 'SBX sale (not sorted)', 'WS Traffic campaign 17/12 (not sorted)']);
    };
    await check();
    await syncAdAccount(shared, 'MANUAL', 'owner', NOW);
    await check();
    assert.equal(await prisma.adRemoteDaily.count({ where: { adAccountId: shared, brandId: ids.kids } }), 3);
    assert.equal(await prisma.adRemoteDaily.count({ where: { adAccountId: shared } }), 9);
  });

  test('a person with one brand sees only that brand\'s campaigns, ads and numbers', async () => {
    assert.deepEqual(await namesOf(kidsOnly, ids.kids), ['SB Sales campaign 20/12 – Copy']);
    const [view] = await runningAds(kidsOnly, { now: NOW });
    const mine = view!.accounts.find((a) => a.adAccountId === shared)!.campaigns[0]!;
    assert.equal(mine.last7.spendCents === null || mine.last7.spendCents === 600, true);
    assert.deepEqual(mine.ads.map((a) => a.name), ['Silver video']);
    assert.equal(view!.loginConnected, true);
    await assert.rejects(runningAds(kidsOnly, { brandId: ids.gems }), AdAccessError);
  });

  test('the ad helpers get each brand\'s own campaigns and never an unsorted one', async () => {
    const text = async (id: string) => (await brandFacts(id)).facts.map((f) => f.text).join('\n');
    const kids = await text(ids.kids);
    const gems = await text(ids.gems);
    assert.match(kids, /SB Sales campaign/);
    assert.doesNotMatch(kids, /BB Sales campaign/);
    assert.match(gems, /BB Sales campaign/);
    assert.doesNotMatch(gems, /SB Sales campaign|WS Traffic|SB\/BB/);
  });

  test('a sales campaign that sells in chat is counted in chats', async () => {
    const [view] = await runningAds(owner, { brandId: ids.gems, now: NOW });
    const bb = view!.accounts.find((a) => a.adAccountId === shared)!.campaigns.find((c) => c.name.startsWith('BB'))!;
    assert.equal(bb.last7.resultLabel, 'conversations');
    assert.equal(bb.last7.results, 60);
    assert.equal(bb.last7.costPerResultCents, 10);
    const shop = summarise([{ day: NOW, impressions: 1, reach: 1, clicks: 1, spendCents: 1, frequency: 1, actions: [{ action_type: 'purchase', value: 4 }, { action_type: chats, value: 6 }] }], 'OUTCOME_SALES');
    assert.equal(shop.resultLabel, 'purchases');
  });

  test('codes are refused for a brand of another business, for people who may not manage it, and when unclear', async () => {
    await assert.rejects(saveCampaignCodes(owner, shared, [{ code: 'XX', brandId: ids.other }]), AdAccessError);
    await assert.rejects(saveCampaignCodes(ownerB, shared, []), AdAccessError);
    await assert.rejects(saveCampaignCodes(viewer, shared, []), AdAccessError);
    await assert.rejects(saveCampaignCodes(kidsOnly, shared, []), AdAccessError);
    await assert.rejects(saveCampaignCodes(owner, shared, [{ code: 'BB', brandId: ids.gems }, { code: 'bb', brandId: ids.kids }]), AdRuleError);
    await assert.rejects(saveCampaignCodes(owner, shared, [{ code: 'SB/BB', brandId: ids.gems }]), AdRuleError);
    assert.deepEqual(await namesOf(owner, ids.kids), ['SB Sales campaign 20/12 – Copy']);
  });

  test('taking the codes away puts everything back with the home brand', async () => {
    await saveCampaignCodes(owner, shared, []);
    assert.equal((await namesOf(owner, ids.gems)).length, 5);
    assert.equal((await namesOf(owner, ids.kids)).length, 0);
  });
});
