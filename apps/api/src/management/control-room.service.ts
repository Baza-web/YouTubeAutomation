import { prisma } from '../prisma/client.js';
import { BRAND_LIST_ORDER } from '../brand/brand-order.js';
import { watchdogView } from '../agents/watchdog-agent.js';
import { SocialConnectionService, type ConnectablePlatform, type SocialConnectionStatus, type SocialConnectionView } from '../integration/social-connection.service.js';
import { AdAccessError, can, seesAllBrands, type AdActor } from '../advertisements/access.js';
import { listAdAccounts } from '../advertisements/accounts.service.js';
import { AD_AGENTS, AD_AGENT_INFO, type AdAgent } from '../advertisements/agents/agent-specs.js';
import { judgeCampaign } from '../advertisements/panel.service.js';
import { AD_PLATFORMS, AD_PLATFORM_KEYS, isAdPlatform } from '../advertisements/platforms.js';
import { runningAds, type RunningBrandView } from '../advertisements/remote-sync.js';
import { parseCodes } from '../advertisements/shared-accounts.js';

/**
 * The Management Panel: one look over a business's videos, accounts, ads and
 * agents, and links to where each thing is dealt with (docs/management-panel.md).
 *
 * Read-only. It reads only what the app has already stored: it never asks a
 * platform anything, writes nothing and starts nothing. A sign-in is shown as
 * stored, with its date, never as "working". Anything that could not be read,
 * or was never recorded, is null and shown as N/A, not as zero.
 *
 * Every read is limited to the brands of the scope, which the web layer builds
 * from the signed-in person. No amounts of money leave this file.
 */
export interface ManagementScope {
  accountId: string;
  /** The brands this person may see, or 'ALL' brands of their own business. */
  brandIds: readonly string[] | 'ALL';
  /** May approve videos. Only changes the words; the approve action checks again. */
  canApprove: boolean;
  canSetUp: boolean;
  /** Null while the ads module is switched off. */
  ads: AdActor | null;
}

/** How urgent something is. 'clear' needs a recent record that says so; 'none' means nothing is known. */
export type Tone = 'urgent' | 'waiting' | 'info' | 'clear' | 'none';
const RANK: Record<Tone, number> = { urgent: 0, waiting: 1, info: 2, clear: 3, none: 4 };

export interface Task {
  key: string;
  area: 'VIDEOS' | 'ACCOUNTS' | 'ADS' | 'AGENTS';
  tone: 'urgent' | 'waiting';
  brandId: string | null;
  brandName: string;
  title: string;
  detail: string;
  href: string;
  /** What the link does for somebody who may do it. */
  action: string;
  /** False: this person can look, but somebody else has to do it. */
  allowed: boolean;
}

export interface VideoCounts {
  waiting: number;
  scheduled: number;
  /** Approved, but no time was chosen. */
  unscheduled: number;
  /** Its time passed more than an hour ago and it has not gone out. */
  late: number;
  failed: number;
  posted7d: number;
  nextAt: Date | null;
}

export interface AccountLine {
  platform: ConnectablePlatform;
  label: string;
  status: SocialConnectionStatus | 'BY_HAND';
  /** When the sign-in was made. Not a check that it still works. */
  since: Date | null;
}

export type AdsHealth = 'OFF' | 'NOT_CONNECTED' | 'SIGN_IN_FAILED' | 'NO_ACCOUNT' | 'SWITCHED_OFF' | 'NO_ACCESS' | 'NOT_READ' | 'READ_FAILED' | 'STALE' | 'RECENT';

export interface AdsLine {
  health: AdsHealth;
  accounts: Array<{ id: string; name: string; platform: string; shared: boolean; readAt: Date | null }>;
  /**
   * The oldest of its accounts' last recorded reads. The sync stops at a page limit and does not store whether it
   * reached the end, so no read here is known to be complete, and nothing about ads is shown as green.
   */
  readAt: Date | null;
  /** How many were seen, not how many there are. Null until its ads were read once. Ads of a shared account that nobody could sort are left out. */
  running: number | null;
  notWorking: number | null;
  toDecide: number;
  approvals: number;
  /** Null for people who may not see budgets. */
  budgetRequests: number | null;
}

export type AgentHealth = 'ON_TIME' | 'LATE' | 'FAILED' | 'WORKING' | 'OFF' | 'NO_ROUND' | 'NO_SCHEDULE' | 'UNKNOWN';

export interface AgentLine {
  key: string;
  label: string;
  health: AgentHealth;
  lastAt: Date | null;
  note: string | null;
  /** New advice nobody has answered. Null for agents that do not give advice. */
  fresh: number | null;
  href: string;
}

export interface BrandRoom {
  id: string;
  name: string;
  slug: string;
  tone: Tone;
  label: string;
  tasks: number;
  autoPostPaused: boolean;
  /** The parts whose records could not be read just now. The other parts still count. */
  partial: string[];
  videos: VideoCounts | null;
  accounts: AccountLine[] | null;
  drive: { needed: boolean; folder: string | null };
  ads: AdsLine | null;
  /** An agent whose records could not be read is UNKNOWN; the others keep their own state. */
  agents: AgentLine[];
}

