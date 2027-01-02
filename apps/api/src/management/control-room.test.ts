import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../prisma/client.js';
import type { AdActor, AdRole } from '../advertisements/access.js';
import { adAgentHealth, contentAgentHealth, managementView, type ManagementScope, type ManagementView } from './control-room.service.js';
import { seedControlRoom, type ControlRoomSeed } from './control-room.fixture.js';

/** The Management Panel: two made-up businesses with nothing in common, on a local database. */
const now = new Date();
let s: ControlRoomSeed;
let outside = 0;
const realFetch = globalThis.fetch;

const actor = (accountId: string, role: AdRole = 'ADVERTISING_ADMIN'): AdActor => ({ accountId, id: 'test', kind: 'USER', role, brandIds: 'ALL' });
const owner = (accountId: string, over: Partial<ManagementScope> = {}): ManagementScope => ({ accountId, brandIds: 'ALL', canApprove: true, canSetUp: true, ads: actor(accountId), ...over });
const viewer = (accountId: string): ManagementScope => owner(accountId, { canApprove: false, canSetUp: false, ads: actor(accountId, 'VIEWER') });
const room = (view: ManagementView, id: string) => {
  const found = view.brands.find((b) => b.id === id);
  assert.ok(found, 'brand is on the page');
  return found;
};
const agent = (view: ManagementView, id: string, key: string) => room(view, id).agents.find((line) => line.key === key)!;
const titles = (view: ManagementView, id: string | null) => view.tasks.filter((task) => task.brandId === id).map((task) => task.title);

before(async () => {
  s = await seedControlRoom(now);
  // Whatever tries to leave the machine is counted and refused.
  globalThis.fetch = (async () => {
    outside++;
    throw new Error('no calls outside');
  }) as typeof fetch;
});
after(async () => {
  globalThis.fetch = realFetch;
  await prisma.$disconnect();
});

test('each business sees its own brands, ad accounts, agents and numbers, and nothing of the other', async () => {
  const a = await managementView(owner(s.a), now);
  const b = await managementView(owner(s.b), now);
  assert.equal(a.brands.length, 6);
  assert.equal(b.brands.length, 3);
  assert.ok(!JSON.stringify(a).includes('Zed'));
  const { amber, birch, cobalt, dune, elm, fjord, kids, tours, homes } = s.brands;
  for (const id of [amber, birch, cobalt, dune, elm, fjord, s.a, s.accounts.own, s.accounts.shared, s.accounts.loose]) assert.ok(!JSON.stringify(b).includes(id));
  for (const id of [kids, tours, homes, s.b, s.accounts.off, s.accounts.noLogin]) assert.ok(!JSON.stringify(a).includes(id));
  for (const word of ['Amber', 'Birch', 'Cobalt', 'Dune', 'Elm', 'Fjord', 'Northwind', 'Unassigned']) assert.ok(!JSON.stringify(b).includes(word), word);
  assert.equal(b.brands.reduce((sum, one) => sum + one.videos!.waiting, 0), 1);
  assert.equal(b.tasks.some((task) => task.title.includes('agent has stopped')), false);
  assert.deepEqual([a.failed, b.failed], [[], []]);
});

test('asking with the other business’s brand ids or ads sign-in gives nothing', async () => {
  const cross = await managementView(owner(s.a, { brandIds: [s.brands.kids, s.brands.tours] }), now);
  assert.deepEqual([cross.brands, cross.tasks, cross.next, cross.shared], [[], [], [], []]);
  await assert.rejects(managementView(owner(s.a, { ads: actor(s.b) }), now), /Not found/);
});

test('videos: waiting, scheduled, no time, late, failed and posted are counted apart', async () => {
  const view = await managementView(owner(s.a), now);
  const { nextAt, ...videos } = room(view, s.brands.amber).videos!;
  assert.deepEqual(videos, { waiting: 2, scheduled: 2, unscheduled: 1, late: 1, failed: 1, posted7d: 2 });
  assert.equal(nextAt!.getTime(), now.getTime() + 5 * 3_600_000);
  assert.deepEqual(view.next!.map((item) => item.title), ['Morning at the workshop', 'Winter dresses', 'Lamp at dusk', 'Three cuts compared', 'Silver bangle']);
  const said = titles(view, s.brands.amber);
  // The watchdog already names the failed one, so it is not said twice.
  assert.equal(said.filter((title) => title.includes('did not post')).length, 1);
  assert.ok(said.includes('1 video should have gone out already'));
  assert.equal(view.tasks[0]!.tone, 'urgent');
});

