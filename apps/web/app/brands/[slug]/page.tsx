import { notFound } from 'next/navigation';
import { prisma, socialConnectionService, moodboardService, listDriveFolders, driveFolderNamesById, brandDriveFolders, listOffTopicDriveClips, bestTimeService, agentStatus, driveScanProgress, OUTREACH_POSTS_PER_DAY, AUTO_OUTREACH_PER_DAY, commentPayoff, ownerVoiceView, guideView, experimentsView, trendsView, brandTwins } from '@baza/api';
import type { FacebookPageOption } from '@baza/api';
import type { Platform } from '@baza/shared';
import { BrandEngine } from '../../brand-engine';
import { BrandTabLinks, type BrandTab } from '../../brand-tabs';
import { StoriesRow } from '../../stories-row';
import { buildStoryGroups } from '../../story-groups';
import { SiteNav } from '../../site-nav';
import { BrandAvatar, Icon, PlatformMarks } from '../../icons';
import { requirePermission } from '../../../lib/account-context';
import { tryAdActor } from '../../../lib/ad-actor';
import { OpenCards } from '../../open-cards';
import { advertisementsEnabled, brandAgentBadge } from '@baza/api/advertisements';

export const dynamic = 'force-dynamic';
// The "Brainstorm ideas now" and "Render" server actions run a full
// script-write + (optional Drive-clip download) + ffmpeg render — well
// past the platform's default serverless timeout. 60s was the max allowed
// on Vercel Hobby; now that this project is on Vercel Pro (up to 300s),
// raised to give the new Drive-clip download step (drive-source.ts) real
// headroom alongside everything else already in that one render step.
// 2026-12-17: the clip editor now saves videos up to 3 minutes long; with
// fluid compute on Pro a request may run up to 800 s, which a 3-minute clip
// with colour needs on one CPU (~6 min measured).
export const maxDuration = 800;