export interface SharedAdAccount {
  id: string;
  name: string;
  platform: string;
  /** SHARED: used by several brands. NO_BRAND: nobody chose a brand for it. */
  kind: 'SHARED' | 'NO_BRAND';
  brands: string[];
  /** It also serves brands this person may not see. How many is not said. */
  others: boolean;
  /** Ads whose name does not say which brand. Null when never read, or not this person's to see. */
  unsorted: number | null;
  readAt: Date | null;
  href: string;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Ads are read every hour, so three missed reads in a row is old. */
const ADS_STALE_MS = 3 * HOUR + 10 * 60_000;
const LATE_POST_MS = HOUR;
const RUN_STUCK_MS = 10 * 60_000;
const NEXT_SHOWN = 8;

const PLATFORM: Record<ConnectablePlatform, string> = { YOUTUBE: 'YouTube', INSTAGRAM: 'Instagram', FACEBOOK: 'Facebook', TIKTOK: 'TikTok', GOOGLE_DRIVE: 'Google Drive', META_ADS: 'Facebook ads' };
const platformLabel = (key: string) => PLATFORM[key as ConnectablePlatform] ?? key;

type Mode = 'AUTOMATED' | 'DRIVE_LIBRARY' | 'DRIVE_AUTO_POST';
const HUMAN: Mode[] = ['DRIVE_LIBRARY'];
const EVERY: Mode[] = ['AUTOMATED', 'DRIVE_LIBRARY', 'DRIVE_AUTO_POST'];
/** `minutes`: how often it writes down a round, as on the brand page. Null: it only writes when something changed, so it cannot be late. */
const CONTENT_AGENTS: Array<{ agent: string; label: string; modes: Mode[]; minutes: number | null; place: string }> = [
  { agent: 'NICHE', label: 'Niche agent', modes: HUMAN, minutes: 15, place: 'agent-niche' },
  { agent: 'REACH', label: 'Reach agent', modes: HUMAN, minutes: 60, place: 'agent-reach' },
  { agent: 'ENGAGE', label: 'Engagement agent', modes: HUMAN, minutes: 60, place: 'agent-engagement' },
  { agent: 'LEARNING', label: 'Learning agent', modes: ['AUTOMATED'], minutes: 60, place: 'agent-learning' },
  { agent: 'TIMING', label: 'Timing agent', modes: EVERY, minutes: 60, place: 'timing' },
  { agent: 'WATCHDOG', label: 'Watchdog', modes: EVERY, minutes: 60, place: 'review' },
  { agent: 'MANAGER', label: 'Manager agent', modes: EVERY, minutes: null, place: 'agent-manager' },
  { agent: 'TRENDS', label: 'Trend scout', modes: HUMAN, minutes: null, place: 'agents' },
];
/** What every content agent writes when a round broke (its own files). There is no separate status field. */
const BROKEN_ROUND = /This pass hit a problem/;

export function contentAgentHealth(last: { ranAt: Date; summary: string } | null, minutes: number | null, off: boolean, now: Date): AgentHealth {
  if (off) return 'OFF';
  if (!last) return 'NO_ROUND';
  if (minutes !== null && now.getTime() - last.ranAt.getTime() > minutes * 60_000 * 3 + 10 * 60_000) return 'LATE';
  if (BROKEN_ROUND.test(last.summary)) return 'FAILED';
  return minutes === null ? 'NO_SCHEDULE' : 'ON_TIME';
}

export function adAgentHealth(last: { status: string; startedAt: Date } | null, everyDays: number, off: boolean, now: Date): AgentHealth {
  if (off) return 'OFF';
  if (!last) return 'NO_ROUND';
  const age = now.getTime() - last.startedAt.getTime();
  if (last.status === 'RUNNING') return age > RUN_STUCK_MS ? 'FAILED' : 'WORKING';
  if (last.status !== 'DONE') return 'FAILED';
  return age > everyDays * 2 * DAY ? 'LATE' : 'ON_TIME';
}

const days = (value: string | undefined, usual: number) => Math.max(1, Number(value) || usual);
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const listed = (parts: string[]) => (parts.length < 2 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`);
const adsHref = (section: string, brandId?: string, place = '') => `/advertisements/${section}${brandId ? `?brand=${encodeURIComponent(brandId)}` : ''}${place && `#${place}`}`;

function enabledPlatforms(raw: string): string[] {
  try {
    const list: unknown = JSON.parse(raw);
    return Array.isArray(list) ? list.filter((p): p is string => typeof p === 'string') : [];
  } catch {
    return [];
  }
}

/** One source that cannot be read leaves its part N/A; the rest of the page still shows. */
async function attempt<T>(what: string, failed: string[], read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (err) {
    console.error('[management] could not read', what, err);
    failed.push(what);
    return null;
  }
}

export async function managementView(scope: ManagementScope, now = new Date()) {
  if (scope.ads && scope.ads.accountId !== scope.accountId) throw new AdAccessError();
  const brands = await prisma.brand.findMany({
    where: { accountId: scope.accountId, ...(scope.brandIds === 'ALL' ? {} : { id: { in: [...scope.brandIds] } }) },
    orderBy: [...BRAND_LIST_ORDER],
    select: { id: true, name: true, slug: true, contentMode: true, enabledPlatforms: true, timingAgent: true, autoPostPaused: true, driveFolderId: true, driveFolderName: true },
  });
  const ids = brands.map((b) => b.id);
  const mine = { brandId: { in: ids } };
  // The ads side gets exactly the same brands, never more.
  const ads: AdActor | null = scope.ads && {
    ...scope.ads,
    brandIds: scope.brandIds === 'ALL' ? scope.ads.brandIds : scope.ads.brandIds === 'ALL' ? ids : ids.filter((id) => scope.ads!.brandIds.includes(id)),
  };

  /** The brands whose ads this person may see. */
  const adIds = !ads ? [] : ads.brandIds === 'ALL' ? ids : ids.filter((id) => ads.brandIds.includes(id));

  const failed: string[] = [];
  const [videos, connections, dog, agentRuns, adsRead] = await Promise.all([
    attempt('videos', failed, () => readVideos(ids, now)),
    attempt('accounts', failed, () => new SocialConnectionService(undefined).listForBrands(ids)),
    attempt('watchdog', failed, () => watchdogView(scope.accountId, scope.brandIds === 'ALL' ? undefined : ids)),
    attempt('agents', failed, () => readAgentRuns(ids)),
    ads ? attempt('ads', failed, () => readAds(ads, adIds)) : null,
  ]);
  // A problem somebody pressed Hide on is still a problem.
  const cutOff = await attempt('connection checks', failed, () => prisma.watchdogIssue.findMany({ where: { accountId: scope.accountId, ...mine, kind: 'NOT_CONNECTED', resolvedAt: null }, select: { key: true } }));
  const brokenSignIns = new Set((cutOff ?? []).map((issue) => issue.key));

  const tasks: Task[] = [];
  const rooms = brands.map((brand): BrandRoom => {
    const page = `/brands/${brand.slug}`;
    const add = (task: Omit<Task, 'brandId' | 'brandName' | 'key'> & { key: string }) => tasks.push({ ...task, key: `${brand.id}:${task.key}`, brandId: brand.id, brandName: brand.name });
    const issues = (dog?.issues ?? []).filter((issue) => issue.brandId === brand.id && issue.kind !== 'AGENT_QUIET');

    // Videos
    const v = videos?.counts.get(brand.id) ?? null;
    for (const issue of issues) {
      add({ key: `dog:${issue.id}`, area: issue.kind === 'NOT_CONNECTED' ? 'ACCOUNTS' : issue.kind === 'COMMENT_FAILED' ? 'AGENTS' : 'VIDEOS', tone: issue.urgent ? 'urgent' : 'waiting', title: issue.title, detail: issue.detail, href: issue.href, action: 'Open', allowed: issue.kind === 'NOT_CONNECTED' ? scope.canSetUp : scope.canApprove });
    }
    if (v) {
      // The watchdog names each one from the last week. Older ones, and those it has not seen yet, are added here as a number.
      if (v.failed > 0 && !issues.some((issue) => issue.kind === 'POST_FAILED')) add({ key: 'failed', area: 'VIDEOS', tone: 'urgent', title: `${count(v.failed, 'video')} did not post`, detail: 'Open the brand to see why and try again.', href: `${page}#review`, action: 'Open', allowed: scope.canApprove });
      if (v.late > 0 && !issues.some((issue) => issue.kind === 'POST_LATE')) add({ key: 'late', area: 'VIDEOS', tone: 'urgent', title: `${count(v.late, 'video')} should have gone out already`, detail: 'The time chosen passed more than an hour ago.', href: `${page}#schedule`, action: 'Open', allowed: scope.canApprove });
      if (v.waiting > 0) add({ key: 'waiting', area: 'VIDEOS', tone: 'waiting', title: `${count(v.waiting, 'video')} to approve`, detail: 'Nothing goes out before a yes.', href: `${page}#review`, action: 'Review', allowed: scope.canApprove });
    }