test('sign-ins: stored state only; a hidden problem is still a problem; TikTok is by hand', async () => {
  const view = await managementView(owner(s.a), now);
  const state = (id: string) => Object.fromEntries(room(view, id).accounts!.map((line) => [line.platform, line.status]));
  assert.deepEqual(state(s.brands.amber), { YOUTUBE: 'FAILED', INSTAGRAM: 'CONNECTED', FACEBOOK: 'CHOOSE_PAGE', TIKTOK: 'BY_HAND', GOOGLE_DRIVE: 'CONNECTED' });
  assert.equal(state(s.brands.birch).INSTAGRAM, 'FAILED');
  assert.ok(titles(view, s.brands.birch).includes('Sign in to Instagram again'));
  // Nobody has started with this one: nothing is connected, and that is not a to-do, nor green.
  assert.deepEqual(state(s.brands.dune), { INSTAGRAM: 'NOT_CONNECTED', FACEBOOK: 'CHOOSE_PAGE', GOOGLE_DRIVE: 'NOT_CONNECTED' });
  assert.deepEqual(titles(view, s.brands.dune), []);
  assert.deepEqual([room(view, s.brands.dune).tone, room(view, s.brands.dune).label], ['none', 'Not started']);
});

test('ads: fresh, stale, failed, never read, switched off and not connected are told apart', async () => {
  const a = await managementView(owner(s.a), now);
  const b = await managementView(owner(s.b), now);
  const health = (view: ManagementView, id: string) => room(view, id).ads!.health;
  assert.deepEqual([health(a, s.brands.amber), health(a, s.brands.birch), health(a, s.brands.cobalt)], ['RECENT', 'RECENT', 'RECENT']);
  assert.equal(health(a, s.brands.fjord), 'STALE');
  assert.equal(health(a, s.brands.elm), 'READ_FAILED');
  assert.equal(health(a, s.brands.dune), 'NOT_CONNECTED');
  assert.equal(health(b, s.brands.kids), 'SWITCHED_OFF');
  assert.equal(health(b, s.brands.tours), 'NOT_CONNECTED');
  assert.equal(health(b, s.brands.homes), 'NOT_CONNECTED');
  // Never read is unknown, not zero.
  for (const id of [s.brands.kids, s.brands.tours, s.brands.homes]) assert.deepEqual([room(b, id).ads!.running, room(b, id).ads!.notWorking, room(b, id).ads!.readAt], [null, null, null]);
  assert.equal(room(a, s.brands.dune).ads!.running, null);
  // A failed read never makes the last good one look newer.
  assert.equal(room(a, s.brands.elm).ads!.readAt!.getTime(), now.getTime() - 26 * 3_600_000);
  assert.ok(titles(b, s.brands.tours).includes('Facebook ads are not connected'));
  for (const brand of [...a.brands, ...b.brands]) if (brand.ads!.accounts.length > 0) assert.notEqual(brand.tone, 'clear');
  // A recent read is still not known to be complete.
  assert.deepEqual([room(a, s.brands.cobalt).tone, room(a, s.brands.cobalt).label], ['info', 'No known tasks']);
  assert.ok(!/complete read/.test(JSON.stringify([a, b])));
});

test('a shared ad account: sorted ads count for their brand, unsorted ones for nobody', async () => {
  const view = await managementView(owner(s.a), now);
  assert.equal(room(view, s.brands.birch).ads!.running, 1);
  assert.equal(room(view, s.brands.cobalt).ads!.running, 1);
  assert.equal(room(view, s.brands.amber).ads!.running, 2);
  assert.equal(room(view, s.brands.amber).ads!.notWorking, 1);
  const shared = view.shared!.find((row) => row.id === s.accounts.shared)!;
  assert.deepEqual([shared.kind, shared.brands, shared.others, shared.unsorted], ['SHARED', ['Birch Boutique', 'Cobalt Silver'], false, 2]);
  const loose = view.shared!.find((row) => row.id === s.accounts.loose)!;
  assert.deepEqual([loose.kind, loose.unsorted, loose.readAt], ['NO_BRAND', null, null]);
  assert.ok(titles(view, null).includes('2 ad campaigns in "Boutique and silver ads" not sorted'));
});

