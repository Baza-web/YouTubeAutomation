/**
 * Tests for the advertisement agents. LOCAL test database only, and Claude
 * is replaced by a fake that records what it was asked, so no paid call
 * is made and no web page is fetched.
 *
 *   DATABASE_URL=postgresql://postgres@localhost:5433/baza_ads_test \
 *   DIRECT_URL=$DATABASE_URL npm run test:ad-agents -w @baza/api
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { prisma } from '../../prisma/client.js';
import type { ClaudeAnswer } from '../../common/ai/claude.js';
import { AdAccessError, AdRuleError, type AdActor } from '../access.js';
import {
  agentOverview,
  brandAgentBoard,
  campaignIdea,
  decideInsight,
  markIdeaUsed,
  runAdAgentNow,
  runAdAgentPass,
  setAgentBrain,
  setAgentBrandSettings,
} from './ad-agents.service.js';
import type { AgentRequest } from './agent-specs.js';

const url = process.env.DATABASE_URL ?? '';
if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) {
  throw new Error('These tests write agent tables: DATABASE_URL must point at a local test database.');
}
delete process.env.ANTHROPIC_API_KEY; // the real brain must never be reached from here

const ids = { acctA: '', acctB: '', brandA1: '', brandA2: '', brandB1: '', assetA1: '', accountA1: '' };
let owner: AdActor;
let ownerB: AdActor;
let viewer: AdActor;
let ai: AdActor;

/** What the fake Claude was asked, newest last. */
const asked: AgentRequest[] = [];
let reply: (req: AgentRequest) => ClaudeAnswer | null = () => null;

function answer(json: unknown, toolEvidence = ''): ClaudeAnswer {
  return { text: JSON.stringify(json), model: 'claude-opus-5-5', usage: { inputTokens: 20_000, outputTokens: 2_000, webSearches: 3, webFetches: 0 }, toolEvidence };
}