    // Accounts
    const wanted = new Set<string>([...enabledPlatforms(brand.enabledPlatforms), ...(brand.contentMode === 'AUTOMATED' ? [] : ['GOOGLE_DRIVE'])]);
    const lines = connections
      ? (connections.get(brand.id) ?? [])
          .filter((c) => c.platform !== 'META_ADS' && (wanted.has(c.platform) || c.status !== 'NOT_CONNECTED'))
          .map((c): AccountLine => {
            // TikTok has no sign-in here: its posts are made by hand.
            if (c.platform === 'TIKTOK' && c.status !== 'CONNECTED') return { platform: c.platform, label: PLATFORM.TIKTOK, status: 'BY_HAND', since: null };
            const broken = c.status === 'CONNECTED' && brokenSignIns.has(`connection:${brand.id}:${c.platform}`);
            return { platform: c.platform, label: platformLabel(c.platform), status: broken ? 'FAILED' : c.status, since: c.connectedAt };
          })
      : null;
    const started = !!v && v.waiting + v.scheduled + v.unscheduled + v.late + v.failed + v.posted7d > 0;
    const named = new Set(issues.filter((issue) => issue.kind === 'NOT_CONNECTED').map((issue) => issue.key.split(':').pop()));
    const missing = (lines ?? []).filter((line) => wanted.has(line.platform) && line.status !== 'CONNECTED' && line.status !== 'BY_HAND' && !named.has(line.platform));
    const broke = missing.filter((line) => line.status === 'FAILED');
    if (broke.length > 0) add({ key: 'signin', area: 'ACCOUNTS', tone: 'urgent', title: `Sign in to ${listed(broke.map((l) => l.label))} again`, detail: 'The last sign-in did not work or has ended.', href: `${page}#accounts`, action: 'Connect', allowed: scope.canSetUp });
    const never = missing.filter((line) => line.status !== 'FAILED');
    // A brand nobody has started with is not a to-do.
    if (never.length > 0 && started) add({ key: 'connect', area: 'ACCOUNTS', tone: 'waiting', title: `Connect ${listed(never.map((l) => (l.status === 'CHOOSE_PAGE' ? 'a Facebook Page' : l.label)))}`, detail: 'This brand uses it, but it is not connected.', href: `${page}#accounts`, action: 'Connect', allowed: scope.canSetUp });
    const drive = { needed: brand.contentMode !== 'AUTOMATED', folder: brand.driveFolderId ? (brand.driveFolderName ?? 'Chosen') : null };
    if (drive.needed && !drive.folder && lines?.some((l) => l.platform === 'GOOGLE_DRIVE' && l.status === 'CONNECTED')) add({ key: 'folder', area: 'ACCOUNTS', tone: 'waiting', title: 'Choose a Drive folder', detail: 'Google Drive is signed in, but the engine does not know which folder to use.', href: `${page}#studio`, action: 'Choose', allowed: scope.canSetUp });

