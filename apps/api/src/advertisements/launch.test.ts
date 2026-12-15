/**
 * Tests for creating approved campaigns on Meta, paused. LOCAL test database
 * only. Meta is a fake that sits behind the same allowlist as the real one,
 * so every request here is one the real one would also accept; nothing is
 * sent to Facebook and no money can be spent.
 *
 *   DATABASE_URL=postgresql://postgres@localhost:5433/baza_ads_test \
 *   DIRECT_URL=$DATABASE_URL npm run test:ad-launch -w @baza/api
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { prisma } from '../prisma/client.js';
import { AdAccessError, AdRuleError, type AdActor } from './access.js';
import { archiveCampaign, createCampaign, updateCampaign } from './campaigns.service.js';
import { createCreative, updateCreative } from './creatives.service.js';
import { setLaunchMediaFetcher } from './launch-media.js';
import { getLaunch, launchCampaign } from './launch.service.js';
import { checkGraphRequest, MetaGraphError, setMetaGraphGateway, type GraphRequest, type MetaGraphGateway } from './meta-graph.js';
import { periodOf } from './platforms.js';

const url = process.env.DATABASE_URL ?? '';
if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) {
  throw new Error('These tests write ad tables: DATABASE_URL must point at a local test database.');
}
delete process.env.META_ADS_ACCESS_TOKEN;
delete process.env.COMPOSIO_API_KEY; // the real Meta and Drive connections must never be used from here

type Obj = Record<string, unknown> & { id: string; kind: string };

/** A pretend Meta ad account. Records every request; can refuse or "lose" one answer. */
class FakeMeta implements MetaGraphGateway {
  calls: GraphRequest[] = [];
  objects: Obj[] = [];
  connected = true;
  videoStatus = 'ready';
  readbackOverride: Record<string, unknown> | null = null;
  trouble: { when: (r: GraphRequest) => boolean; mode: 'refuse' | 'lose' } | null = null;
  private n = 120_200_000_000_000;

  reset() {
    this.calls = [];
    this.objects = [];
    this.connected = true;
    this.videoStatus = 'ready';
    this.readbackOverride = null;
    this.trouble = null;
  }
  isConfigured() {
    return true;
  }
  async isConnected() {
    return this.connected;
  }
  posts(edge: string) {
    return this.calls.filter((c) => c.method === 'POST' && c.path.endsWith(`/${edge}`));
  }
  async request(_brand: { id: string; slug: string }, req: GraphRequest): Promise<Record<string, unknown>> {
    this.calls.push(req);
    const trouble = this.trouble && this.trouble.when(req) ? this.trouble : null;
    if (trouble) this.trouble = null;
    if (trouble?.mode === 'refuse') throw new MetaGraphError('Meta said: Invalid parameter.');
    const answer = this.answer(req);
    if (trouble?.mode === 'lose') throw new MetaGraphError('Facebook could not be reached just now. Nothing more was sent; try again in a minute.');
    return answer;
  }
  private answer(req: GraphRequest): Record<string, unknown> {
    const edge = req.path.split('/')[1];
    if (req.method === 'POST') {
      const body = req.body ?? {};
      if (edge === 'adimages') return { images: { [String(body.name)]: { hash: 'img-hash-1', url: 'https://fb.test/i.jpg' } } };
      const id = String(this.n++);
      const kind = edge === 'advideos' ? 'video' : edge === 'adcreatives' ? 'creative' : edge.replace(/s$/, '');
      this.objects.push({ ...body, id, kind });
      return { id };
    }
    if (req.path.startsWith('act_')) {
      const filter = JSON.parse(String(req.query?.filtering ?? '[]')) as { value: string }[];
      const kind = edge.replace(/s$/, '');
      const rows = this.objects.filter((o) => o.kind === kind && filter.every((f) => String(o.name).includes(f.value)));
      return { data: rows.map((o) => ({ id: o.id, name: o.name, campaign_id: o.campaign_id, adset_id: o.adset_id })) };
    }
    if (req.path.endsWith('/thumbnails')) return { data: [{ uri: 'https://fb.test/thumb.jpg', is_preferred: true }] };
    const obj = this.objects.find((o) => o.id === req.path);
    if (!obj) throw new MetaGraphError('Meta said: Unsupported get request.');
    if (obj.kind === 'video') return { id: obj.id, status: { video_status: this.videoStatus } };
    return { id: obj.id, status: obj.status, lifetime_budget: obj.lifetime_budget !== undefined ? String(obj.lifetime_budget) : undefined, ...(obj.kind === 'adset' ? this.readbackOverride ?? {} : {}) };
  }
}