async function wipe() {
  await prisma.adInsight.deleteMany();
  await prisma.adAgentRun.deleteMany();
  await prisma.adAgentBrand.deleteMany();
  const accts = await prisma.account.findMany({ where: { email: { endsWith: '@agents-test.local' } }, select: { id: true } });
  const acctIds = accts.map((a) => a.id);
  const brands = await prisma.brand.findMany({ where: { accountId: { in: acctIds } }, select: { id: true } });
  const brandIds = brands.map((b) => b.id);
  await prisma.adLead.deleteMany({ where: { brandId: { in: brandIds } } });
  await prisma.adAssetRef.deleteMany({ where: { brandId: { in: brandIds } } });
  await prisma.adCampaign.deleteMany({ where: { brandId: { in: brandIds } } });
  await prisma.adAccount.deleteMany({ where: { accountId: { in: acctIds } } });
  await prisma.adAuditLog.deleteMany({ where: { OR: [{ brandId: { in: brandIds } }, { actor: 'ai:ad-agents' }] } });
  await prisma.moodboard.deleteMany({ where: { brandId: { in: brandIds } } });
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

before(async () => {
  await wipe();
  const a = await prisma.account.create({ data: { name: 'Agents House', email: 'house@agents-test.local', passwordHash: 'not-a-real-hash' } });
  const b = await prisma.account.create({ data: { name: 'Agents Other', email: 'other@agents-test.local', passwordHash: 'not-a-real-hash' } });
  ids.acctA = a.id;
  ids.acctB = b.id;
  ids.brandA1 = (await prisma.brand.create({ data: { accountId: a.id, slug: 'agents-test-gems', name: 'Gem Test', niche: 'Ceylon sapphire jewellery', enabledPlatforms: '["INSTAGRAM","FACEBOOK"]' } })).id;
  ids.brandA2 = (await prisma.brand.create({ data: { accountId: a.id, slug: 'agents-test-kids', name: 'Kids Test', niche: 'nursery rhymes', audience: 'MADE_FOR_KIDS', enabledPlatforms: '["YOUTUBE"]' } })).id;
  ids.brandB1 = (await prisma.brand.create({ data: { accountId: b.id, slug: 'agents-test-other', name: 'Other Shop', niche: 'shoes', enabledPlatforms: '["INSTAGRAM"]' } })).id;
  await prisma.moodboard.create({ data: { brandId: ids.brandA1, competitorLinks: JSON.stringify(['https://rival-gems.example/']), contentPillars: '["sapphires"]' } });
  ids.accountA1 = (
    await prisma.adAccount.create({ data: { accountId: a.id, brandId: ids.brandA1, platform: 'META', externalAccountId: '111', name: 'Gem Ads', currency: 'USD', createdBy: 'owner' } })
  ).id;
  await prisma.adAccount.create({ data: { accountId: a.id, platform: 'META', externalAccountId: '222', name: 'Unclaimed Ads', currency: 'USD', pageId: '9', createdBy: 'owner' } });
  ids.assetA1 = (
    await prisma.adAssetRef.create({ data: { brandId: ids.brandA1, sourceType: 'GOOGLE_DRIVE', sourceRef: 'file1', mediaType: 'VIDEO', name: 'sapphire-ring.mp4', createdBy: 'owner' } })
  ).id;
  await prisma.adLead.create({ data: { brandId: ids.brandA1, sourcePlatform: 'MANUAL', name: 'Nimal Secret', phone: '+94770000001', email: 'nimal@private.example', dedupeKey: 'k1' } });

  owner = { accountId: a.id, id: 'owner', kind: 'USER', role: 'SUPER_ADMIN', brandIds: 'ALL' };
  ownerB = { accountId: b.id, id: 'owner-b', kind: 'USER', role: 'SUPER_ADMIN', brandIds: 'ALL' };
  viewer = { accountId: a.id, id: 'viewer', kind: 'USER', role: 'ADVERTISING_ANALYST', brandIds: 'ALL' };
  ai = { accountId: a.id, id: 'some-ai', kind: 'AI', role: 'SUPER_ADMIN', brandIds: 'ALL' };

  setAgentBrain(async (req) => {
    asked.push(req);
    return reply(req);
  });
});

beforeEach(async () => {
  delete process.env.AD_AGENT_DAILY_RUNS;
  await prisma.adAgentRun.deleteMany({ where: { status: 'RUNNING' } });
});

after(async () => {
  setAgentBrain(null);
  await wipe();
  await prisma.$disconnect();
});

describe('Advertisement agents', () => {
  test('account reviewer keeps only advice that names real facts, and sends no customer details', async () => {
    reply = (req) => {
      // Cite the fact about the brand's own ad account, whatever number it got.
      const accountFact = /^(F\d+)\. Ad account "Gem Ads"/m.exec(req.user)![1]!;
      return answer({
        items: [
          { title: 'Set the Facebook Page', body: 'Meta ads need a Page.', priority: 'HIGH', facts: [accountFact, 'F99'] },
          { title: 'Made-up advice', body: 'Your CPM is $3.10, lower it.', priority: 'HIGH', facts: [] },
          { title: 'Also made up', body: 'Points at nothing real.', facts: ['F404'] },
        ],
      });
    };
    const res = await runAdAgentNow(owner, ids.brandA1, 'ACCOUNT_REVIEW');
    assert.equal(res.status, 'DONE');
    assert.equal(res.saved, 1);
    const req = asked.at(-1)!;
    assert.ok(!req.tools, 'the reviewer does not search the web');
    for (const secret of ['Nimal Secret', '+94770000001', 'nimal@private.example']) assert.ok(!req.user.includes(secret), `customer data leaked: ${secret}`);
    assert.match(req.user, /Unclaimed Ads/, 'unassigned accounts of the same business are offered as facts');
    assert.match(req.user, /N\/A/, 'missing numbers are N/A, not zero');
    const board = await brandAgentBoard(owner, ids.brandA1);
    const items = board.find((b) => b.agent === 'ACCOUNT_REVIEW')!.insights;
    assert.equal(items.length, 1);
    assert.equal(items[0]!.title, 'Set the Facebook Page');
    const sources = items[0]!.sources as Array<{ ref?: { type: string; id: string } }>;
    assert.equal(sources.length, 1, 'the unknown fact id was dropped');
    assert.deepEqual(sources[0]!.ref, { type: 'account', id: ids.accountA1 });
  });

  test('without any AI the reviewer still lists the gaps the app found itself', async () => {
    reply = () => null;
    const res = await runAdAgentNow(owner, ids.brandA2, 'ACCOUNT_REVIEW');
    assert.equal(res.status, 'DONE');
    const items = (await brandAgentBoard(owner, ids.brandA2)).find((b) => b.agent === 'ACCOUNT_REVIEW')!.insights;
    assert.ok(items.some((i) => i.title === 'Give this brand an ad account' && i.priority === 'HIGH'));
    const run = await prisma.adAgentRun.findUniqueOrThrow({ where: { id: res.runId } });
    assert.equal(run.costCents, 0);
    assert.equal(run.model, null);
  });

  test('research keeps only links the search really returned (or the owner gave)', async () => {
    const seen = JSON.stringify({ type: 'web_search_tool_result', content: [{ type: 'web_search_result', url: 'https://www.facebook.com/business/help/real-page', title: 'Real' }] });
    reply = () =>
      answer(
        {
          items: [
            { title: 'Use Reels', body: 'Short vertical video works.', priority: 'HIGH', sources: ['https://www.facebook.com/business/help/real-page/'] },
            { title: 'Invented', body: 'Cites a page never seen.', sources: ['https://made-up.example/study'] },
            { title: 'Uncited', body: 'No source at all.' },
            { title: 'Bad scheme', body: 'javascript link', sources: ['javascript:alert(1)'] },
          ],
        },
        seen,
      );
    const res = await runAdAgentNow(owner, ids.brandA1, 'BEST_PRACTICES');
    assert.equal(res.saved, 1);
    const req = asked.at(-1)!;
    assert.equal((req.tools?.[0] as { type: string }).type, 'web_search_20260318');
    const run = await prisma.adAgentRun.findUniqueOrThrow({ where: { id: res.runId } });
    assert.equal(run.webSearches, 3);
    assert.ok(run.costCents > 0, 'the run records an estimated cost');

    reply = () => answer({ items: [{ name: 'Rival Gems', url: 'https://rival-gems.example/', title: 'Strong offers', body: 'They run discounts.', opportunity: 'Lead with certification.', sources: ['https://rival-gems.example/'] }] });
    const comp = await runAdAgentNow(owner, ids.brandA1, 'COMPETITORS');
    assert.equal(comp.saved, 1, "the owner's own competitor link counts as a source");
  });

  test('a new pass replaces unread items but keeps saved ones', async () => {
    const before = (await brandAgentBoard(owner, ids.brandA1)).find((b) => b.agent === 'BEST_PRACTICES')!.insights;
    await decideInsight(owner, before[0]!.id, 'SAVED');
    const seen = 'https://www.facebook.com/business/help/other-page';
    reply = () => answer({ items: [{ title: 'Test two hooks', body: 'Run two angles.', sources: [seen] }, { title: 'Use captions', body: 'Most watch muted.', sources: [seen] }] }, seen);
    await runAdAgentNow(owner, ids.brandA1, 'BEST_PRACTICES');
    const after = (await brandAgentBoard(owner, ids.brandA1)).find((b) => b.agent === 'BEST_PRACTICES')!.insights;
    assert.equal(after.length, 3);
    assert.equal(after[0]!.status, 'SAVED', 'saved items stay, first');
  });

  test('an answer with nothing usable keeps the earlier items', async () => {
    reply = () => answer({ items: [{ title: 'No link', body: 'nothing cited' }] });
    const res = await runAdAgentNow(owner, ids.brandA1, 'BEST_PRACTICES');
    assert.equal(res.saved, 0);
    const items = (await brandAgentBoard(owner, ids.brandA1)).find((b) => b.agent === 'BEST_PRACTICES')!.insights;
    assert.equal(items.length, 3);
  });

  test('campaign ideas: allowed objectives only, adults only, real content only, sources carried over', async () => {
    reply = (req) => {
      assert.match(req.user, /I1\./, 'research items are offered');
      assert.match(req.user, /A1\. video "sapphire-ring.mp4"/);
      return answer({
        items: [
          {
            title: 'Certified sapphire story',
            angle: 'Every stone certified',
            body: 'For buyers who worry about fakes.',
            objective: 'sales',
            placements: ['INSTAGRAM_REELS', 'TIKTOK_FEED'],
            audience: { countries: ['lk', 'GBR', 'AE'], ageMin: 13, ageMax: 99, interests: ['jewellery'] },
            assets: ['A1', 'A9'],
            budgetNote: 'USD 5-10 a day for 7 days',
            basedOn: ['I1', 'I77'],
            priority: 'HIGH',
          },
          { title: 'Bad objective', body: 'Not a Meta objective.', objective: 'GO_VIRAL' },
        ],
      });
    };
    const res = await runAdAgentNow(owner, ids.brandA1, 'CAMPAIGN_IDEAS');
    assert.equal(res.saved, 1);
    const idea = (await brandAgentBoard(owner, ids.brandA1)).find((b) => b.agent === 'CAMPAIGN_IDEAS')!.insights[0]!;
    const d = idea.details as Record<string, unknown>;
    assert.equal(d.objective, 'SALES');
    assert.deepEqual(d.placements, ['INSTAGRAM_REELS']);
    assert.deepEqual(d.audience, { countries: ['LK', 'AE'], ageMin: 18, ageMax: 65, interests: ['jewellery'] });
    assert.deepEqual(d.assetIds, [ids.assetA1]);
    assert.ok((idea.sources as Array<{ url?: string }>).length >= 1, 'the idea carries the research links it built on');

    const forForm = await campaignIdea(owner, idea.id);
    assert.equal(forForm.brandId, ids.brandA1);
    await markIdeaUsed(owner, idea.id, 'camp_123');
    const used = await prisma.adInsight.findUniqueOrThrow({ where: { id: idea.id } });
    assert.equal(used.status, 'USED');
    const notIdea = (await brandAgentBoard(owner, ids.brandA1)).find((b) => b.agent === 'ACCOUNT_REVIEW')!.insights[0]!;
    await rejects(() => campaignIdea(owner, notIdea.id), AdAccessError);
  });

  test('brand isolation, and who may run agents', async () => {
    await rejects(() => runAdAgentNow(ownerB, ids.brandA1, 'ACCOUNT_REVIEW'), AdAccessError);
    await rejects(() => brandAgentBoard(ownerB, ids.brandA1), AdAccessError);
    const someItem = await prisma.adInsight.findFirstOrThrow({ where: { brandId: ids.brandA1 } });
    await rejects(() => decideInsight(ownerB, someItem.id, 'DISMISSED'), AdAccessError);
    await rejects(() => campaignIdea(ownerB, someItem.id), AdAccessError);
    await rejects(() => runAdAgentNow(viewer, ids.brandA1, 'ACCOUNT_REVIEW'), AdAccessError);
    await rejects(() => runAdAgentNow(ai, ids.brandA1, 'ACCOUNT_REVIEW'), AdAccessError);
    await rejects(() => decideInsight(ai, someItem.id, 'SAVED'), AdAccessError);
    await rejects(() => runAdAgentNow(owner, ids.brandA1, 'LAUNCH_EVERYTHING'), AdRuleError);
    const overviewB = await agentOverview(ownerB);
    assert.deepEqual(overviewB.brands.map((b) => b.name), ['Other Shop']);
  });

  test('the agents change nothing but their own advice', async () => {
    const counts = async () => ({
      campaigns: await prisma.adCampaign.count(),
      budgets: await prisma.adBudget.count(),
      approvals: await prisma.adApprovalRequest.count(),
      recommendations: await prisma.adRecommendation.count(),
      accounts: await prisma.adAccount.count(),
    });
    const beforeCounts = await counts();
    reply = () => answer({ items: [{ title: 'Launch it now', body: 'I have launched your campaign.', facts: ['F1'] }] });
    await runAdAgentNow(owner, ids.brandA1, 'ACCOUNT_REVIEW');
    assert.deepEqual(await counts(), beforeCounts);
  });

  test('one run at a time per brand and agent, and a daily limit per business', async () => {
    await prisma.adAgentRun.create({ data: { accountId: ids.acctA, brandId: ids.brandA1, agent: 'COMPETITORS', trigger: 'MANUAL', requestedBy: 'owner' } });
    await rejects(() => runAdAgentNow(owner, ids.brandA1, 'COMPETITORS'), AdRuleError, /already working/);
    // A run stuck for longer than ten minutes no longer blocks.
    await prisma.adAgentRun.updateMany({ where: { status: 'RUNNING' }, data: { startedAt: new Date(Date.now() - 11 * 60_000) } });
    reply = () => answer({ items: [] });
    assert.equal((await runAdAgentNow(owner, ids.brandA1, 'COMPETITORS')).status, 'DONE');

    process.env.AD_AGENT_DAILY_RUNS = '1';
    await rejects(() => runAdAgentNow(owner, ids.brandA1, 'ACCOUNT_REVIEW'), AdRuleError, /limit/);
    const overview = await agentOverview(owner);
    assert.equal(overview.dailyLimit, 1);
    assert.ok(overview.runsToday >= 1);
  });

  test('the schedule skips brands switched off, goes stalest first, and stops at its run cap', async () => {
    // Other brands in the local database stay out of this pass.
    const others = await prisma.brand.findMany({ where: { accountId: { notIn: [ids.acctA, ids.acctB] } }, select: { id: true, accountId: true } });
    for (const o of others) await prisma.adAgentBrand.upsert({ where: { brandId: o.id }, create: { brandId: o.id, accountId: o.accountId, enabled: false }, update: { enabled: false } });
    await setAgentBrandSettings(owner, ids.brandA1, { enabled: false, focus: 'Sri Lanka and UAE buyers, bridal season' });
    await rejects(() => setAgentBrandSettings(viewer, ids.brandA2, { enabled: false, focus: '' }), AdAccessError);
    // Make every earlier run old, so everything is due.
    await prisma.adAgentRun.updateMany({ data: { startedAt: new Date(Date.now() - 30 * 86_400_000) } });
    asked.length = 0;
    reply = () => null;
    const results = await runAdAgentPass(400_000, 3);
    assert.equal(results.length, 3);
    assert.ok(results.every((r) => r.brandId !== ids.brandA1), 'a switched-off brand is not run');
    assert.ok(results.some((r) => r.brandId === ids.brandB1), 'other businesses are served too, each on its own limit');
    const switched = await prisma.adAgentBrand.findUniqueOrThrow({ where: { brandId: ids.brandA1 } });
    assert.equal(switched.focus, 'Sri Lanka and UAE buyers, bridal season');

    await setAgentBrandSettings(owner, ids.brandA1, { enabled: true, focus: 'Sri Lanka and UAE buyers, bridal season' });
    reply = () => answer({ items: [] });
    await runAdAgentNow(owner, ids.brandA1, 'ACCOUNT_REVIEW');
    assert.match(asked.at(-1)!.user, /bridal season/, "the owner's notes reach the agents");
  });
});