test('agents: late, failed, stuck, old, switched off and never run are told apart', async () => {
  const view = await managementView(owner(s.a), now);
  const health = (id: string, key: string) => agent(view, id, key).health;
  assert.equal(health(s.brands.amber, 'NICHE'), 'LATE');
  assert.equal(health(s.brands.amber, 'REACH'), 'FAILED');
  assert.equal(health(s.brands.amber, 'ENGAGE'), 'ON_TIME');
  assert.equal(health(s.brands.amber, 'TRENDS'), 'NO_ROUND');
  assert.equal(health(s.brands.cobalt, 'TIMING'), 'OFF');
  assert.equal(health(s.brands.amber, 'ACCOUNT_REVIEW'), 'ON_TIME');
  assert.equal(health(s.brands.amber, 'PERFORMANCE'), 'FAILED');
  assert.equal(health(s.brands.amber, 'COMPETITORS'), 'FAILED');
  assert.equal(health(s.brands.amber, 'BEST_PRACTICES'), 'LATE');
  assert.equal(health(s.brands.cobalt, 'PERFORMANCE'), 'OFF');
  assert.equal(health(s.brands.dune, 'NICHE'), 'NO_ROUND');
  assert.equal(agent(view, s.brands.amber, 'ACCOUNT_REVIEW').fresh, 2);
  // Agents belong to a kind of brand: the AI Studio brand has no niche agent, the others no learning agent.
  assert.equal(agent(view, s.brands.elm, 'NICHE'), undefined);
  assert.equal(agent(view, s.brands.amber, 'LEARNING'), undefined);
  assert.equal(contentAgentHealth({ ranAt: new Date(0), summary: '' }, null, false, now), 'NO_SCHEDULE');
  assert.equal(adAgentHealth({ status: 'RUNNING', startedAt: new Date(now.getTime() - 60_000) }, 7, false, now), 'WORKING');
});

test('nobody is given an amount of money; view-only is not told that a budget waits, and may do nothing', async () => {
  const all = await managementView(owner(s.a), now);
  const look = await managementView(viewer(s.a), now);
  for (const view of [all, look]) {
    assert.ok(!/777\.?31/.test(JSON.stringify(view)));
    assert.ok(!/spend|costCents|currency|secret note|raw provider/i.test(JSON.stringify(view)));
    assert.ok(!JSON.stringify(view).includes('Second insight'));
  }
  assert.equal(room(all, s.brands.amber).ads!.budgetRequests, 1);
  assert.ok(titles(all, s.brands.amber).includes('1 budget request to approve'));
  assert.equal(room(look, s.brands.amber).ads!.budgetRequests, null);
  assert.ok(!titles(look, s.brands.amber).some((title) => title.includes('budget')));
  const doable = look.tasks.filter((task) => task.allowed);
  assert.ok(doable.every((task) => ['Look', 'See why'].includes(task.action)), doable.map((task) => task.title).join());
});

test('an editor sees what waits but is not told that approving is theirs', async () => {
  const view = await managementView(owner(s.a, { canApprove: false, canSetUp: false, ads: actor(s.a, 'CREATIVE_TEAM') }), now);
  assert.ok(view.tasks.some((task) => task.title === '2 videos to approve' && !task.allowed));
  assert.equal(room(view, s.brands.amber).ads!.budgetRequests, null);
});

test('somebody limited to some brands gets no names, counts or accounts of the others', async () => {
  const only = await managementView(owner(s.a, { brandIds: [s.brands.cobalt] }), now);
  const text = JSON.stringify(only);
  assert.deepEqual(only.brands.map((b) => b.name), ['Cobalt Silver']);
  for (const word of ['Amber', 'Birch', 'Dune', 'Elm', 'Fjord', 'Unassigned', 'WX ', s.brands.amber, s.brands.birch, s.accounts.loose]) assert.ok(!text.includes(word), word);
  const [shared, ...more] = only.shared!;
  assert.equal(more.length, 0);
  // It is told that others use the account, not who, how many, or how many ads are unsorted.
  assert.deepEqual([shared!.brands, shared!.others, shared!.unsorted], [['Cobalt Silver'], true, null]);
  assert.ok(!only.tasks.some((task) => /agent has stopped|not sorted|Unassigned/.test(task.title)));
  assert.equal(only.next!.length, 1);

  // The same when only the ads side is limited.
  const ads = await managementView(owner(s.a, { ads: { ...actor(s.a), brandIds: [s.brands.cobalt] } }), now);
  assert.equal(room(ads, s.brands.amber).ads, null);
  assert.equal(agent(ads, s.brands.amber, 'ACCOUNT_REVIEW'), undefined);
  assert.equal(room(ads, s.brands.cobalt).ads!.running, 1);
  assert.ok(!ads.tasks.some((task) => task.area === 'ADS' && task.brandId !== s.brands.cobalt && task.brandId !== null));
  assert.ok(!ads.shared!.some((row) => row.id === s.accounts.loose));
});

