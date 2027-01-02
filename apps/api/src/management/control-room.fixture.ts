import { prisma } from '../prisma/client.js';

/**
 * Two made-up businesses for the Management Panel's tests and private preview.
 * Nothing is shared between them. Every name of the second one holds "Zed", so
 * a leak into the first is easy to find; the first one's names never do.
 * Only ever run on a throwaway local database.
 */
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export async function seedControlRoom(now = new Date()) {
  if (!/@(127\.0\.0\.1|localhost)[:/]/.test(process.env.DATABASE_URL ?? '')) throw new Error('The fixture only runs on a local database.');
  const tag = `${now.getTime().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const ago = (ms: number) => new Date(now.getTime() - ms);
  const ahead = (ms: number) => new Date(now.getTime() + ms);
  let n = 0;

  const tenant = async (name: string) => (await prisma.account.create({ data: { name } })).id;
  const brand = async (accountId: string, name: string, contentMode: string, platforms: string[], drive?: string) =>
    (await prisma.brand.create({ data: { accountId, name, slug: `cr-${tag}-${n++}`, niche: 'made-up', audience: 'GENERAL', contentMode, enabledPlatforms: JSON.stringify(platforms), sortOrder: n, ...(drive ? { driveFolderId: `f${tag}${n}`, driveFolderName: drive } : {}) } })).id;
  const item = (brandId: string, topic: string, status: string, platform = 'INSTAGRAM', scheduledFor: Date | null = null) => prisma.contentItem.create({ data: { brandId, topic, status, platform, scheduledFor } });
  const posted = async (brandId: string, topic: string, at: Date, platform = 'INSTAGRAM') => {
    const row = await item(brandId, topic, 'PUBLISHED', platform);
    await prisma.publishLog.create({ data: { contentItemId: row.id, platform, externalId: `x${n++}`, url: 'https://example.invalid/post', publishedAt: at } });
  };
  const social = (brandId: string, platform: string, status = 'CONNECTED') => prisma.socialConnection.create({ data: { brandId, platform, status, composioConnectedAccountId: `made-up-${tag}-${n++}`, connectedAt: status === 'CONNECTED' ? ago(12 * DAY) : null } });
  const round = (brandId: string, agent: string, at: Date, summary: string) => prisma.agentRun.create({ data: { brandId, agent, ranAt: at, summary } });
  const issue = (accountId: string, brandId: string, key: string, kind: string, urgent: boolean, title: string, detail: string, place: string, hidden = false) =>
    prisma.watchdogIssue.create({ data: { accountId, brandId, key, kind, urgent, title, detail, place, ...(hidden ? { dismissedAt: ago(HOUR) } : {}) } });
  const adAccount = (accountId: string, brandId: string | null, name: string, over: object = {}) =>
    prisma.adAccount.create({ data: { accountId, brandId, platform: 'META', externalAccountId: `${now.getTime()}${n++}`, name, currency: 'USD', isPrimary: true, createdBy: 'made-up', status: 'VERIFIED', lastSyncAt: ago(20 * 60_000), ...over } });
  const sync = (a: { id: string; accountId: string; brandId: string | null }, status: string, at: Date, note?: string) =>
    prisma.adSyncRun.create({ data: { accountId: a.accountId, brandId: a.brandId!, adAccountId: a.id, trigger: 'SCHEDULED', requestedBy: 'made-up', status, startedAt: at, finishedAt: status === 'RUNNING' ? null : at, note } });
  const campaign = async (a: { id: string; accountId: string }, brandId: string, name: string, on: boolean, week: [views: number, clicks: number, spendCents: number, leads: number] | null, unsorted = false) => {
    const remoteId = `${tag}-${n++}`;
    await prisma.adRemoteCampaign.create({ data: { accountId: a.accountId, brandId, adAccountId: a.id, platform: 'META', remoteId, name, objective: 'OUTCOME_LEADS', status: on ? 'ACTIVE' : 'PAUSED', effectiveStatus: on ? 'ACTIVE' : 'PAUSED', dailyBudgetCents: 77_731, currency: 'USD', lastSeenAt: now, unsorted } });
    if (week) await prisma.adRemoteDaily.create({ data: { brandId, adAccountId: a.id, remoteCampaignId: remoteId, day: ago(DAY), currency: 'USD', impressions: week[0], clicks: week[1], spendCents: week[2], actions: week[3] ? [{ action_type: 'lead', value: week[3] }] : [], syncedAt: now } });
  };
  const decision = (accountId: string, brandId: string, title: string) => prisma.adDecision.create({ data: { accountId, brandId, platform: 'META', kind: 'PAUSE', subjectKey: `s${n++}`, title, why: 'made-up', lastSeenAt: now } });
  const approval = (accountId: string, brandId: string | null, kind: string) => prisma.adApprovalRequest.create({ data: { accountId, brandId, kind, subjectId: `s${n++}`, configHash: 'made-up', snapshot: { totalBudgetCents: 77_731 }, requestedBy: 'made-up' } });
  const adRound = (accountId: string, brandId: string, agent: string, status: string, at: Date) => prisma.adAgentRun.create({ data: { accountId, brandId, agent, status, trigger: 'SCHEDULED', requestedBy: 'made-up', costCents: 77_731, startedAt: at, finishedAt: status === 'RUNNING' ? null : at, note: status === 'FAILED' ? 'secret note 77731' : null } });
  const insight = (accountId: string, brandId: string, agent: string, title: string) => prisma.adInsight.create({ data: { accountId, brandId, runId: 'made-up', agent, kind: 'IDEA', title, body: 'Raise the budget to 777.31 USD.' } });
  const staff = async (accountId: string, role: string) => (await prisma.staffMember.create({ data: { accountId, role, passwordHash: 'not-a-hash', name: `${role[0]}${role.slice(1).toLowerCase()} person`, email: `${role.toLowerCase()}-${tag}-${n++}@example.invalid` } })).id;

  // ── First business: busy, with several things wrong ──
  const a = await tenant('Northwind Group (made-up)');
  const amber = await brand(a, 'Amber Gems', 'DRIVE_LIBRARY', ['INSTAGRAM', 'YOUTUBE', 'FACEBOOK', 'TIKTOK'], 'Amber clips');
  const birch = await brand(a, 'Birch Boutique', 'DRIVE_LIBRARY', ['INSTAGRAM'], 'Birch clips');
  const cobalt = await brand(a, 'Cobalt Silver', 'DRIVE_LIBRARY', ['INSTAGRAM'], 'Cobalt clips');
  const dune = await brand(a, 'Dune Travel', 'DRIVE_LIBRARY', ['INSTAGRAM']);
  const elm = await brand(a, 'Elm Bakery', 'AUTOMATED', ['YOUTUBE']);
  const fjord = await brand(a, 'Fjord Lamps', 'DRIVE_AUTO_POST', ['INSTAGRAM'], 'Fjord clips');
  await prisma.accountConnection.create({ data: { accountId: a, platform: 'FACEBOOK', status: 'CONNECTED', externalLabel: 'Northwind login', connectedAt: ago(9 * DAY) } });

  await Promise.all([
    item(amber, 'Blue stone in sunlight', 'PENDING_APPROVAL'), item(amber, 'Ring close-up', 'PENDING_APPROVAL', 'YOUTUBE'),
    item(amber, 'Morning at the workshop', 'APPROVED', 'INSTAGRAM', ahead(5 * HOUR)), item(amber, 'Three cuts compared', 'APPROVED', 'YOUTUBE', ahead(30 * HOUR)), item(amber, 'No time yet', 'APPROVED'),
    item(amber, 'Late one', 'APPROVED', 'INSTAGRAM', ago(4 * HOUR)), item(birch, 'Winter dresses', 'APPROVED', 'INSTAGRAM', ahead(9 * HOUR)), item(birch, 'Scarf video', 'PENDING_APPROVAL'),
    item(cobalt, 'Silver bangle', 'APPROVED', 'INSTAGRAM', ahead(50 * HOUR)), item(fjord, 'Lamp at dusk', 'APPROVED', 'INSTAGRAM', ahead(26 * HOUR)),
    posted(amber, 'Posted one', ago(DAY)), posted(amber, 'Posted two', ago(3 * DAY), 'YOUTUBE'), posted(amber, 'Posted long ago', ago(30 * DAY)), posted(cobalt, 'Posted silver', ago(2 * DAY)), posted(fjord, 'Posted lamp', ago(DAY)),
  ]);
  const failed = await item(amber, 'Polishing a sapphire', 'FAILED');
  await Promise.all([
    social(amber, 'INSTAGRAM'), social(amber, 'YOUTUBE'), social(amber, 'GOOGLE_DRIVE'), social(amber, 'META_ADS'),
    social(birch, 'INSTAGRAM', 'FAILED'), social(birch, 'GOOGLE_DRIVE'), social(birch, 'META_ADS'),
    social(cobalt, 'INSTAGRAM'), social(cobalt, 'GOOGLE_DRIVE'), social(elm, 'YOUTUBE'), social(elm, 'META_ADS'), social(fjord, 'INSTAGRAM'), social(fjord, 'GOOGLE_DRIVE'), social(fjord, 'META_ADS'),
  ]);
  await issue(a, amber, `failed:${failed.id}`, 'POST_FAILED', true, '"Polishing a sapphire" did not post to Instagram', 'Instagram did not take the video.', 'review');
  // Hidden by somebody, but still broken.
  await issue(a, amber, `connection:${amber}:YOUTUBE`, 'NOT_CONNECTED', true, 'YouTube is not connected', 'Two videos are booked.', 'accounts', true);
  await issue(a, amber, 'agent:NICHE', 'AGENT_QUIET', true, 'The Niche agent has stopped', 'No round for 9 hours in any brand.', '');

  const ok = ago(12 * 60_000);
  for (const id of [amber, birch, cobalt, fjord, elm]) for (const agent of ['TIMING', 'WATCHDOG']) await round(id, agent, ok, 'Nothing needed changing.');
  await round(amber, 'NICHE', ago(9 * HOUR), 'Looked at 12 clips.');
  await round(amber, 'REACH', ago(3 * HOUR), 'An older round that worked.');
  await round(amber, 'REACH', ok, 'This pass hit a problem and will be tried again on the next one.');
  for (const id of [birch, cobalt]) for (const agent of ['NICHE', 'REACH', 'ENGAGE']) await round(id, agent, ok, 'Nothing new.');
  await round(amber, 'ENGAGE', ok, 'Drafted 2 replies.');
  await round(elm, 'LEARNING', ok, 'Compared 6 posted videos.');
  await prisma.brand.update({ where: { id: cobalt }, data: { timingAgent: false } });
  await prisma.brand.update({ where: { id: fjord }, data: { autoPostPaused: true } });

  const own = await adAccount(a, amber, 'Amber ads');
  await sync(own, 'DONE', ago(20 * 60_000));
  await campaign(own, amber, 'Blue stones', true, [9000, 210, 1450, 40]);
  await campaign(own, amber, 'Loose stones', true, [7200, 40, 1900, 0]);
  await campaign(own, amber, 'Autumn, stopped', false, null);
  const shared = await adAccount(a, birch, 'Boutique and silver ads', { campaignCodes: { BB: birch, CS: cobalt } });
  await sync(shared, 'DONE', ago(20 * 60_000), 'Read 4 campaigns for Birch Boutique and Cobalt Silver');
  await campaign(shared, birch, 'BB Winter dresses', true, [8000, 160, 1200, 30]);
  await campaign(shared, cobalt, 'CS Silver rings', true, [9000, 170, 1500, 25]);
  await campaign(shared, birch, 'WX Traffic test', true, [6000, 90, 1100, 9], true);
  await campaign(shared, birch, 'WX Second test', true, [100, 1, 100, 0], true);
  const stale = await adAccount(a, fjord, 'Lamp ads', { lastSyncAt: ago(9 * HOUR) });
  await sync(stale, 'DONE', ago(9 * HOUR));
  await campaign(stale, fjord, 'Lamps, spring', true, [8000, 160, 1200, 30]);
  const broken = await adAccount(a, elm, 'Bakery ads', { lastSyncAt: ago(26 * HOUR) });
  await sync(broken, 'DONE', ago(26 * HOUR));
  await sync(broken, 'FAILED', ago(30 * 60_000), 'raw provider error 77731');
  const loose = await adAccount(a, null, 'Unassigned ads', { lastSyncAt: null, isPrimary: false });
  for (const title of ['Pause "Loose stones"', 'Refresh "Blue stones"']) await decision(a, amber, title);
  await approval(a, amber, 'CAMPAIGN_LAUNCH');
  await approval(a, amber, 'BUDGET');
  await adRound(a, amber, 'ACCOUNT_REVIEW', 'DONE', ago(2 * DAY));
  await adRound(a, amber, 'PERFORMANCE', 'FAILED', ago(5 * HOUR));
  await adRound(a, amber, 'COMPETITORS', 'RUNNING', ago(2 * HOUR));
  await adRound(a, amber, 'BEST_PRACTICES', 'DONE', ago(40 * DAY));
  await insight(a, amber, 'ACCOUNT_REVIEW', 'Insight with 777.31 in it');
  await insight(a, amber, 'ACCOUNT_REVIEW', 'Second insight');
  await prisma.adAgentBrand.create({ data: { brandId: cobalt, accountId: a, enabled: false } });

  // ── Second business: small, mostly missing or switched off ──
  const b = await tenant('Zed Holdings (made-up)');
  const kids = await brand(b, 'Zed Kids', 'AUTOMATED', ['YOUTUBE']);
  const tours = await brand(b, 'Zed Tours', 'DRIVE_LIBRARY', ['INSTAGRAM'], 'Zed tour clips');
  const homes = await brand(b, 'Zed Homes', 'DRIVE_LIBRARY', ['INSTAGRAM']);
  await item(kids, 'Zed counting song', 'PENDING_APPROVAL', 'YOUTUBE');
  await item(kids, 'Zed colours song', 'APPROVED', 'YOUTUBE', ahead(20 * HOUR));
  await social(kids, 'YOUTUBE');
  await round(kids, 'LEARNING', ok, 'Zed lessons updated.');
  await round(kids, 'WATCHDOG', ok, 'Zed nothing wrong.');
  // An ad account that was switched off, and one whose Facebook sign-in was never made.
  const off = await adAccount(b, kids, 'Zed kids ads', { status: 'DISABLED', lastSyncAt: null });
  const noLogin = await adAccount(b, tours, 'Zed tour ads', { lastSyncAt: null, status: 'AWAITING_CREDENTIALS' });
  await decision(b, tours, 'Zed decision');
  await insight(b, tours, 'COMPETITORS', 'Zed insight');

  const people = { a: { manager: await staff(a, 'MANAGER'), editor: await staff(a, 'EDITOR'), viewer: await staff(a, 'VIEWER') }, b: { viewer: await staff(b, 'VIEWER'), manager: await staff(b, 'MANAGER') } };
  return { a, b, people, brands: { amber, birch, cobalt, dune, elm, fjord, kids, tours, homes }, accounts: { own: own.id, shared: shared.id, stale: stale.id, broken: broken.id, loose: loose.id, off: off.id, noLogin: noLogin.id } };
}
export type ControlRoomSeed = Awaited<ReturnType<typeof seedControlRoom>>;