export default async function BrandEnginePage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ error?: string; notice?: string; manage?: string; connectLink?: string; connectPlatform?: string }>;
}) {
  const { slug } = await params;
  const { error, notice, manage, connectLink, connectPlatform } = await searchParams;
  // Signed-out visitors go to /login before anything is read.
  const { accountId: requestAccountId, name: signedInAs } = await requirePermission('view');

  const brand = await prisma.brand.findUnique({
    where: { slug },
    include: {
      contentItems: {
        orderBy: { createdAt: 'desc' },
        include: { activityLog: { orderBy: { createdAt: 'asc' } }, publishLogs: { orderBy: { publishedAt: 'asc' } } },
      },
    },
  });
  if (!brand) notFound();
  // Not just a lookup by slug: a brand belongs to exactly one Account, and
  // slugs are derived from a brand's own name — guessable, not secret — so
  // without this check any tenant could open another business's brand page
  // by URL alone. Matches it against whichever Account the current request
  // resolves to (the signed-in business, or the owner's house account under
  // the admin sign-in; nobody signed in goes to /login) and 404s rather than
  // leaking that the brand exists.
  if (brand.accountId !== requestAccountId) notFound();

  // A sign-in finished in another browser or on another device never comes
  // back through this one, so unfinished ones are re-checked here. Capped
  // so a slow answer cannot hold the page up.
  await Promise.race([
    socialConnectionService.refreshPending(brand.id).catch(() => undefined),
    new Promise((resolve) => setTimeout(resolve, 4000)),
  ]);

  const [allConnections, moodboard] = await Promise.all([
    socialConnectionService.listForBrand(brand.id),
    moodboardService.get(brand.id),
  ]);
  // "Facebook ads" is only offered while Advertisements is switched on.
  const connections = advertisementsEnabled() ? allConnections : allConnections.filter((conn) => conn.platform !== 'META_ADS');

  // Once the business is signed in to Facebook, this brand picks its Page
  // from the ones that sign-in manages. Capped, and a failure only means
  // the picker says so — the rest of the page still loads.
  const facebook = connections.find((conn) => conn.platform === 'FACEBOOK');
  let facebookPages: FacebookPageOption[] | null = null;
  if (facebook && (facebook.status === 'CHOOSE_PAGE' || facebook.status === 'CONNECTED')) {
    facebookPages = await Promise.race([
      socialConnectionService.listFacebookPages(brand.accountId).catch(() => null),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 6000)),
    ]);
  }

  // Only worth the extra Composio round-trip once Drive is actually
  // connected — otherwise the edit form just falls back to a manual field.
  const driveConnection = await socialConnectionService.getConnectedAccount(brand.id, 'GOOGLE_DRIVE');
  const driveFolders = driveConnection
    ? await listDriveFolders(brand.slug, driveConnection.composioConnectedAccountId)
    : [];
  // Folders the brand uses whose names are neither saved nor in that short list: looked up one by one, so the page shows names, not ids.
  const unnamed = brandDriveFolders(brand).filter((f) => !f.name && f.id !== 'root' && !driveFolders.some((d) => d.id === f.id));
  if (driveConnection && unnamed.length > 0) {
    driveFolders.push(...(await driveFolderNamesById(brand.slug, driveConnection.composioConnectedAccountId, unnamed.map((f) => f.id))));
  }

  // Human Studio only: the clips the niche check kept out of the review queue.
  const offTopicClips = brand.contentMode === 'DRIVE_LIBRARY' ? await listOffTopicDriveClips(brand.id) : [];
  // …and the ones a "Reshuffle" set aside, which come back once the folder has nothing newer.
  const parkedClips =
    brand.contentMode === 'DRIVE_LIBRARY' ? await prisma.driveSourceClip.count({ where: { brandId: brand.id, status: 'SHUFFLED' } }) : 0;

  // …and how far the search through the folders inside the brand's main Drive folder has got.
  const driveScan =
    brand.contentMode === 'DRIVE_LIBRARY' && brand.driveFolderId && brand.driveFolderId !== 'root'
      ? await driveScanProgress(brand.id).catch(() => null)
      : null;

  const enabledPlatforms: Platform[] = JSON.parse(brand.enabledPlatforms);
  // What the timing agent believes about this brand's accounts, and the
  // next strong free time on each platform (prefills "Post at").
  const [bestTimes, suggestedTimes, timingAgent, nicheAgent, learningAgent, reachAgent, engageAgent, managerAgent, voice, guide, tests, trends, trendAgent, twins, talk] = await Promise.all([
    bestTimeService.viewsForBrand(brand),
    bestTimeService.suggestTimes(brand, [...new Set(brand.contentItems.filter((item) => item.status === 'PENDING_APPROVAL').map((item) => item.platform as Platform))]),
    // What the two background agents last did here — the "on duty" strips.
    agentStatus(brand.id, 'TIMING').catch(() => null),
    brand.contentMode === 'DRIVE_LIBRARY' ? agentStatus(brand.id, 'NICHE').catch(() => null) : Promise.resolve(null),
    brand.contentMode === 'AUTOMATED' ? agentStatus(brand.id, 'LEARNING').catch(() => null) : Promise.resolve(null),
    brand.contentMode === 'DRIVE_LIBRARY' ? agentStatus(brand.id, 'REACH').catch(() => null) : Promise.resolve(null),
    brand.contentMode === 'DRIVE_LIBRARY' ? agentStatus(brand.id, 'ENGAGE').catch(() => null) : Promise.resolve(null),
    agentStatus(brand.id, 'MANAGER').catch(() => null),
    // What the writers learned from wording changed by hand. Auto Post has no review, so nothing to learn from.
    brand.contentMode === 'DRIVE_AUTO_POST' ? Promise.resolve(null) : ownerVoiceView(brand.id).catch(() => null),
    brand.contentMode === 'DRIVE_LIBRARY' ? guideView(brand.id).catch(() => null) : Promise.resolve(null),
    brand.contentMode === 'DRIVE_LIBRARY' && brand.audience !== 'MADE_FOR_KIDS' ? experimentsView(brand.id).catch(() => null) : Promise.resolve(null),
    brand.contentMode === 'DRIVE_LIBRARY' && brand.audience !== 'MADE_FOR_KIDS' ? trendsView(brand.id).catch(() => null) : Promise.resolve(null),
    brand.contentMode === 'DRIVE_LIBRARY' ? agentStatus(brand.id, 'TRENDS').catch(() => null) : Promise.resolve(null),
    // Waiting and booked videos that look like one this brand already has.
    brandTwins(brand.id).catch(() => ({})),
    // The engagement agent's drafts (replies and outreach) for the "Talk with people" panel.
    brand.contentMode === 'DRIVE_LIBRARY'
      ? Promise.all([
          prisma.engagementTask.findMany({ where: { brandId: brand.id, status: { in: ['DRAFT', 'FAILED'] } }, orderBy: { createdAt: 'desc' }, take: 40 }),
          prisma.engagementTask.findMany({ where: { brandId: brand.id, status: { in: ['POSTED', 'DONE_BY_HAND'] } }, orderBy: { decidedAt: 'desc' }, take: 5 }),
          prisma.engagementTask.count({
            where: { brandId: brand.id, kind: 'OUTREACH', platform: 'YOUTUBE', status: 'POSTED', decidedAt: { gte: new Date(Date.now() - 86_400_000) } },
          }),
          commentPayoff(brand.id).catch(() => null),
        ])
          .then(([open, recent, outreachToday, payoff]) => ({ open, recent, outreachToday, payoff, outreachCap: OUTREACH_POSTS_PER_DAY, autoEngage: brand.autoEngage, autoPerDay: AUTO_OUTREACH_PER_DAY }))
          .catch(() => null)
      : Promise.resolve(null),
  ]);
  const countOf = (...statuses: string[]) => brand.contentItems.filter((item) => statuses.includes(item.status)).length;
  const tabs: BrandTab[] = [
    { id: 'review', label: 'Review', icon: 'eye', count: countOf('PENDING_APPROVAL') },
    { id: 'schedule', label: 'Schedule', icon: 'calendar', count: countOf('APPROVED') },
    { id: 'studio', label: 'Studio', icon: 'sparkles', count: countOf('SCRIPT_READY') },
    { id: 'history', label: 'History', icon: 'clock', alert: countOf('FAILED') > 0 },
    { id: 'setup', label: 'Setup', icon: 'sliders' },
  ];
  // The home page's "Edit" link opens straight on the settings.
  const initialTab = manage === '1' ? 'setup' : 'review';
  const storyGroups = buildStoryGroups(brand.contentItems);
  const MODE: Record<string, { label: string; icon: 'film' | 'sparkles' | 'bolt' }> = {
    DRIVE_LIBRARY: { label: 'Human Studio', icon: 'film' },
    AUTOMATED: { label: 'Ai Studio', icon: 'sparkles' },
    DRIVE_AUTO_POST: { label: 'Auto Post', icon: 'bolt' },
  };
  const mode = MODE[brand.contentMode] ?? MODE.AUTOMATED!;
  // Only when Advertisements is switched on, and only for someone who may
  // see this brand there. A failure here never holds the brand page up.
  const adActor = await tryAdActor().catch(() => null);
  const agentBadge = adActor ? await brandAgentBadge(adActor, brand.id).catch(() => null) : null;

  return (
    <div className="wrap has-tabbar">
      <SiteNav crumb={brand.name} links={[]} tabs={<BrandTabLinks tabs={tabs} initial={initialTab} variant="top" />} />

      <header className="hero brand-hero">
        <BrandAvatar slug={brand.slug} name={brand.name} size={68} />
        <div className="hero-copy">
          <div className="eyebrow">
            <a href="/">
              <Icon name="arrow" size={13} className="flip" /> All brands
            </a>
          </div>
          <h1>{brand.name}</h1>
          <div className="hero-chips">
            <span className="tag is-accent">
              <Icon name={mode.icon} size={13} /> {mode.label}
            </span>
            <span className="tag">{brand.audience === 'MADE_FOR_KIDS' ? 'Made for kids' : 'General audience'}</span>
            <span className="tag">{brand.niche}</span>
            <a className="tag tag-link" href="#accounts" title="Connect or check this brand's accounts in Setup">
              <Icon name="link" size={13} />
              Accounts
              <PlatformMarks platforms={enabledPlatforms} />
            </a>
            {agentBadge && (
              <a
                className="tag tag-link"
                href={`/advertisements/agents?brand=${encodeURIComponent(brand.id)}`}
                title="Ad ideas, best practices and competitor notes from the AI agents"
              >
                <Icon name="sparkles" size={13} />
                Ad agents{agentBadge.newCount > 0 ? ` · ${agentBadge.newCount} new` : ''}
              </a>
            )}
          </div>
        </div>
      </header>

      {error && <div className="error-banner">{error}</div>}
      {notice && <div className="notice-banner">{notice}</div>}
      {!socialConnectionService.isConfigured && (
        <div className="info-banner">
          Social connections aren&apos;t live yet — set <code>COMPOSIO_API_KEY</code> on this deployment. Until
          then, Connect buttons below will show an error.
        </div>
      )}

      <StoriesRow id={`stories-${brand.slug}`} groups={storyGroups} />

      <OpenCards links={false} />
      <BrandEngine
        brand={brand}
        initialTab={initialTab}
        signedInAs={signedInAs}
        connections={connections}
        connectLink={safeConnectLink(connectLink, connectPlatform)}
        facebookPages={facebookPages}
        bestTimes={bestTimes}
        suggestedTimes={suggestedTimes}
        timingAgent={timingAgent}
        nicheAgent={nicheAgent}
        learningAgent={learningAgent}
        reachAgent={reachAgent}
        engageAgent={engageAgent}
        managerAgent={managerAgent}
        voice={voice}
        guide={guide}
        tests={tests}
        trends={trends}
        twins={twins}
        trendNote={trendAgent?.recent[0]?.summary ?? null}
        talk={talk}
        moodboard={moodboard}
        driveFolders={driveFolders}
        offTopicClips={offTopicClips}
        parkedClips={parkedClips}
        driveScan={driveScan}
      />

      <nav className="tabbar" aria-label="Sections of this brand">
        <BrandTabLinks tabs={tabs} initial={initialTab} variant="bottom" />
      </nav>
    </div>
  );
}

/**
 * The sign-in link shown after "Sign-in link" is pressed arrives in the
 * address bar, so it is only shown when it really is a link to the
 * connection service and names a known platform.
 */
function safeConnectLink(link: string | undefined, platform: string | undefined): { url: string; platform: string } | null {
  if (!link || !platform) return null;
  if (!['YOUTUBE', 'INSTAGRAM', 'FACEBOOK', 'TIKTOK', 'GOOGLE_DRIVE'].includes(platform)) return null;
  try {
    const url = new URL(link);
    if (url.protocol !== 'https:') return null;
    if (url.hostname !== 'composio.dev' && !url.hostname.endsWith('.composio.dev')) return null;
    return { url: url.toString(), platform };
  } catch {
    return null;
  }
}