    // Ads
    const seesAds = adIds.includes(brand.id);
    const a = adsRead && seesAds ? adsLine(adsRead, connections?.get(brand.id) ?? null, brand.id, now) : null;
    if (a) {
      const setUp = !!ads && can(ads, 'accounts.manage');
      const say = (key: string, tone: 'urgent' | 'waiting', title: string, detail: string, href: string, action: string, allowed: boolean) => add({ key: `ads-${key}`, area: 'ADS', tone, title, detail, href, action, allowed });
      const last = 'The numbers here are from the last recorded read, which may not hold every ad.';
      if (a.health === 'SIGN_IN_FAILED' || (a.health === 'NOT_CONNECTED' && a.accounts.length > 0)) say('login', 'urgent', 'Facebook ads are not connected', a.readAt ? last : 'An ad account is chosen, but its ads cannot be read.', adsHref('accounts', brand.id, 'facebook-login'), 'Connect', setUp);
      if (a.health === 'NO_ACCESS') say('access', 'urgent', 'The ad account refuses access', 'The last check of the ad account failed.', adsHref('accounts', brand.id), 'Open', setUp);
      if (a.health === 'READ_FAILED') say('read', a.readAt && now.getTime() - a.readAt.getTime() <= ADS_STALE_MS ? 'waiting' : 'urgent', 'The last read of its ads failed', a.readAt ? last : 'Its ads have never been read.', adsHref('running', brand.id), 'Open', setUp);
      if (a.health === 'STALE') say('stale', 'urgent', 'Its ad numbers are old', 'Ads are normally read every hour.', adsHref('running', brand.id), 'Open', setUp);
      if (a.health === 'NO_ACCOUNT') say('account', 'waiting', 'Choose an ad account', 'Facebook ads are connected. The ad account is not chosen yet.', adsHref('accounts', brand.id), 'Choose', setUp);
      if (a.health === 'NOT_READ') say('first', 'waiting', 'Its ads have not been read yet', 'The ad account is chosen.', adsHref('running', brand.id), 'Open', setUp);
      if (a.notWorking) say('bad', 'urgent', `${count(a.notWorking, 'ad campaign')} not working`, 'Stopped by the platform, or seen without results.', adsHref('panel', brand.id, 'ads'), 'See why', true);
      if (a.toDecide > 0) say('decide', 'waiting', `${count(a.toDecide, 'ad suggestion')} to answer`, 'A yes or no teaches the agent. It changes no ad by itself.', adsHref('panel', brand.id, 'decisions'), 'Answer', can(ads!, 'campaigns.approve'));
      if (a.approvals > 0) say('approve', 'waiting', `${count(a.approvals, 'ad request')} to approve`, 'Whoever prepared an ad cannot approve it, unless the business allows that.', adsHref('approvals', brand.id), 'Review', can(ads!, 'campaigns.approve'));
      if (a.budgetRequests) say('budget', 'waiting', `${count(a.budgetRequests, 'budget request')} to approve`, 'Nothing is spent before a yes.', adsHref('approvals', brand.id), 'Review', can(ads!, 'budgets.approve'));
    }