/** Makes one stored source fail, the way a broken query does, for as long as `run` takes. */
async function broken<T>(source: { groupBy: unknown }, run: () => Promise<T>): Promise<T> {
  const real = source.groupBy;
  const quiet = console.error;
  source.groupBy = async () => {
    throw new Error('made-up failure');
  };
  console.error = () => {};
  try {
    return await run();
  } finally {
    source.groupBy = real;
    console.error = quiet;
  }
}

test('when the ads records cannot be read, only the ads parts are unknown', async () => {
  const whole = await managementView(owner(s.a), now);
  const part = await broken(prisma.adDecision, () => managementView(owner(s.a), now));
  assert.deepEqual(part.failed, ['ads']);
  const adAgents = ['ACCOUNT_REVIEW', 'PERFORMANCE', 'BEST_PRACTICES', 'COMPETITORS', 'CAMPAIGN_IDEAS'];
  for (const brand of part.brands) {
    const before = room(whole, brand.id);
    assert.deepEqual([brand.videos, brand.accounts, brand.drive], [before.videos, before.accounts, before.drive]);
    assert.deepEqual(brand.agents.filter((line) => !adAgents.includes(line.key)), before.agents.filter((line) => !adAgents.includes(line.key)));
    const lost = brand.agents.filter((line) => adAgents.includes(line.key));
    assert.equal(lost.length, 5);
    // Unknown, not "no round yet" and not zero tips.
    for (const line of lost) assert.deepEqual([line.health, line.lastAt, line.note, line.fresh], ['UNKNOWN', null, null, null]);
    assert.deepEqual([brand.ads, brand.partial], [null, ['ads']]);
    assert.notEqual(brand.tone, 'clear');
  }
  // Everything urgent that has nothing to do with ads is still there, a late or failed content agent too.
  const keys = (view: ManagementView) => view.tasks.filter((task) => task.area !== 'ADS' && !task.key.endsWith(':agents')).map((task) => task.key);
  assert.deepEqual(keys(part), keys(whole));
  assert.ok(titles(part, s.brands.amber).includes('2 agents are late or had a problem'));
  assert.ok(!part.tasks.some((task) => task.area === 'ADS'));
  assert.equal(room(part, s.brands.cobalt).label, 'Partly unknown');
  assert.equal(part.shared, null);
  assert.ok(!JSON.stringify(part).includes('Zed'));
});

test('when the content agents cannot be read, the ad agents keep their state', async () => {
  const part = await broken(prisma.agentRun, () => managementView(viewer(s.a), now));
  assert.deepEqual([part.failed, room(part, s.brands.amber).partial], [['agents'], ['agents']]);
  assert.equal(agent(part, s.brands.amber, 'NICHE').health, 'UNKNOWN');
  assert.equal(agent(part, s.brands.amber, 'ACCOUNT_REVIEW').health, 'ON_TIME');
  assert.equal(room(part, s.brands.amber).ads!.running, 2);
  assert.ok(!part.tasks.some((task) => /budget/.test(task.title)));
});

test('with the ads module off, ads are N/A and everything else still shows', async () => {
  const view = await managementView(owner(s.a, { ads: null }), now);
  assert.equal(view.scope.adsOn, false);
  assert.equal(view.shared, null);
  assert.ok(view.brands.every((b) => b.ads === null));
  assert.ok(!view.tasks.some((task) => task.area === 'ADS'));
  assert.equal(room(view, s.brands.amber).videos!.waiting, 2);
  assert.equal(agent(view, s.brands.amber, 'ACCOUNT_REVIEW'), undefined);
});

test('a business with no brands gets an empty page, not an error or a green light', async () => {
  const { id } = await prisma.account.create({ data: { name: 'Empty (made-up)' } });
  const view = await managementView(owner(id), now);
  assert.deepEqual([view.brands, view.tasks, view.next, view.shared, view.watchdogAt, view.failed], [[], [], [], [], null, []]);
});

test('looking writes nothing and asks no platform anything', async () => {
  const size = async () =>
    JSON.stringify(await Promise.all([prisma.contentItem.count(), prisma.watchdogIssue.count({ where: { resolvedAt: null } }), prisma.agentRun.count(), prisma.adSyncRun.count(), prisma.adAgentRun.count(), prisma.adDecision.count({ where: { status: 'SUGGESTED' } }), prisma.adApprovalRequest.count({ where: { status: 'PENDING' } }), prisma.adAuditLog.count(), prisma.socialConnection.count()]));
  const start = await size();
  await managementView(owner(s.a), now);
  await managementView(viewer(s.b), now);
  assert.equal(await size(), start);
  assert.equal(outside, 0);
});