const meta = new FakeMeta();
const ids = { acctA: '', acctB: '', gems: '', other: '', adAccount: '', image: '', video: '', otherAsset: '' };
let owner: AdActor;
let approver: AdActor;
let analyst: AdActor;
let ai: AdActor;
let ownerB: AdActor;

async function wipe() {
  const accts = await prisma.account.findMany({ where: { email: { endsWith: '@launch-test.local' } }, select: { id: true } });
  const acctIds = accts.map((a) => a.id);
  const brandIds = (await prisma.brand.findMany({ where: { accountId: { in: acctIds } }, select: { id: true } })).map((b) => b.id);
  await prisma.adLaunch.deleteMany({ where: { brandId: { in: brandIds } } });
  await prisma.adApprovalRequest.deleteMany({ where: { accountId: { in: acctIds } } });
  await prisma.adBudget.deleteMany({ where: { accountId: { in: acctIds } } });
  await prisma.adCampaign.deleteMany({ where: { brandId: { in: brandIds } } });
  await prisma.adCreative.deleteMany({ where: { brandId: { in: brandIds } } });
  await prisma.adAssetRef.deleteMany({ where: { brandId: { in: brandIds } } });
  await prisma.adAccount.deleteMany({ where: { accountId: { in: acctIds } } });
  await prisma.adAuditLog.deleteMany({ where: { brandId: { in: brandIds } } });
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

const DAY = 86_400_000;
let made = 0;

/** A campaign as it is after someone else approved it. */
async function approved(over: { objective?: string; cta?: string; link?: string | null; asset?: string; total?: number } = {}) {
  made += 1;
  const creative = await createCreative(owner, ids.gems, {
    platform: 'META',
    name: `Ring ad ${made}`,
    assetRefId: over.asset ?? ids.image,
    primaryText: 'Hand-set blue sapphires.',
    headline: 'Blue sapphire ring',
    description: 'Made in Colombo',
    callToAction: over.cta ?? 'SHOP_NOW',
    destinationUrl: over.link === undefined ? 'https://gems.test/rings' : over.link ?? undefined,
    utm: { utm_source: 'meta', utm_campaign: 'rings' },
  });
  const start = new Date(Date.now() + DAY);
  const total = over.total ?? 1000;
  const c = await createCampaign(owner, ids.gems, {
    adAccountId: ids.adAccount,
    name: `Rings ${made}`,
    objective: over.objective ?? 'TRAFFIC',
    creativeId: creative.id,
    audience: { countries: ['LK', 'GB'], ageMin: 25 },
    placements: [],
    dailyBudgetCents: 500,
    totalBudgetCents: total,
    startAt: start,
    endAt: new Date(start.getTime() + 2 * DAY - 1000),
  });
  await prisma.adCampaign.update({ where: { id: c.id }, data: { status: 'APPROVED', approvedHash: c.configHash, approvedVersion: c.configVersion } });
  return c.id;
}

before(async () => {
  await wipe();
  const a = await prisma.account.create({ data: { name: 'Launch House', email: 'house@launch-test.local', passwordHash: 'not-a-real-hash' } });
  const b = await prisma.account.create({ data: { name: 'Launch Other', email: 'other@launch-test.local', passwordHash: 'not-a-real-hash' } });
  ids.acctA = a.id;
  ids.acctB = b.id;
  ids.gems = (await prisma.brand.create({ data: { accountId: a.id, slug: 'launch-gems', name: 'Launch Gems', niche: 'sapphires', enabledPlatforms: '[]' } })).id;
  ids.other = (await prisma.brand.create({ data: { accountId: b.id, slug: 'launch-other', name: 'Other Shoes', niche: 'shoes', enabledPlatforms: '[]' } })).id;
  ids.adAccount = (
    await prisma.adAccount.create({
      data: { accountId: a.id, brandId: ids.gems, platform: 'META', externalAccountId: '7770001', name: 'Gems Ads', currency: 'USD', status: 'VERIFIED', isPrimary: true, pageId: '1000001', createdBy: 'owner' },
    })
  ).id;
  ids.image = (
    await prisma.adAssetRef.create({ data: { brandId: ids.gems, sourceType: 'MEDIA_LIBRARY', sourceRef: 'item-1', sourceUrl: 'https://files.test/ring.jpg', mediaType: 'IMAGE', name: 'Blue ring', createdBy: 'owner' } })
  ).id;
  ids.video = (
    await prisma.adAssetRef.create({ data: { brandId: ids.gems, sourceType: 'MEDIA_LIBRARY', sourceRef: 'item-2', sourceUrl: 'https://files.test/ring.mp4', mediaType: 'VIDEO', name: 'Ring reel', createdBy: 'owner' } })
  ).id;
  ids.otherAsset = (
    await prisma.adAssetRef.create({ data: { brandId: ids.other, sourceType: 'MEDIA_LIBRARY', sourceRef: 'item-9', sourceUrl: 'https://files.test/shoe.jpg', mediaType: 'IMAGE', name: 'Shoe', createdBy: 'owner-b' } })
  ).id;
  // Plenty of approved Meta budget for this month and next (the start date may fall in either).
  const now = new Date();
  for (const period of new Set([periodOf(now), periodOf(new Date(now.getTime() + 3 * DAY))])) {
    await prisma.adBudget.create({
      data: { accountId: a.id, brandId: ids.gems, platform: 'META', period, currency: 'USD', scopeKey: `PLATFORM|${ids.gems}|META|${period}`, requestedCents: 1_000_000, approvedCents: 1_000_000, approvedBy: 'finance', createdBy: 'owner' },
    });
  }
  owner = { accountId: a.id, id: 'owner', kind: 'USER', role: 'SUPER_ADMIN', brandIds: 'ALL' };
  approver = { accountId: a.id, id: 'approver', kind: 'USER', role: 'CAMPAIGN_APPROVER', brandIds: 'ALL' };
  analyst = { accountId: a.id, id: 'analyst', kind: 'USER', role: 'ADVERTISING_ANALYST', brandIds: 'ALL' };
  ai = { accountId: a.id, id: 'agent', kind: 'AI', role: 'SUPER_ADMIN', brandIds: 'ALL' };
  ownerB = { accountId: b.id, id: 'owner-b', kind: 'USER', role: 'SUPER_ADMIN', brandIds: 'ALL' };

  setMetaGraphGateway(meta);
  setLaunchMediaFetcher({
    driveDownloadUrl: async () => null,
    fetchBytes: async (u: string) => (u.startsWith('https://files.test/') ? Buffer.from('fake-jpeg-bytes') : null),
  });
});

beforeEach(() => meta.reset());

after(async () => {
  setMetaGraphGateway(null);
  setLaunchMediaFetcher(null);
  await wipe();
  await prisma.$disconnect();
});

describe('What is refused before anything is sent', () => {
  test('people without the right, AI agents and other businesses are refused', async () => {
    const id = await approved();
    await rejects(() => launchCampaign(ai, id), AdAccessError);
    await rejects(() => launchCampaign(analyst, id), AdAccessError);
    await rejects(() => launchCampaign(ownerB, id), AdAccessError);
    assert.equal(meta.calls.length, 0);
    assert.equal(await prisma.adLaunch.count({ where: { campaignId: id } }), 0);
  });

  test('only an approved, unchanged campaign; and things Meta cannot take from here are named', async () => {
    const draft = await approved();
    await prisma.adCampaign.update({ where: { id: draft }, data: { status: 'DRAFT', approvedHash: null } });
    await rejects(() => launchCampaign(approver, draft), AdRuleError, /Only an approved campaign/);

    const tampered = await approved();
    await prisma.adCampaign.update({ where: { id: tampered }, data: { totalBudgetCents: 99_000 } });
    await rejects(() => launchCampaign(approver, tampered), AdRuleError, /approval does not match/);

    await rejects(async () => launchCampaign(approver, await approved({ objective: 'SALES' })), AdRuleError, /Meta pixel/);
    await rejects(async () => launchCampaign(approver, await approved({ cta: 'WHATSAPP_MESSAGE', objective: 'AWARENESS' })), AdRuleError, /Message buttons/);
    await rejects(async () => launchCampaign(approver, await approved({ link: null, objective: 'AWARENESS' })), AdRuleError, /website link/);

    meta.connected = false;
    await rejects(async () => launchCampaign(approver, await approved()), AdRuleError, /Sign in with Facebook/);
    assert.equal(meta.calls.length, 0, 'nothing reached Meta');
    assert.equal(await prisma.adLaunch.count({ where: { brandId: ids.gems } }), 0);
  });

  test('a warning about it is shown before approval, too', async () => {
    const { checkCampaign } = await import('./campaigns.service.js');
    const issues = await checkCampaign(owner, await approved({ objective: 'LEADS' }));
    assert.ok(issues.some((i) => i.severity === 'warning' && /Cannot be created on Meta from here yet/.test(i.message)));
  });
});

describe('Creating it on Meta, paused', () => {
  test('a photo ad: campaign, ad set, photo, creative and ad, all paused, budget capped at the approved total', async () => {
    const id = await approved({ total: 1500 });
    const view = await launchCampaign(approver, id);
    assert.equal(view.status, 'DONE', view.note ?? '');
    assert.ok(view.steps.every((s) => s.done));

    // Every create that can have a status was sent PAUSED; nothing else changes status.
    for (const c of meta.calls.filter((c) => c.method === 'POST' && /\/(campaigns|adsets|ads)$/.test(c.path))) assert.equal(c.body?.status, 'PAUSED', c.path);
    assert.ok(meta.calls.every((c) => c.path.startsWith('act_7770001/') || /^\d+(\/thumbnails)?$/.test(c.path)), 'only this ad account and what it made');
    const adSet = meta.posts('adsets')[0].body!;
    assert.equal(adSet.lifetime_budget, 1500, 'the approved total is the most Meta may spend');
    assert.equal(adSet.daily_budget, undefined);
    assert.deepEqual((adSet.targeting as { geo_locations: { countries: string[] } }).geo_locations.countries, ['LK', 'GB']);
    assert.equal((adSet.targeting as { age_min: number }).age_min, 25);
    assert.equal(adSet.optimization_goal, 'LINK_CLICKS');
    assert.equal(meta.posts('campaigns')[0].body!.objective, 'OUTCOME_TRAFFIC');
    const creative = meta.posts('adcreatives')[0].body!.object_story_spec as { page_id: string; link_data: Record<string, unknown> };
    assert.equal(creative.page_id, '1000001');
    assert.equal(creative.link_data.image_hash, 'img-hash-1');
    assert.equal(creative.link_data.name, 'Blue sapphire ring');
    assert.match(String(creative.link_data.link), /^https:\/\/gems\.test\/rings\?utm_source=meta&utm_campaign=rings$/);
    assert.deepEqual(creative.link_data.call_to_action, { type: 'SHOP_NOW', value: { link: creative.link_data.link } });

    const row = await prisma.adCampaign.findUniqueOrThrow({ where: { id } });
    assert.equal(row.status, 'PAUSED');
    assert.equal(row.remoteCampaignId, view.remoteCampaignId);
    assert.match(view.adsManagerUrl!, /act=7770001&selected_campaign_ids=\d+/);
    const actions = (await prisma.adAuditLog.findMany({ where: { entityId: id }, orderBy: { createdAt: 'asc' } })).map((a) => a.action);
    assert.ok(actions.includes('campaign.launch_started') && actions.includes('campaign.created_remote_paused'));

    // Pressing it again does nothing more.
    const calls = meta.calls.length;
    assert.equal((await launchCampaign(approver, id)).status, 'DONE');
    assert.equal(meta.calls.length, calls);
    // And it can no longer be changed or archived here.
    await rejects(() => updateCampaign(owner, id, { name: 'changed' }), AdRuleError, /exists on the platform/);
    await rejects(() => archiveCampaign(owner, id), AdRuleError);
  });

  test('a lost answer is found again by its tag, never made twice', async () => {
    const id = await approved();
    meta.trouble = { when: (r) => r.method === 'POST' && r.path.endsWith('/adsets'), mode: 'lose' };
    const first = await launchCampaign(approver, id);
    assert.equal(first.status, 'FAILED');
    assert.equal(first.step, 'AD_SET');
    assert.match(first.note!, /could not be reached/);
    assert.equal(meta.objects.filter((o) => o.kind === 'adset').length, 1, 'Meta did make it, but we never heard');
    // Editing is already locked: the launch has started.
    await rejects(() => updateCampaign(owner, id, { name: 'changed' }), AdRuleError, /being created|exists on the platform/);
    const creativeId = (await prisma.adCampaign.findUniqueOrThrow({ where: { id } })).creativeId!;
    await rejects(() => updateCreative(owner, creativeId, { headline: 'new' }), AdRuleError);

    const second = await launchCampaign(approver, id);
    assert.equal(second.status, 'DONE', second.note ?? '');
    assert.equal(meta.objects.filter((o) => o.kind === 'adset').length, 1, 'still one ad set');
    assert.equal(meta.posts('campaigns').length, 1, 'still one campaign');
    assert.equal(second.attempts, 2);
  });

  test("Meta's refusal is shown in its own words; trying again carries on from that step", async () => {
    const id = await approved();
    meta.trouble = { when: (r) => r.method === 'POST' && r.path.endsWith('/adcreatives'), mode: 'refuse' };
    const first = await launchCampaign(approver, id);
    assert.equal(first.status, 'FAILED');
    assert.equal(first.step, 'CREATIVE');
    assert.match(first.note!, /^Meta said: Invalid parameter/);
    assert.equal((await prisma.adCampaign.findUniqueOrThrow({ where: { id } })).status, 'APPROVED', 'not marked as made');
    const second = await launchCampaign(approver, id);
    assert.equal(second.status, 'DONE');
    assert.equal(meta.posts('campaigns').length, 1);
    assert.equal(meta.posts('adsets').length, 1);
    assert.equal(meta.posts('ads').length, 1);
  });

  test('a video waits while Meta processes it, then Continue finishes it with the video and its cover', async () => {
    const id = await approved({ asset: ids.video, objective: 'AWARENESS' });
    meta.videoStatus = 'processing';
    const first = await launchCampaign(approver, id);
    assert.equal(first.status, 'WAITING_MEDIA');
    assert.match(first.note!, /Press Continue/);
    assert.equal(meta.posts('advideos')[0].body!.file_url, 'https://files.test/ring.mp4');
    assert.equal(meta.posts('adcreatives').length, 0);
    meta.videoStatus = 'ready';
    const second = await launchCampaign(approver, id);
    assert.equal(second.status, 'DONE', second.note ?? '');
    assert.equal(meta.posts('advideos').length, 1, 'the video was sent once');
    const spec = meta.posts('adcreatives')[0].body!.object_story_spec as { video_data: Record<string, unknown> };
    assert.equal(spec.video_data.image_url, 'https://fb.test/thumb.jpg');
    assert.equal(spec.video_data.title, 'Blue sapphire ring');
    assert.equal(meta.posts('adsets')[0].body!.optimization_goal, 'REACH');
  });

  test('if Meta shows a different budget afterwards, it says to look before turning anything on', async () => {
    const id = await approved();
    meta.readbackOverride = { lifetime_budget: '999999' };
    const view = await launchCampaign(approver, id);
    assert.equal(view.status, 'CHECK_NEEDED');
    assert.match(view.note!, /budget is not the approved total/);
    assert.notEqual((await prisma.adCampaign.findUniqueOrThrow({ where: { id } })).status, 'PAUSED');
  });

  test('one run at a time', async () => {
    const id = await approved();
    meta.trouble = { when: (r) => r.method === 'POST' && r.path.endsWith('/ads'), mode: 'refuse' };
    await launchCampaign(approver, id);
    await prisma.adLaunch.update({ where: { campaignId: id }, data: { lockedUntil: new Date(Date.now() + 60_000) } });
    await rejects(() => launchCampaign(owner, id), AdRuleError, /being created right now/);
    await prisma.adLaunch.update({ where: { campaignId: id }, data: { lockedUntil: new Date(Date.now() - 1000) } });
    assert.equal((await launchCampaign(owner, id)).status, 'DONE');
    assert.equal((await getLaunch(owner, id))?.status, 'DONE');
    await rejects(() => getLaunch(ownerB, id), AdAccessError);
  });

  test("another brand's file is never used", async () => {
    const id = await approved();
    const creativeId = (await prisma.adCampaign.findUniqueOrThrow({ where: { id } })).creativeId!;
    await prisma.adCreative.update({ where: { id: creativeId }, data: { assetRefId: ids.otherAsset } });
    // The swap changed the fingerprint, so the approval no longer matches: refused before anything is sent.
    await rejects(() => launchCampaign(approver, id), AdRuleError, /approval does not match/);
    assert.equal(meta.calls.length, 0);
  });
});

describe('The allowlist every request passes', () => {
  const ok = (r: GraphRequest) => assert.doesNotThrow(() => checkGraphRequest(r));
  const no = (r: GraphRequest) => assert.throws(() => checkGraphRequest(r), MetaGraphError);

  test('creates only paused, reads only what it needs, never changes or deletes', () => {
    ok({ method: 'POST', path: 'act_7770001/campaigns', body: { status: 'PAUSED' } });
    ok({ method: 'POST', path: 'act_7770001/adimages', body: { bytes: 'x' } });
    ok({ method: 'GET', path: '120200000000001', query: { fields: 'status' } });
    no({ method: 'POST', path: 'act_7770001/campaigns', body: { status: 'ACTIVE' } });
    no({ method: 'POST', path: 'act_7770001/ads', body: {} });
    no({ method: 'POST', path: 'act_7770001/adsets', body: { status: 'PAUSED', configured_status: 'ACTIVE' } });
    no({ method: 'POST', path: '120200000000001', body: { status: 'PAUSED' } }); // an update to something that exists
    no({ method: 'POST', path: '120200000000001', body: { daily_budget: 100000 } });
    no({ method: 'POST', path: 'act_7770001/adcreatives', body: { status: 'ACTIVE' } });
    no({ method: 'DELETE' as 'GET', path: '120200000000001' });
    no({ method: 'GET', path: 'act_7770001' });
    no({ method: 'GET', path: 'me/adaccounts' });
    no({ method: 'POST', path: 'act_7770001/customaudiences', body: {} });
    no({ method: 'GET', path: '120200000000001', body: { x: 1 } });
  });
});