    // Agents
    const agents = agentLines(brand, agentRuns, seesAds ? (adsRead ?? 'UNREAD') : null, a?.health === 'RECENT', page, now);
    const down = agents.filter((line) => line.health === 'FAILED' || line.health === 'LATE');
    if (down.length > 0) add({ key: 'agents', area: 'AGENTS', tone: 'waiting', title: down.length === 1 ? `${down[0]!.label} ${down[0]!.health === 'LATE' ? 'is late' : 'had a problem'}` : `${down.length} agents are late or had a problem`, detail: down.length === 1 ? 'It tries again by itself. Look if it stays like this.' : `${listed(down.map((line) => line.label))}.`, href: down.length === 1 ? down[0]!.href : `/management#agents-${brand.id}`, action: 'Look', allowed: true });

    const own = tasks.filter((task) => task.brandId === brand.id).sort((x, y) => RANK[x.tone] - RANK[y.tone]);
    const partial = [!videos && 'videos', (!connections || !cutOff) && 'accounts', !dog && 'watchdog', !agentRuns && 'agents', seesAds && !adsRead && 'ads'].filter((part): part is string => !!part);
    const hasAds = !!a && a.accounts.length > 0;
    const state: { tone: Tone; label: string } =
      own.length > 0
        ? { tone: own[0]!.tone, label: own[0]!.tone === 'urgent' ? `${count(own.filter((t) => t.tone === 'urgent').length, 'urgent thing')}` : `${own.length} waiting` }
        : partial.length > 0
          ? { tone: 'none', label: 'Partly unknown' }
          : started || hasAds
            ? // Ads that were not seen could still need somebody, so a brand with ads is never green.
              hasAds
              ? { tone: 'info', label: 'No known tasks' }
              : { tone: agents.some((line) => line.key === 'WATCHDOG' && line.health === 'ON_TIME') ? 'clear' : 'info', label: 'Nothing waits' }
            : { tone: 'none', label: 'Not started' };
    return { id: brand.id, name: brand.name, slug: brand.slug, ...state, tasks: own.length, autoPostPaused: brand.contentMode === 'DRIVE_AUTO_POST' && brand.autoPostPaused, partial, videos: v, accounts: lines, drive, ads: a, agents };
  });

  // The watchdog judges quiet agents over the whole business, so only people who see all of it are told.
  if (scope.brandIds === 'ALL') {
    for (const issue of dog?.issues ?? []) {
      if (issue.kind === 'AGENT_QUIET') tasks.push({ key: issue.id, area: 'AGENTS', tone: 'urgent', brandId: null, brandName: 'All brands', title: issue.title, detail: issue.detail, href: '/management#agents', action: 'Look', allowed: true });
    }
  }

  const wide = adsRead ? { ads: adsRead.approvals(null), budget: adsRead.budgetRequests(null) ?? 0 } : null;
  if (wide && wide.ads + wide.budget > 0) tasks.push({ key: 'wide', area: 'ADS', tone: 'waiting', brandId: null, brandName: 'Whole business', title: `${count(wide.ads + wide.budget, 'ad request')} to approve`, detail: 'Not tied to one brand.', href: adsHref('approvals'), action: 'Review', allowed: can(ads!, wide.budget ? 'budgets.approve' : 'campaigns.approve') });

  const shared = adsRead ? sharedAccounts(adsRead, brands, scope.brandIds === 'ALL' && seesAllBrands(ads!)) : null;
  for (const account of shared ?? []) {
    const allowed = can(ads!, 'accounts.manage');
    if (account.kind === 'NO_BRAND') tasks.push({ key: `account:${account.id}`, area: 'ADS', tone: 'waiting', brandId: null, brandName: 'No brand', title: `Give "${account.name}" a brand`, detail: 'This ad account is not read until it belongs to a brand.', href: account.href, action: 'Choose', allowed });
    else if (account.unsorted) tasks.push({ key: `account:${account.id}`, area: 'ADS', tone: 'waiting', brandId: null, brandName: 'Shared ad account', title: `${count(account.unsorted, 'ad campaign')} in "${account.name}" not sorted`, detail: 'The name does not say which brand, so no brand is given its numbers here.', href: account.href, action: 'Sort', allowed });
  }

  const area: Task['area'][] = ['VIDEOS', 'ACCOUNTS', 'ADS', 'AGENTS'];
  tasks.sort((x, y) => RANK[x.tone] - RANK[y.tone] || area.indexOf(x.area) - area.indexOf(y.area) || x.brandName.localeCompare(y.brandName));
  rooms.sort((x, y) => RANK[x.tone] - RANK[y.tone] || y.tasks - x.tasks);
  return { at: now, scope: { canApprove: scope.canApprove, adsOn: !!scope.ads }, tasks, brands: rooms, next: videos?.next ?? null, watchdogAt: dog?.checkedAt ?? null, shared, failed };
}
export type ManagementView = Awaited<ReturnType<typeof managementView>>;

// ── Videos ───────────────────────────────────────────────────────────────

async function readVideos(ids: string[], now: Date) {
  const brandId = { in: ids };
  const lateBefore = new Date(now.getTime() - LATE_POST_MS);
  const [byStatus, ahead, late, noTime, posted, next] = await Promise.all([
    prisma.contentItem.groupBy({ by: ['brandId', 'status'], where: { brandId, status: { in: ['PENDING_APPROVAL', 'FAILED'] } }, _count: { _all: true } }),
    prisma.contentItem.groupBy({ by: ['brandId'], where: { brandId, status: 'APPROVED', scheduledFor: { gte: lateBefore } }, _count: { _all: true }, _min: { scheduledFor: true } }),
    prisma.contentItem.groupBy({ by: ['brandId'], where: { brandId, status: 'APPROVED', scheduledFor: { lt: lateBefore } }, _count: { _all: true } }),
    prisma.contentItem.groupBy({ by: ['brandId'], where: { brandId, status: 'APPROVED', scheduledFor: null }, _count: { _all: true } }),
    prisma.publishLog.findMany({ where: { publishedAt: { gte: new Date(now.getTime() - 7 * DAY), lte: now }, contentItem: { brandId } }, select: { contentItem: { select: { brandId: true } } } }),
    prisma.contentItem.findMany({ where: { brandId, status: 'APPROVED', scheduledFor: { gte: now } }, orderBy: { scheduledFor: 'asc' }, take: NEXT_SHOWN, select: { id: true, topic: true, platform: true, scheduledFor: true, brand: { select: { name: true, slug: true } } } }),
  ]);
  const of = (rows: Array<{ brandId: string; _count: { _all: number } }>, id: string) => rows.find((row) => row.brandId === id)?._count._all ?? 0;
  const status = (name: string) => byStatus.filter((row) => row.status === name);
  const counts = new Map(
    ids.map((id): [string, VideoCounts] => [
      id,
      {
        waiting: of(status('PENDING_APPROVAL'), id),
        failed: of(status('FAILED'), id),
        scheduled: of(ahead, id),
        unscheduled: of(noTime, id),
        late: of(late, id),
        posted7d: posted.filter((row) => row.contentItem.brandId === id).length,
        nextAt: ahead.find((row) => row.brandId === id)?._min.scheduledFor ?? null,
      },
    ]),
  );
  return { counts, next: next.map((item) => ({ id: item.id, title: item.topic, platform: platformLabel(item.platform), at: item.scheduledFor!, brandName: item.brand.name, href: `/brands/${item.brand.slug}#schedule` })) };
}

// ── Agents ───────────────────────────────────────────────────────────────

async function readAgentRuns(ids: string[]) {
  const newest = await prisma.agentRun.groupBy({ by: ['brandId', 'agent'], where: { brandId: { in: ids } }, _max: { ranAt: true } });
  const wanted = newest.flatMap((row) => (row._max.ranAt ? [{ brandId: row.brandId, agent: row.agent, ranAt: row._max.ranAt }] : []));
  const rows = wanted.length ? await prisma.agentRun.findMany({ where: { OR: wanted }, select: { brandId: true, agent: true, ranAt: true, summary: true } }) : [];
  return new Map(rows.map((row) => [`${row.brandId}:${row.agent}`, row]));
}

function agentLines(brand: { id: string; contentMode: string; timingAgent: boolean }, runs: Awaited<ReturnType<typeof readAgentRuns>> | null, ads: AdsRead | 'UNREAD' | null, adsFresh: boolean, page: string, now: Date): AgentLine[] {
  const content = CONTENT_AGENTS.filter((spec) => spec.modes.includes(brand.contentMode as Mode)).map((spec): AgentLine => {
    const last = runs?.get(`${brand.id}:${spec.agent}`) ?? null;
    return { key: spec.agent, label: spec.label, health: runs ? contentAgentHealth(last, spec.minutes, spec.agent === 'TIMING' && !brand.timingAgent, now) : 'UNKNOWN', lastAt: last?.ranAt ?? null, note: last?.summary ?? null, fresh: null, href: `${page}#${spec.place}` };
  });
  if (!ads) return content;
  const helpers = AD_AGENTS.map((agent): AgentLine => {
    const place = { key: agent, label: AD_AGENT_INFO[agent].label, href: adsHref('agents', brand.id, agent.toLowerCase()) };
    if (ads === 'UNREAD') return { ...place, health: 'UNKNOWN', lastAt: null, note: null, fresh: null };
    const last = ads.agentRuns.get(`${brand.id}:${agent}`) ?? null;
    const every = agent === 'PERFORMANCE' ? days(process.env.AD_PERF_INTERVAL_DAYS, 2) : days(process.env.AD_AGENT_INTERVAL_DAYS, 7);
    const health = adAgentHealth(last, every, ads.agentsOff.has(brand.id), now);
    return {
      ...place,
      // The coach only runs where ad numbers arrive, so without them it is not late.
      health: agent === 'PERFORMANCE' && health === 'LATE' && !adsFresh ? 'NO_SCHEDULE' : health,
      lastAt: last?.finishedAt ?? last?.startedAt ?? null,
      // Its own note can name costs or a raw error, so the page only links to it.
      note: null,
      fresh: ads.fresh.get(`${brand.id}:${agent}`) ?? 0,
    };
  });
  return [...content, ...helpers];
}

// ── Ads ──────────────────────────────────────────────────────────────────

/** Through the ads module's own services, so its brand and role checks apply. Never asks the ad platform whether a login works. */
async function readAds(actor: AdActor, ids: string[]) {
  const brandId = { in: ids };
  const [running, own, approvals, decisions, runGroups, insights, switches] = await Promise.all([
    runningAds(actor, { platforms: AD_PLATFORM_KEYS, checkLogins: false, judge: judgeCampaign }),
    listAdAccounts(actor),
    // Counted here because listApprovals stops at the newest 100. Same business and brands.
    prisma.adApprovalRequest.groupBy({ by: ['brandId', 'kind'], where: { accountId: actor.accountId, status: 'PENDING', OR: [{ brandId }, ...(seesAllBrands(actor) ? [{ brandId: null }] : [])] }, _count: { _all: true } }),
    prisma.adDecision.groupBy({ by: ['brandId'], where: { accountId: actor.accountId, brandId, status: 'SUGGESTED' }, _count: { _all: true } }),
    prisma.adAgentRun.groupBy({ by: ['brandId', 'agent'], where: { accountId: actor.accountId, brandId }, _max: { startedAt: true } }),
    prisma.adInsight.groupBy({ by: ['brandId', 'agent'], where: { accountId: actor.accountId, brandId, status: 'NEW' }, _count: { _all: true } }),
    prisma.adAgentBrand.findMany({ where: { accountId: actor.accountId, brandId, enabled: false }, select: { brandId: true } }),
  ]);
  const accountIds = [...new Set([...running.flatMap((view) => view.accounts.map((a) => a.adAccountId)), ...own.map((a) => a.id)])];
  const wanted = runGroups.flatMap((row) => (row._max.startedAt ? [{ brandId: row.brandId, agent: row.agent, startedAt: row._max.startedAt }] : []));
  const [accounts, syncs, agentRuns] = await Promise.all([
    prisma.adAccount.findMany({ where: { id: { in: accountIds }, accountId: actor.accountId, removedAt: null }, orderBy: { name: 'asc' }, select: { id: true, name: true, platform: true, brandId: true, campaignCodes: true, status: true, lastSyncAt: true } }),
    Promise.all(accountIds.map((adAccountId) => prisma.adSyncRun.findFirst({ where: { adAccountId, accountId: actor.accountId }, orderBy: { startedAt: 'desc' }, select: { adAccountId: true, status: true, startedAt: true } }))),
    wanted.length ? prisma.adAgentRun.findMany({ where: { OR: wanted }, select: { brandId: true, agent: true, status: true, startedAt: true, finishedAt: true } }) : [],
  ]);
  // The login that reads an account is its home brand's, which may be a brand this person cannot see: only yes or no is used.
  const homes = [...new Set(accounts.flatMap((a) => (a.brandId ? [a.brandId] : [])))];
  const logins = homes.length ? await prisma.socialConnection.findMany({ where: { platform: 'META_ADS', status: 'CONNECTED', brandId: { in: homes }, brand: { accountId: actor.accountId } }, select: { brandId: true } }) : [];
  const money = can(actor, 'budgets.view');
  return {
    running: new Map(running.map((view) => [view.brandId, view])),
    accounts: new Map(accounts.map((a) => [a.id, a])),
    syncs: new Map(syncs.flatMap((run) => (run ? [[run.adAccountId, run] as const] : []))),
    approvals: (brand: string | null) => approvals.filter((row) => row.brandId === brand && row.kind !== 'BUDGET').reduce((sum, row) => sum + row._count._all, 0),
    // Budget requests are money, so they are not even counted for people who may not see budgets.
    budgetRequests: (brand: string | null) => (money ? approvals.filter((row) => row.brandId === brand && row.kind === 'BUDGET').reduce((sum, row) => sum + row._count._all, 0) : null),
    decisions: new Map(decisions.map((row) => [row.brandId, row._count._all])),
    agentRuns: new Map(agentRuns.map((run) => [`${run.brandId}:${run.agent}`, run])),
    fresh: new Map(insights.map((row) => [`${row.brandId}:${row.agent as AdAgent}`, row._count._all])),
    agentsOff: new Set(switches.map((row) => row.brandId)),
    signedIn: new Set(logins.map((row) => row.brandId)),
  };
}
type AdsRead = Awaited<ReturnType<typeof readAds>>;

function adsLine(read: AdsRead, connections: SocialConnectionView[] | null, brandId: string, now: Date): AdsLine {
  const view: RunningBrandView | undefined = read.running.get(brandId);
  const accounts = (view?.accounts ?? []).flatMap((a) => {
    const row = read.accounts.get(a.adAccountId);
    return row ? [{ row, view: a, sync: read.syncs.get(row.id) ?? null }] : [];
  });
  const login = connections?.find((c) => c.platform === 'META_ADS')?.status ?? 'NOT_CONNECTED';
  const meta = accounts.filter((a) => a.row.platform === 'META');
  const reads = accounts.map((a) => a.row.lastSyncAt);
  const readAt = reads.length > 0 && reads.every((at): at is Date => at !== null) ? new Date(Math.min(...reads.map((at) => at!.getTime()))) : null;
  const usable = accounts.filter((a) => a.row.status !== 'DISABLED');
  const anyFailed = usable.some((a) => a.sync && (a.sync.status === 'FAILED' || (a.sync.status === 'RUNNING' && now.getTime() - a.sync.startedAt.getTime() > 15 * 60_000)));

  let health: AdsHealth = 'RECENT';
  if (accounts.length === 0) health = login === 'CONNECTED' ? 'NO_ACCOUNT' : login === 'FAILED' ? 'SIGN_IN_FAILED' : 'NOT_CONNECTED';
  else if (usable.length === 0) health = 'SWITCHED_OFF';
  else if (meta.some((a) => a.row.status !== 'DISABLED' && !read.signedIn.has(a.row.brandId!))) health = 'NOT_CONNECTED';
  else if (usable.some((a) => a.row.status === 'ACCESS_ERROR')) health = 'NO_ACCESS';
  else if (anyFailed) health = 'READ_FAILED';
  else if (!readAt) health = 'NOT_READ';
  else if (now.getTime() - readAt.getTime() > ADS_STALE_MS) health = 'STALE';

  const campaigns = accounts.flatMap((a) => a.view.campaigns).filter((c) => !c.unsorted);
  const known = accounts.some((a) => a.row.lastSyncAt !== null);
  return {
    health,
    accounts: accounts.map(({ row }) => ({ id: row.id, name: row.name, platform: isAdPlatform(row.platform) ? AD_PLATFORMS[row.platform].label : row.platform, shared: Object.keys(parseCodes(row.campaignCodes)).length > 0, readAt: row.lastSyncAt })),
    readAt,
    running: known ? campaigns.filter((c) => c.verdict!.state !== 'OFF').length : null,
    notWorking: known ? campaigns.filter((c) => c.verdict!.state === 'NOT_WORKING' || c.verdict!.state === 'PROBLEM').length : null,
    toDecide: read.decisions.get(brandId) ?? 0,
    approvals: read.approvals(brandId),
    budgetRequests: read.budgetRequests(brandId),
  };
}

function sharedAccounts(read: AdsRead, brands: Array<{ id: string; name: string }>, seesAll: boolean): SharedAdAccount[] {
  const nameOf = new Map(brands.map((b) => [b.id, b.name]));
  return [...read.accounts.values()].flatMap((row): SharedAdAccount[] => {
    const base = { id: row.id, name: row.name, platform: isAdPlatform(row.platform) ? AD_PLATFORMS[row.platform].label : row.platform, readAt: row.lastSyncAt };
    if (!row.brandId) return seesAll ? [{ ...base, kind: 'NO_BRAND', brands: [], others: false, unsorted: null, href: adsHref('accounts') }] : [];
    const users = [...new Set([row.brandId, ...Object.values(parseCodes(row.campaignCodes))])];
    if (Object.keys(parseCodes(row.campaignCodes)).length === 0) return [];
    // Unsorted ads are kept with the home brand. Somebody who may not see that brand is not told their number.
    const home = nameOf.has(row.brandId);
    const unsorted = read.running.get(row.brandId)?.accounts.find((a) => a.adAccountId === row.id)?.campaigns.filter((c) => c.unsorted && !c.gone).length ?? 0;
    return [{ ...base, kind: 'SHARED', brands: users.flatMap((id) => nameOf.get(id) ?? []), others: !seesAll && users.some((id) => !nameOf.has(id)), unsorted: home && row.lastSyncAt ? unsorted : null, href: adsHref('accounts', home ? row.brandId : users.find((id) => nameOf.has(id))) }];
  });
}
