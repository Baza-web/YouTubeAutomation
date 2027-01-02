import type { ReactNode } from 'react';
import type { AgentStatus, BestTimeView, ConnectablePlatform, DriveScanProgress, FacebookPageOption, SocialConnectionView } from '@baza/api';
import {
  SKILL_PACKS,
  suggestPublishTime,
  toDatetimeLocalUtc,
  DRIVE_PULL_LIMIT,
  PER_FOLDER_LIMIT,
  TASTE_REFRESH_EVERY,
  parseClipTaste,
  parsePerformanceNotes,
  parseReachCheck,
  parseReachNotes,
  MIN_POSTS_TO_LEARN,
  parseSkippedTopics,
  isAiVideoConfigured,
  aiVideoProviderName,
  MAX_CAPTION_CHARS,
  MAX_CAPTION_NOTES_CHARS,
  TIME_ZONE_CHOICES,
  WEEKDAY_NAMES,
  formatLocal,
  localParts,
  timeZoneLabel,
  brandDriveFolders,
  parseExtraDriveFolders,
  isYouTubeDailyLimit,
  parseBrandMemory,
  FREEDOM,
} from '@baza/api';
import type { Platform } from '@baza/shared';
import { PLATFORMS, PLACEMENT_OPTIONS, brandDefaultPlacements, placementLabel, resolvePlacements } from '@baza/shared';
import type { ActivityLogEntry, Brand, ContentItem, Moodboard, PublishLog } from '@prisma/client';

type Twin = import('@baza/api').Twin;
type ContentItemWithTrail = ContentItem & { activityLog: ActivityLogEntry[]; publishLogs: PublishLog[] };

/** What a video card needs to know about its brand's posting plan. */
interface PostingContext {
  timeZone: string;
  gapHours: number;
  agentOn: boolean;
  defaultPlacements: string | null;
  /** The timing agent's next strong free time per platform. */
  suggested: Partial<Record<Platform, Date>>;
  /** Default look for "Make motion version": cream and gold for the jewellery skill pack. */
  motionTheme: 'bold' | 'elegant';
  /** Human Studio: the socials one approval can send a video to, each with why it cannot be picked (null = it can). */
  destinations: DestinationChoice[];
  /** Videos that came out of one approval, keyed by the item that was reviewed. */
  family: Record<string, Array<{ id: string; platform: string; status: string }>>;
  /** When a video was ticked off as posted on TikTok by hand, keyed like `family` so every card of that video agrees. */
  tiktokByHand: Record<string, Date>;
  /** Videos that look like the same thing as another of this brand (schedule/double-booking.ts), by item. */
  twins: Record<string, Twin[]>;
  /** The waiting cards on this page, which can be linked to. */
  onPage: Set<string>;
}

interface DestinationChoice {
  platform: Platform;
  /** The connected account's own name, when there is one. */
  account: string | null;
  /** Why it cannot be added to a video here; null = it can. */
  off: string | null;
}

const PLATFORM_NAME: Record<string, string> = { YOUTUBE: 'YouTube', INSTAGRAM: 'Instagram', FACEBOOK: 'Facebook', TIKTOK: 'TikTok' };

const utcStamp = (date: Date) => `${date.toISOString().replace('T', ' ').slice(0, 16)} UTC`;

const ROLE_ICON: Record<string, IconName> = {
  'Content Creator': 'pencil',
  Manager: 'eye',
  'Video Editor': 'film',
  CFO: 'chart',
  CEO: 'check',
  Publishing: 'send',
  'Timing Agent': 'clock',
  'Niche Agent': 'gem',
  'Double-post Watch': 'eye',
};

/** How long after a reject the page keeps showing "loading the next clip" and re-checking for it. */
const REFILL_WINDOW_MS = 150_000;
import {
  updateBrand,
  deleteBrand,
  createContent,
  decideApproval,
  publishContent,
  retryPublishContent,
  withdrawApproval,
  disconnectSocialConnection,
  setFacebookPage,
  signOutOfFacebook,
  saveMoodboard,
  brainstormIdeas,
  applySkillPack,
  setAiVideo,
  useAiClip,
  editContent,
  regenerateCaption,
  saveCaption,
  includeOffTopicClip,
  removeOffNicheClips,
  keepFlaggedClip,
  renderContent,
  syncDriveNow,
  regenerateDriveClip,
  toggleAutoPostPaused,
  useMyScheduledTime,
  changePostTime,
  savePostingPlan,
  researchBestTimes,
  markTikTokByHand,
  setEarnedFreedom,
} from './actions';
import { CONNECTION_LABEL, STATUS_LABEL } from './labels';
import { DriveFolderBrowser } from './drive-folder-browser';
import { EditInStudio } from './edit-in-studio';
import { MotionVideoButton } from './motion-video-button';
import { ClipEditor } from './clip-editor';
import { CopyCaption, VideoForTikTok } from './tiktok-by-hand';
import { TIKTOK_HAND_STATUSES, tiktokFileName, tiktokHandPostedAt } from './tiktok-hand-mark';
import { parseClipEdit } from './clip-edit-types';
import { Icon, PlatformMarks, type IconName } from './icons';
import { TalkPanel } from './talk-panel';
import { VoicePanel } from './voice-panel';
import { GuidePanel } from './guide-panel';
import { TestsPanel } from './tests-panel';
import { TrendsPanel } from './trends-panel';
import { Can, DecidedBy, GatedForm } from './gate';
import type { EngagementTask } from '@prisma/client';
import { SubmitButton, AutoRefresh, CopyLink } from './ui';
import { currentViewer, viewerCan } from '../lib/account-context';
import { ScheduleBoard, SlotTime } from './schedule-board';
import { ReshuffleButton, ReshuffleFill } from './reshuffle';
import { BrandTabController } from './brand-tabs';
import { ReelPreview } from './reel-preview';
import { SwipeReview, type SwipeCard } from './swipe-review';

/**
 * One brand's whole "engine" — edit/delete, moodboard + brainstorm,
 * platform connections, manual content creation, and its own pending
 * approvals/content — rendered on its own page (/brands/[slug]) instead
 * of as a section of one giant shared dashboard. Each brand works this
 * the same way whether it's brand #1 or #30.
 */
export function BrandEngine({
  brand,
  connections,
  moodboard,
  driveFolders,
  offTopicClips = [],
  connectLink = null,
  facebookPages = null,
  bestTimes = [],
  suggestedTimes = {},
  timingAgent = null,
  nicheAgent = null,
  learningAgent = null,
  reachAgent = null,
  engageAgent = null,
  managerAgent = null,
  voice = null,
  guide = null,
  tests = null,
  trends = null,
  twins = {},
  trendNote = null,
  talk = null,
  parkedClips = 0,
  driveScan = null,
  initialTab = 'review',
  signedInAs = null,
}: {
  brand: Brand & { contentItems: ContentItemWithTrail[] };
  connections: SocialConnectionView[];
  moodboard: Moodboard | null;
  driveFolders: { id: string; name: string }[];
  /** Human Studio: Drive clips the niche check set aside (page.tsx loads them). */
  offTopicClips?: OffTopicClip[];
  connectLink?: { url: string; platform: string } | null;
  /** The Pages the business's Facebook sign-in manages; null when not signed in or the list could not be loaded. */
  facebookPages?: FacebookPageOption[] | null;
  /** What the timing agent currently believes, per platform this brand posts to. */
  bestTimes?: BestTimeView[];
  /** The timing agent's next strong free time per platform — prefills "Post at". */
  suggestedTimes?: Partial<Record<Platform, Date>>;
  /** What the two background agents last did for this brand (page.tsx loads them). */
  timingAgent?: AgentStatus | null;
  nicheAgent?: AgentStatus | null;
  /** AI Studio: the learning agent's last rounds. */
  learningAgent?: AgentStatus | null;
  /** Human Studio: the reach agent's last rounds. */
  reachAgent?: AgentStatus | null;
  /** Human Studio: the engagement agent's last rounds, and its drafts. */
  engageAgent?: AgentStatus | null;
  /** The manager agent's notes: memory rewrites and earned-freedom changes. */
  managerAgent?: AgentStatus | null;
  /** What the writers learned from the owner's own wording. */
  voice?: Awaited<ReturnType<typeof import('@baza/api').ownerVoiceView>> | null;
  guide?: Awaited<ReturnType<typeof import('@baza/api').guideView>> | null;
  /** Human Studio: the caption test that is running, and what earlier ones showed. */
  tests?: Awaited<ReturnType<typeof import('@baza/api').experimentsView>> | null;
  /** Human Studio: what works in the niche now, and which own clips suit it. */
  twins?: Record<string, Twin[]>;
  trends?: Awaited<ReturnType<typeof import('@baza/api').trendsView>> | null;
  trendNote?: string | null;
  talk?: { open: EngagementTask[]; recent: EngagementTask[]; outreachToday: number; outreachCap: number; autoEngage: boolean; autoPerDay: number; payoff: Awaited<ReturnType<typeof import('@baza/api').commentPayoff>> | null } | null;
  /** Human Studio: Drive clips set aside by "Reshuffle", waiting for their turn to come back (page.tsx counts them). */
  parkedClips?: number;
  /** How far the search through the folders inside the main Drive folder has got (Human Studio). */
  driveScan?: DriveScanProgress | null;
  /** The signed-in person's own name, when the sign-in is one person's. */
  signedInAs?: string | null;
  /** The tab shown when the address names none. */
  initialTab?: string;
}) {
  const enabledPlatforms: Platform[] = JSON.parse(brand.enabledPlatforms);
  /** Every Drive folder the brand uses, main folder first, named from what was saved or from the Drive list. */
  const folderList = brandDriveFolders(brand).map((folder) => ({
    id: folder.id,
    name: folder.name || driveFolders.find((f) => f.id === folder.id)?.name || '',
  }));
  // Human Studio: where one approval can send a video. A social has to be
  // switched on for the brand and really connected; the server checks the
  // same two things again when the form comes in (ApprovalService).
  const destinations: DestinationChoice[] = PLATFORMS.filter((platform) => platform !== 'TIKTOK' || enabledPlatforms.includes(platform)).map(
    (platform) => {
      const connection = connections.find((conn) => conn.platform === platform);
      const off =
        platform === 'TIKTOK'
          ? 'Posting to TikTok is not available yet'
          : !enabledPlatforms.includes(platform)
            ? 'Not switched on for this brand — tick it under Settings'
            : connection?.status !== 'CONNECTED'
              ? 'Not connected yet — connect it under Connections'
              : null;
      return { platform, account: connection?.status === 'CONNECTED' ? connection.externalLabel : null, off };
    },
  );
  const family: PostingContext['family'] = {};
  for (const item of brand.contentItems) {
    if (!item.copyOfId) continue;
    (family[item.copyOfId] ??= []).push({ id: item.id, platform: item.platform, status: item.status });
  }
  for (const item of brand.contentItems) {
    if (family[item.id]) family[item.id].push({ id: item.id, platform: item.platform, status: item.status });
  }
  // "Posted on TikTok by hand" belongs to the video, not to one of its cards:
  // read the tick from the trail of every card that came out of one approval.
  const tiktokTrail: Record<string, ActivityLogEntry[]> = {};
  for (const item of brand.contentItems) (tiktokTrail[item.copyOfId ?? item.id] ??= []).push(...item.activityLog);
  const tiktokByHand: PostingContext['tiktokByHand'] = {};
  for (const [key, entries] of Object.entries(tiktokTrail)) {
    const postedAt = tiktokHandPostedAt(entries);
    if (postedAt) tiktokByHand[key] = postedAt;
  }
  const posting: PostingContext = {
    timeZone: brand.audienceTimeZone,
    gapHours: brand.minPostGapHours,
    agentOn: brand.timingAgent,
    defaultPlacements: brand.defaultPlacements,
    motionTheme: brand.renderStyle === 'elegant-jewel' ? 'elegant' : 'bold',
    suggested: suggestedTimes,
    destinations,
    family,
    tiktokByHand,
    twins,
    onPage: new Set(),
  };
  const pillars = moodboard ? (JSON.parse(moodboard.contentPillars) as string[]) : [];
  const competitors = moodboard ? (JSON.parse(moodboard.competitorLinks) as string[]) : [];
  const images = moodboard ? (JSON.parse(moodboard.referenceImageUrls) as string[]) : [];
  const awaitingRender = brand.contentItems.filter((item) => item.status === 'SCRIPT_READY' || item.status === 'IDEA');
  // Videos from a priority folder are shown first (the sort keeps the order within each group).
  const pending = brand.contentItems
    .filter((item) => item.status === 'PENDING_APPROVAL')
    .sort((a, b) => Number(b.nicheVerdict === 'PRIORITY') - Number(a.nicheVerdict === 'PRIORITY'));
  const priorityFolders = parseExtraDriveFolders(brand.priorityDriveFolders);
  const rest = brand.contentItems.filter(
    (item) => item.status !== 'PENDING_APPROVAL' && item.status !== 'SCRIPT_READY' && item.status !== 'IDEA',
  );

  const approved = rest.filter((item) => item.status === 'APPROVED');
  // Needs-attention first, then newest.
  const past = rest
    .filter((item) => item.status !== 'APPROVED')
    .sort((a, b) => Number(b.status === 'FAILED') - Number(a.status === 'FAILED'));
  // Which tab holds each thing a link can point at (see the script at the top of the page).
  const anchorPanels: Record<string, string> = {
    review: 'review',
    schedule: 'schedule',
    timing: 'schedule',
    studio: 'studio',
    history: 'history',
    setup: 'setup',
    accounts: 'setup',
    'facebook-page': 'setup',
    manage: 'setup',
  };
  for (const item of pending) anchorPanels[`item-${item.id}`] = 'review';
  for (const item of awaitingRender) anchorPanels[`item-${item.id}`] = 'studio';
  for (const item of approved) anchorPanels[`item-${item.id}`] = 'schedule';
  for (const item of past) anchorPanels[`item-${item.id}`] = 'history';

  const isHumanStudio = brand.contentMode === 'DRIVE_LIBRARY';
  const isAiStudio = brand.contentMode === 'AUTOMATED';
  // The owner's cap: 20 on screen at a time. Anything already loaded beyond
  // that is held back, not lost — it moves up as the ones above are cleared.
  const visible = pending.slice(0, DRIVE_PULL_LIMIT);
  for (const item of visible) posting.onPage.add(item.id);
  const heldBack = pending.length - visible.length;
  // Waiting clips the niche agent flagged. It never removes one itself.
  const offNiche = isHumanStudio ? pending.filter((item) => item.nicheVerdict === 'NO_MATCH').length : 0;
  const unsureNiche = isHumanStudio ? pending.filter((item) => item.nicheVerdict === 'UNSURE').length : 0;
  // A reject removes the clip from Drive and loads the next one in the
  // background (actions.ts, decideApproval). For a short while afterwards
  // the queue shows a placeholder and re-checks itself, so the new clip
  // appears without a manual reload.
  const lastReject = rest
    .filter((item) => item.status === 'REJECTED')
    .reduce((latest, item) => Math.max(latest, item.updatedAt.getTime()), 0);
  const refilling =
    isHumanStudio && !!brand.driveFolderId && pending.length < DRIVE_PULL_LIMIT && Date.now() - lastReject < REFILL_WINDOW_MS;
  // After "Reshuffle" the replacements load a couple at a time; the page
  // keeps asking for more while it is open (reshuffle.tsx).
  // AI Studio makes its replacements the same way, one video per request.
  const reshuffling =
    ((isHumanStudio && !!brand.driveFolderId) || isAiStudio) &&
    pending.length < DRIVE_PULL_LIMIT &&
    !!brand.reshuffleFillUntil &&
    brand.reshuffleFillUntil.getTime() > Date.now();
  // AI Studio: ideas already written, which a reshuffle turns into videos first.
  const ideasReady = isAiStudio ? awaitingRender.filter((item) => item.status === 'SCRIPT_READY' && !item.copyOfId).length : 0;
  // AI Studio: a paid extra every new video would use, so a reshuffle asks before spending on it.
  const paidExtra: null | 'AI video clip' | 'AI background picture' = !isAiStudio
    ? null
    : brand.useAiVideo && isAiVideoConfigured()
      ? 'AI video clip'
      : brand.useAiBackground
        ? 'AI background picture'
        : null;
  // What the niche agent has learned from this owner's approvals and rejects
  // (clip-taste.ts). One video is one decision, however many socials it went to.
  const decidedSince = brand.clipTasteSince?.getTime() ?? 0;
  const decided = isHumanStudio
    ? brand.contentItems.filter((item) => !item.copyOfId && !!item.rawAssetPath && item.updatedAt.getTime() >= decidedSince)
    : isAiStudio
      ? brand.contentItems.filter((item) => !item.copyOfId && item.updatedAt.getTime() >= decidedSince)
      : [];
  const approvedSoFar = decided.filter((item) => item.status === 'APPROVED' || item.status === 'PUBLISHED' || item.status === 'FAILED').length;
  const rejectedSoFar = decided.filter((item) => item.status === 'REJECTED').length;
  const taste = isHumanStudio || isAiStudio ? parseClipTaste(brand.clipTaste) : null;
  // AI Studio: titles of videos removed with Reshuffle, kept so the same idea is not made twice.
  const skippedIdeas = isAiStudio ? parseSkippedTopics(brand.skippedTopics).length : 0;
  // AI Studio: what the learning agent worked out from the brand's own posted videos.
  const lessons = isAiStudio ? parsePerformanceNotes(brand.performanceNotes) : null;
  const RESULT_LABEL = { ABOVE: 'Did better', AVERAGE: 'About usual', BELOW: 'Did worse' } as const;
  // Human Studio: what the reach agent worked out from the brand's own Instagram posts.
  const reachNotes = isHumanStudio ? parseReachNotes(brand.reachNotes) : null;
  const reachChecked = isHumanStudio ? brand.contentItems.filter((item) => item.status === 'PENDING_APPROVAL' && !!item.reachCheck).length : 0;

  return (
    <div className="tabs-root" data-tab={initialTab} suppressHydrationWarning>
      {/* Chooses the tab from the address before the page is painted, so a link to "#timing" never flashes Review first. */}
      <script
        dangerouslySetInnerHTML={{
          __html: `(function(){try{var m=${JSON.stringify(anchorPanels).replace(/</g, '\\u003c')};var t=m[decodeURIComponent(location.hash.slice(1))];if(t)document.currentScript.parentElement.dataset.tab=t;}catch(e){}})()`,
        }}
      />
      <BrandTabController />

      <div className="tab-panel" data-panel="review" id="review">
      <section className="review">
        <div className="review-head">
          <div>
            <h2>
              <Icon name="eye" /> Review queue
              <span className="review-count">{pending.length}</span>
            </h2>
            <p className="section-hint">
              {isHumanStudio ? (
                <>
                  Up to {DRIVE_PULL_LIMIT} clips are loaded at a time. Approve one to schedule it. Reject one and it
                  leaves this list for good and the next clip loads in its place. Reshuffle swaps the whole list for
                  a new set. The files in your Drive are never touched.
                </>
              ) : isAiStudio ? (
                <>
                  Nothing posts until you approve it here. Reject a video and the studio does not make that idea for
                  this brand again. Reshuffle swaps the waiting videos for newly made ones.
                </>
              ) : (
                <>Nothing posts until you approve it here.</>
              )}
            </p>
          </div>
          <Can do="approve"><SwipeReview cards={swipeCards(visible, posting, isHumanStudio)} fromDrive={isHumanStudio} signedInAs={signedInAs} /></Can>
          {isHumanStudio && brand.driveFolderId && (
            <div className="review-actions">
              <PriorityLinks folders={priorityFolders} />
              <GatedForm need="edit" action={syncDriveNow}>
                <input type="hidden" name="brandId" value={brand.id} />
                <SubmitButton className="secondary" pendingLabel="Pulling from Drive… about a minute">
                  <Icon name="cloud-down" size={16} /> Pull from Drive
                </SubmitButton>
              </GatedForm>
              <Can do="edit"><ReshuffleButton brandId={brand.id} waiting={visible.length} limit={DRIVE_PULL_LIMIT} parked={parkedClips} /></Can>
            </div>
          )}
          {isAiStudio && (
            <div className="review-actions">
              <Can do="edit"><ReshuffleButton
                brandId={brand.id}
                mode="ai"
                waiting={visible.length}
                limit={DRIVE_PULL_LIMIT}
                parked={0}
                ideasReady={ideasReady}
                paidExtra={paidExtra}
              /></Can>
            </div>
          )}
        </div>

        {isHumanStudio && (
          <div className="slots" role="img" aria-label={`${visible.length} of ${DRIVE_PULL_LIMIT} review slots filled`}>
            <div className="slots-pips">
              {Array.from({ length: DRIVE_PULL_LIMIT }, (_, index) => (
                <i key={index} className={index < visible.length ? 'is-filled' : undefined} />
              ))}
            </div>
            <span className="slots-label">
              <strong>{visible.length}</strong> of {DRIVE_PULL_LIMIT} loaded
              {heldBack > 0 && <> · {heldBack} more held back</>}
            </span>
          </div>
        )}

        {isHumanStudio && (
          <Can do="edit"><ReshuffleFill brandId={brand.id} active={reshuffling} waiting={pending.length} limit={DRIVE_PULL_LIMIT} parked={parkedClips} /></Can>
        )}
        {isAiStudio && (
          <Can do="edit"><ReshuffleFill brandId={brand.id} mode="ai" active={reshuffling} waiting={pending.length} limit={DRIVE_PULL_LIMIT} parked={0} /></Can>
        )}

        {offNiche > 0 && (
          <div className="niche-banner" role="status">
            <Icon name="alert" size={20} />
            <div className="niche-banner-text">
              <strong>
                {offNiche} waiting {offNiche === 1 ? 'clip does' : 'clips do'} not match &ldquo;{brand.niche}&rdquo;
              </strong>
              <span>
                The niche agent looked at {offNiche === 1 ? 'it' : 'them'} and marked {offNiche === 1 ? 'it' : 'each one'} below.
                It does not remove anything from this list by itself — that is your call.
                {unsureNiche > 0 ? ` ${unsureNiche} more ${unsureNiche === 1 ? 'is' : 'are'} marked “Not sure” and stay${unsureNiche === 1 ? 's' : ''} for you to decide.` : ''}
              </span>
            </div>
            <details className="niche-banner-act">
              <summary className="button secondary">Remove {offNiche === 1 ? 'it' : `all ${offNiche}`} from this list…</summary>
              <GatedForm need="approve" action={removeOffNicheClips}>
                <input type="hidden" name="brandId" value={brand.id} />
                <p>
                  This rejects {offNiche === 1 ? 'that clip' : `those ${offNiche} clips`} in the app only. The files stay in
                  your Drive, and any of them can be brought back from &ldquo;Not on topic&rdquo; in the Studio tab.
                  Matching clips load in their place.
                </p>
                <SubmitButton pendingLabel="Removing…">Yes, remove {offNiche === 1 ? 'it' : `the ${offNiche}`}</SubmitButton>
              </GatedForm>
            </details>
          </div>
        )}

        {pending.length === 0 && !refilling && !reshuffling && (
          <div className="empty-state">
            <Icon name="check" size={22} />
            <div>
              <strong>You&apos;re all caught up.</strong>
              <span>
                {isHumanStudio
                  ? `The niche agent checks your Drive folder every 15 minutes and loads matching clips here, or pull now.${
                      parkedClips > 0
                        ? ` ${parkedClips} video${parkedClips === 1 ? '' : 's'} you skipped with Reshuffle ${parkedClips === 1 ? 'is' : 'are'} set aside — press Reshuffle to bring ${parkedClips === 1 ? 'it' : 'them'} back.`
                        : ''
                    }`
                  : 'New videos land here as soon as they are rendered.'}
              </span>
            </div>
          </div>
        )}

        {visible.length > 0 && (
          <div className="vlist">
            {visible.map((item, index) => (
              <VideoRow key={item.id} item={item} posting={posting} fromDrive={isHumanStudio} group="review-open" open={index === 0} />
            ))}
          </div>
        )}

        {(refilling || reshuffling) && (
          <div className="item skeleton-card" aria-live="polite">
            <div className="skeleton-media" />
            <div className="skeleton-body">
              <strong>{isAiStudio ? 'Making the next video…' : 'Loading the next clip from your Drive folder…'}</strong>
              <span>
                {isAiStudio
                  ? 'It is being written, voiced and edited. This takes a minute or two and appears here by itself.'
                  : 'It is being downloaded and captioned. This usually takes about a minute and appears here by itself.'}
              </span>
              <i />
              <i />
            </div>
          </div>
        )}
        <AutoRefresh active={refilling} />

        {heldBack > 0 && (
          <div className="review-more">
            <Icon name="grid" size={16} /> {heldBack} more already loaded — they move up as you clear the ones above.
          </div>
        )}

        {/* The videos waiting for a yes or no come first; what each agent does and has learned opens on a click. */}
        <h3 className="agent-area-title" id="agents">
          <Icon name="sparkles" size={16} /> Your AI agents
        </h3>
        {isHumanStudio && (
          <AgentStrip
            name="Niche agent"
            icon="gem"
            status={nicheAgent}
            everyMinutes={15}
            job={<>Only lets in clips about <strong>{brand.niche}</strong>.</>}
            idle={brand.driveFolderId ? 'Starts its first round within 15 minutes.' : 'Pick a Drive folder in Setup and it starts looking through it.'}
          />
        )}

        {isHumanStudio && (
          <AgentStrip
            name="Reach agent"
            icon="send"
            status={reachAgent}
            everyMinutes={60}
            job={
              <>
                Gets your videos to people who don&apos;t follow you yet: checks each waiting video&apos;s first second and
                caption, then reads every Instagram post&apos;s reach, shares and saves to learn what travels.
              </>
            }
            idle="Starts within the hour with a reach check on your waiting videos."
          />
        )}

        {isHumanStudio && (
          <details className="taste-fold learn-fold" id="reach">
            <summary>
              <Icon name="send" size={15} />
              <span>What gets your videos to new people</span>
              <span className="taste-count">
                {typeof brand.nonFollowerShare === 'number'
                  ? `${Math.round(brand.nonFollowerShare * 100)}% of last week's reach was non-followers`
                  : `${reachChecked} waiting video${reachChecked === 1 ? '' : 's'} checked`}
              </span>
              <Icon name="chevron" size={14} className="taste-chevron" />
            </summary>
            <div className="taste-body">
              {reachNotes ? (
                <>
                  <p>{reachNotes.summary}</p>
                  {reachNotes.working.length > 0 && (
                    <div className="learn-list is-good">
                      <strong>Reached new people</strong>
                      <ul>{reachNotes.working.map((line) => <li key={line}>{line}</li>)}</ul>
                    </div>
                  )}
                  {reachNotes.notWorking.length > 0 && (
                    <div className="learn-list is-bad">
                      <strong>Stayed with followers</strong>
                      <ul>{reachNotes.notWorking.map((line) => <li key={line}>{line}</li>)}</ul>
                    </div>
                  )}
                  {reachNotes.nextTime.length > 0 && (
                    <div className="learn-list is-next">
                      <strong>Next video</strong>
                      <ul>{reachNotes.nextTime.map((line) => <li key={line}>{line}</li>)}</ul>
                    </div>
                  )}
                  {reachNotes.posts.length > 0 && (
                    <ul className="learn-posts">
                      {reachNotes.posts.map((post) => (
                        <li key={post.id} data-result={post.result}>
                          <span className="learn-badge">{RESULT_LABEL[post.result]}</span>
                          <span className="learn-title">{post.title}</span>
                          {post.why && <span className="learn-why">{post.why}</span>}
                        </li>
                      ))}
                    </ul>
                  )}
                  <p className="taste-note">
                    {reachNotes.confidence === 'LOW' ? 'Early days, so treat these as hints. ' : ''}Written from your own Instagram
                    posts, each read two days after posting{brand.reachNotesAt ? `; last updated ${ago(brand.reachNotesAt)}` : ''}. The
                    caption writer reads it before it captions your next clip.
                  </p>
                </>
              ) : (
                <p>
                  Still learning. Each Instagram post is read two days after it goes out (reach, shares, saves, watch time).
                  Once two have been read, the agent compares them and writes down what reached people who don&apos;t
                  follow you. Until then, every waiting video still gets a reach check — open &quot;Reach check&quot; on a video.
                </p>
              )}
            </div>
          </details>
        )}

        {isHumanStudio && (
          <AgentStrip
            name="Engagement agent"
            icon="users"
            status={engageAgent}
            everyMinutes={60}
            job={
              <>
                Keeps you talking with people: drafts replies to new comments on your posts, and once a day finds related
                YouTube videos by other channels and drafts a comment for each.{' '}
                {talk?.autoEngage
                  ? 'Its review agent checks every draft and posts the good ones in your best hours.'
                  : 'Nothing is posted until you press its button.'}
              </>
            }
            idle="Starts within the hour: it reads the comments on your recent posts."
          />
        )}

        {isHumanStudio && talk && (
          <TalkPanel brandId={brand.id} open={talk.open} recent={talk.recent} outreachToday={talk.outreachToday} outreachCap={talk.outreachCap} autoEngage={talk.autoEngage} autoPerDay={talk.autoPerDay} payoff={talk.payoff} />
        )}

        {(isHumanStudio || isAiStudio) && (
          <details className="taste-fold" id="learned">
            <summary>
              <Icon name="sparkles" size={15} />
              <span>{isAiStudio ? 'What the studio has learned about this brand' : 'What the niche agent has learned about this brand'}</span>
              <span className="taste-count">
                {approvedSoFar} approved · {rejectedSoFar} rejected
              </span>
              <Icon name="chevron" size={14} className="taste-chevron" />
            </summary>
            <div className="taste-body">
              {taste ? (
                <>
                  <p>
                    <strong>This brand uses:</strong> {taste.uses}
                  </p>
                  {taste.avoids ? (
                    <p>
                      <strong>It turns down:</strong> {taste.avoids}
                    </p>
                  ) : (
                    <p>
                      <strong>It turns down:</strong> no clear pattern yet — your rejects so far look like the kind of video
                      you also approve.
                    </p>
                  )}
                  <p className="taste-note">
                    Written from your own approvals and rejects on this brand{brand.clipTasteAt ? `, last updated ${ago(brand.clipTasteAt)}` : ''},
                    and rewritten after every {TASTE_REFRESH_EVERY} new decisions.{' '}
                    {isAiStudio
                      ? 'The studio reads it, and your latest decisions, before it writes new ideas.'
                      : 'The agent reads it, and your latest decisions, before it lets a clip in.'}
                  </p>
                </>
              ) : isAiStudio && approvedSoFar + rejectedSoFar >= TASTE_REFRESH_EVERY ? (
                <p>
                  The studio writes its first note on what this brand uses, from the {approvedSoFar + rejectedSoFar}{' '}
                  decisions you have made so far, the next time it writes ideas or you reject a video. It already reads
                  your latest decisions before it writes a new idea.
                </p>
              ) : isAiStudio ? (
                <p>
                  Still learning. The studio writes its first note on what this brand uses after {TASTE_REFRESH_EVERY} approvals or
                  rejects — you have made {approvedSoFar + rejectedSoFar} so far. It already reads each decision you make
                  before it writes a new idea.
                </p>
              ) : approvedSoFar + rejectedSoFar >= TASTE_REFRESH_EVERY ? (
                <p>
                  The agent is writing its first note on what this brand uses, from the {approvedSoFar + rejectedSoFar}{' '}
                  decisions you have made so far. It appears here after its next round, within about 15 minutes. It already
                  reads your latest decisions before it lets the next clip in.
                </p>
              ) : (
                <p>
                  Still learning. The agent writes its first note on what this brand uses after {TASTE_REFRESH_EVERY} approvals or
                  rejects — you have made {approvedSoFar + rejectedSoFar} so far. It already reads each decision you make
                  before it lets the next clip in.
                </p>
              )}
              {isAiStudio ? (
                <p className="taste-note">
                  An idea you reject is not made for this brand again — the studio keeps its title and the reason you
                  gave, and steers away from ideas like it. Videos removed with Reshuffle are remembered too
                  {skippedIdeas > 0 ? ` (${skippedIdeas} so far)` : ''}, so the same idea is not made twice, but only
                  approving or rejecting teaches the studio your taste.
                </p>
              ) : (
                <p className="taste-note">
                  A video you reject is never loaded on this brand again, and neither is a second copy of the same file. A
                  reshuffle teaches the agent nothing — only approving or rejecting does.
                </p>
              )}
            </div>
          </details>
        )}

        <ManagerSection brand={brand} status={managerAgent} canAct={isHumanStudio} />
        {guide && <GuidePanel brandId={brand.id} view={guide} updated={guide.at ? ago(guide.at) : null} />}
        {trends && <TrendsPanel brandId={brand.id} view={trends} note={trendNote} updated={trends.at ? ago(trends.at) : null} />}
        {voice && <VoicePanel view={voice} updated={voice.at ? ago(voice.at) : null} />}
        {tests && <TestsPanel brandId={brand.id} view={tests} />}

        {isAiStudio && (
          <AgentStrip
            name="Learning agent"
            icon="chart"
            status={learningAgent}
            everyMinutes={60}
            job={<>Measures every posted video a day after it goes out, works out why it did well or badly, and teaches the next idea and script.</>}
            idle="Starts within the hour. The first lessons come once two posted videos have been measured."
          />
        )}

        {isAiStudio && (
          <details className="taste-fold learn-fold" id="lessons">
            <summary>
              <Icon name="chart" size={15} />
              <span>What your posted videos taught the studio</span>
              <span className="taste-count">
                {brand.performanceNotesPosts > 0 ? `${brand.performanceNotesPosts} video${brand.performanceNotesPosts === 1 ? '' : 's'} compared` : 'not yet'}
              </span>
              <Icon name="chevron" size={14} className="taste-chevron" />
            </summary>
            <div className="taste-body">
              {lessons ? (
                <>
                  <p>{lessons.summary}</p>
                  {lessons.working.length > 0 && (
                    <div className="learn-list is-good">
                      <strong>Working</strong>
                      <ul>{lessons.working.map((line) => <li key={line}>{line}</li>)}</ul>
                    </div>
                  )}
                  {lessons.notWorking.length > 0 && (
                    <div className="learn-list is-bad">
                      <strong>Not working</strong>
                      <ul>{lessons.notWorking.map((line) => <li key={line}>{line}</li>)}</ul>
                    </div>
                  )}
                  {lessons.nextTime.length > 0 && (
                    <div className="learn-list is-next">
                      <strong>Next video will</strong>
                      <ul>{lessons.nextTime.map((line) => <li key={line}>{line}</li>)}</ul>
                    </div>
                  )}
                  {lessons.posts.length > 0 && (
                    <ul className="learn-posts">
                      {lessons.posts.map((post) => (
                        <li key={post.id} data-result={post.result}>
                          <span className="learn-badge">{RESULT_LABEL[post.result]}</span>
                          <span className="learn-title">{post.title}</span>
                          {post.why && <span className="learn-why">{post.why}</span>}
                        </li>
                      ))}
                    </ul>
                  )}
                  <p className="taste-note">
                    {lessons.confidence === 'LOW'
                      ? 'Early days: only a few videos to compare, so treat these as hints. '
                      : lessons.confidence === 'MEDIUM'
                        ? 'A fair amount of evidence so far. '
                        : 'Strong evidence across many videos. '}
                    Each video is compared at the same age (about a day after posting) with this channel's own other
                    videos{brand.performanceNotesAt ? `; last updated ${ago(brand.performanceNotesAt)}` : ''}. The studio
                    reads this before it writes every new idea and script. YouTube does not share watch time with apps, so
                    it judges by views, likes and comments.
                  </p>
                </>
              ) : (
                <p>
                  Still learning. Each video is measured about a day after it is posted; once {MIN_POSTS_TO_LEARN} have been
                  measured, the agent compares them and writes down why the stronger ones did better. Those lessons shape
                  the next idea and script for this channel only.
                </p>
              )}
            </div>
          </details>
        )}
      </section>
      </div>

      <div className="tab-panel" data-panel="schedule" id="schedule">
        <ScheduleView brandId={brand.id} items={approved} posting={posting} />
        <PostingPlan brand={brand} enabledPlatforms={enabledPlatforms} bestTimes={bestTimes} agent={timingAgent} />
      </div>

      <div className="tab-panel" data-panel="studio" id="studio">
      {awaitingRender.length > 0 && (
        <section>
          <h3 className="section-title">
            <Icon name="film" /> Scripts ready to render ({awaitingRender.length})
          </h3>
          <p className="section-hint">
            Idea and script are written — rendering (real voice, captions, music) is its own quick step so it
            never blocks the next brainstorm.
          </p>
          <div className="vlist">
            {awaitingRender.map((item) => (
              <VideoRow key={item.id} item={item} posting={posting} group="render-open" />
            ))}
          </div>
        </section>
      )}
      <div>
        {brand.contentMode === 'DRIVE_LIBRARY' ? (
          <DriveLibrarySection
            brand={brand}
            pending={pending.length}
            driveConnected={connections.some((c) => c.platform === 'GOOGLE_DRIVE' && c.status === 'CONNECTED')}
            folderList={folderList}
            offTopicClips={offTopicClips}
            driveScan={driveScan}
          />
        ) : brand.contentMode === 'DRIVE_AUTO_POST' ? (
          <AutoPostSection
            brand={brand}
            driveConnected={connections.some((c) => c.platform === 'GOOGLE_DRIVE' && c.status === 'CONNECTED')}
            folderList={folderList}
          />
        ) : (
          <StudioSection brand={brand} moodboard={moodboard} pillars={pillars} competitors={competitors} images={images} pending={pending.length} />
        )}
      </div>
        {brand.contentMode !== 'DRIVE_LIBRARY' && (
          <GatedForm need="edit" action={createContent} className="form-row card manual-topic">
            <input type="hidden" name="brandSlug" value={brand.slug} />
            <div style={{ flex: 1, minWidth: 220 }}>
              <label htmlFor="topic">Add one topic by hand</label>
              <input type="text" name="topic" id="topic" placeholder="e.g. Five Little Ducks — counting song" required />
            </div>
            <SubmitButton pendingLabel="Creating…">Create</SubmitButton>
          </GatedForm>
        )}
      </div>

      <div className="tab-panel" data-panel="history" id="history">
        <HistoryView items={past} posting={posting} />
      </div>

      <div className="tab-panel" data-panel="setup" id="setup">
      <section className="card" id="accounts">
        <h2>
          <Icon name="link" /> Connected accounts
        </h2>
        <div className="connections">
        {connections.map((conn) => (
          <div className="connection" key={conn.platform}>
            <span className={`pill conn-${conn.status}`}>
              {CONNECTION_LABEL[conn.platform as ConnectablePlatform]}
              {conn.status === 'CONNECTED' && ` · ${conn.externalLabel ?? 'connected'}`}
              {conn.status === 'PENDING' && ' · not finished'}
              {conn.status === 'FAILED' && ' · failed'}
              {conn.status === 'NOT_CONNECTED' && ' · not connected'}
              {conn.status === 'CHOOSE_PAGE' && ' · choose a Page'}
            </span>
            {conn.platform === 'FACEBOOK' && (conn.status === 'CONNECTED' || conn.status === 'CHOOSE_PAGE') ? (
              <Can do="setup"><a className="conn-jump" href="#facebook-page">
                {conn.status === 'CONNECTED' ? 'Change Page' : 'Choose Page'}
              </a></Can>
            ) : conn.status === 'CONNECTED' ? (
              <>
                {conn.platform === 'META_ADS' && (
                  <a className="conn-jump" href={`/advertisements/accounts?brand=${encodeURIComponent(brand.id)}#facebook-login`}>
                    Pick ad accounts
                  </a>
                )}
                <GatedForm need="setup" action={disconnectSocialConnection}>
                  <input type="hidden" name="brandId" value={brand.id} />
                  <input type="hidden" name="platform" value={conn.platform} />
                  <SubmitButton className="secondary" pendingLabel="Disconnecting…">
                    Disconnect
                  </SubmitButton>
                </GatedForm>
              </>
            ) : (
              <>
                <GatedForm need="setup" action="/api/connections/start" method="GET">
                  <input type="hidden" name="brandSlug" value={brand.slug} />
                  <input type="hidden" name="platform" value={conn.platform} />
                  <button type="submit" className="secondary">
                    {conn.status === 'FAILED' ? 'Retry' : conn.status === 'PENDING' ? 'Reconnect' : 'Connect'}
                  </button>
                </GatedForm>
                <GatedForm need="setup" action="/api/connections/start" method="GET">
                  <input type="hidden" name="brandSlug" value={brand.slug} />
                  <input type="hidden" name="platform" value={conn.platform} />
                  <input type="hidden" name="mode" value="link" />
                  <button type="submit" className="ghost" title="Get a link to finish this sign-in on another device">
                    Sign-in link
                  </button>
                </GatedForm>
              </>
            )}
          </div>
        ))}
        </div>
        {(() => {
          const facebook = connections.find((conn) => conn.platform === 'FACEBOOK');
          if (!facebook || (facebook.status !== 'CONNECTED' && facebook.status !== 'CHOOSE_PAGE')) return null;
          const chosen = brand.facebookPageId;
          return (
            <div className="connect-link-box facebook-page" id="facebook-page">
              <strong>Facebook Page for {brand.name}</strong>
              <p>
                Your business is signed in to Facebook once, for every brand. Each brand only picks which Page it posts
                to{chosen ? <> — this one posts to <strong>{brand.facebookPageName ?? chosen}</strong>.</> : '.'}
              </p>
              {facebookPages === null ? (
                <p className="facebook-page-warn">
                  The list of Pages could not be loaded just now. Reload the page in a moment.
                </p>
              ) : facebookPages.length === 0 ? (
                <p className="facebook-page-warn">
                  Facebook did not share any Pages with this sign-in. Press <strong>Sign in to Facebook again</strong>{' '}
                  and, when Facebook asks which Pages to share, tick every Page you want to use.
                </p>
              ) : (
                <GatedForm need="setup" action={setFacebookPage} className="facebook-page-form">
                  <input type="hidden" name="brandId" value={brand.id} />
                  <select name="pageId" defaultValue={chosen ?? ''} required aria-label="Facebook Page">
                    <option value="" disabled>
                      Choose a Page…
                    </option>
                    {facebookPages.map((page) => (
                      <option key={page.id} value={page.id} disabled={!page.canPost}>
                        {page.name}
                        {page.category ? ` — ${page.category}` : ''}
                        {page.canPost ? '' : ' (no permission to post)'}
                      </option>
                    ))}
                  </select>
                  <SubmitButton pendingLabel="Saving…">{chosen ? 'Change Page' : 'Use this Page'}</SubmitButton>
                </GatedForm>
              )}
              {facebookPages !== null && facebookPages.length > 0 && (
                <details className="facebook-page-help" open={facebookPages.length === 1}>
                  <summary>
                    Facebook shared {facebookPages.length} {facebookPages.length === 1 ? 'Page' : 'Pages'} with this
                    sign-in. Page missing?
                  </summary>
                  <p>
                    Facebook only lets the app see the Pages that were ticked when you signed in, and when you sign in
                    again it reuses that old choice unless you change it. To add the missing Pages:
                  </p>
                  <ol>
                    <li>
                      Press <strong>Sign in to Facebook again</strong> below.
                    </li>
                    <li>
                      On Facebook&apos;s screen, press <strong>Edit access</strong> (it may say{' '}
                      <strong>Edit previous settings</strong>). Don&apos;t press the big &ldquo;Continue as…&rdquo;
                      button first, because that keeps the old choice.
                    </li>
                    <li>
                      Choose <strong>Opt in to all current and future Pages</strong>, or tick every Page you want, then
                      continue.
                    </li>
                    <li>Come back here. All the Pages you ticked will be in the list.</li>
                  </ol>
                  <p className="facebook-page-help-note">
                    A Page only shows up if your own Facebook profile has access to it (in Meta Business Suite,
                    Settings → Pages → People). Signing in again doesn&apos;t stop any brand from posting.
                  </p>
                </details>
              )}
              <div className="facebook-page-more">
                <GatedForm need="setup" action="/api/connections/start" method="GET">
                  <input type="hidden" name="brandSlug" value={brand.slug} />
                  <input type="hidden" name="platform" value="FACEBOOK" />
                  <button type="submit" className="ghost">
                    Sign in to Facebook again
                  </button>
                </GatedForm>
                {chosen && (
                  <GatedForm need="setup" action={disconnectSocialConnection}>
                    <input type="hidden" name="brandId" value={brand.id} />
                    <input type="hidden" name="platform" value="FACEBOOK" />
                    <SubmitButton className="ghost" pendingLabel="Removing…">
                      Remove Page from this brand
                    </SubmitButton>
                  </GatedForm>
                )}
                <GatedForm need="setup" action={signOutOfFacebook}>
                  <input type="hidden" name="brandId" value={brand.id} />
                  <SubmitButton className="ghost" pendingLabel="Signing out…">
                    Sign out of Facebook (all brands)
                  </SubmitButton>
                </GatedForm>
              </div>
            </div>
          );
        })()}
        {connectLink && (
          <div className="connect-link-box">
            <strong>{CONNECTION_LABEL[connectLink.platform as ConnectablePlatform]} sign-in link</strong>
            <CopyLink url={connectLink.url} />
            <p>
              The link works for about 10 minutes. Open it on a computer, or send it to the person who runs this
              account — only someone you trust, because whoever opens it chooses which account gets connected to{' '}
              {brand.name}. When the sign-in is finished, open this page again and it will show as connected.
            </p>
          </div>
        )}
        {connections.some((conn) => conn.status === 'PENDING') && (
          <p className="section-hint" style={{ marginTop: '0.75rem' }}>
            &quot;Not finished&quot; means the sign-in was started but not completed. This page checks again by itself
            every time it opens, so a sign-in finished on another device shows up here.
          </p>
        )}
        {connections.some(
          (conn) => (conn.platform === 'INSTAGRAM' || conn.platform === 'FACEBOOK') && conn.status !== 'CONNECTED',
        ) && (
          <details className="item-fold connect-help" open>
            <summary>
              <Icon name="link" /> Instagram or Facebook not connecting on an iPhone?
            </summary>
            <p>
              The sign-in page has a <strong>Connect Account</strong> button. On an iPhone that has the Instagram or
              Facebook app, tapping it opens the app instead of the sign-in, and the app says &quot;The profile that
              you&apos;re looking for doesn&apos;t exist&quot; or &quot;the link you followed may be broken&quot;. Nothing
              is wrong with your account. Any of these works:
            </p>
            <ol>
              <li>
                <strong>On a computer:</strong> sign in to this site and press Connect.
              </li>
              <li>
                <strong>From this phone:</strong> press <strong>Sign-in link</strong>, copy it, and open it on a
                computer — or send it to whoever runs the account.
              </li>
              <li>
                <strong>iPhone only:</strong> remove the Instagram app, press Connect here in Safari, then install the
                app again.
              </li>
            </ol>
            <p>
              Instagram only connects a <strong>Business or Creator</strong> account (Instagram app → Settings → Account
              type and tools). It only has to be done once per brand.
            </p>
          </details>
        )}
        {connections.some((conn) => conn.status !== 'CONNECTED') && (
          <p className="section-hint" style={{ marginTop: '0.5rem' }}>
            On a phone, open this site in <strong>Safari or Chrome itself</strong> — not in a browser window inside
            another app, where sign-in and security checks from Instagram, Facebook or Google often fail to load.
          </p>
        )}

      </section>
      <Can do="setup"><details className="card brand-manage" id="manage" open>
        <summary>
          <Icon name="sliders" /> Brand settings — rename, edit or delete
        </summary>

        <GatedForm need="setup" action={updateBrand} className="settings-form">
          <input type="hidden" name="brandId" value={brand.id} />
          <div style={{ flex: 1, minWidth: 180 }}>
            <label htmlFor="edit-name">Name</label>
            <input type="text" name="name" id="edit-name" defaultValue={brand.name} required />
          </div>
          <div style={{ flex: 1, minWidth: 180 }}>
            <label htmlFor="edit-niche">Niche</label>
            <input type="text" name="niche" id="edit-niche" defaultValue={brand.niche} required />
          </div>
          <div>
            <label htmlFor="edit-audience">Audience</label>
            <select name="audience" id="edit-audience" defaultValue={brand.audience}>
              <option value="GENERAL">General audience</option>
              <option value="MADE_FOR_KIDS">Made for kids</option>
            </select>
          </div>
          <div style={{ flex: 1, minWidth: 160 }}>
            <label htmlFor="edit-render">Render style</label>
            <input type="text" name="renderStyle" id="edit-render" defaultValue={brand.renderStyle ?? ''} placeholder="e.g. paper-popup" />
          </div>
          <div>
            <label style={{ display: 'flex', gap: '0.4rem', alignItems: 'center', textTransform: 'none', fontWeight: 400 }}>
              <input type="checkbox" name="useAiBackground" defaultChecked={brand.useAiBackground} />
              AI-generated background art (Gemini, ~$0.03/video — off uses free stock footage)
            </label>
          </div>
          <div style={{ flex: 1, minWidth: 220 }}>
            <label htmlFor="edit-drive-folder">Drive folder (optional)</label>
            {connections.some((c) => c.platform === 'GOOGLE_DRIVE' && c.status === 'CONNECTED') ? (
              <>
                {/* The folder is picked in a pop-out window (saved straight away); this keeps it as it is when the rest of the form is saved. */}
                <input type="hidden" name="driveFolderId" value={brand.driveFolderId ?? ''} />
                <div className="drive-picker-launch">
                  <Can do="setup"><DriveFolderBrowser brandId={brand.id} currentFolders={folderList} /></Can>
                  {!brand.driveFolderId && <span className="section-hint">No folder picked yet.</span>}
                </div>
                {folderList.length > 0 && (
                  <div className="section-hint drive-folder-names" style={{ marginTop: '0.2rem' }}>
                    <FolderNames folders={folderList} />
                  </div>
                )}
                <div className="section-hint" style={{ marginTop: '0.2rem' }}>
                  Opens a window with your Drive folders. Picking one saves it right away, and you can add more than one if
                  needed. Drive videos take priority over AI/stock backgrounds.
                </div>
              </>
            ) : (
              <>
                <input
                  type="text"
                  name="driveFolderId"
                  id="edit-drive-folder"
                  defaultValue={brand.driveFolderId ?? ''}
                  placeholder="e.g. 1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms"
                />
                <div className="section-hint" style={{ marginTop: '0.2rem' }}>
                  Connect Google Drive above to pick a folder from a window, or paste its ID manually (the part of its Drive
                  URL after /folders/).
                </div>
              </>
            )}
          </div>

          {brand.driveFolderId && (
            <div>
              <label>&nbsp;</label>
              <SubmitButton formAction={syncDriveNow} className="secondary" pendingLabel="Pulling from Drive…">
                <Icon name="cloud-down" size={16} /> Pull from Drive now
              </SubmitButton>
              <div className="section-hint" style={{ marginTop: '0.2rem' }}>
                Pulls new videos from that folder right away, instead of waiting for the hourly auto-sync. Save the
                folder above first if you just changed it.
              </div>
            </div>
          )}
          <div>
            <label>Platforms</label>
            <div className="platform-ticks">
              {PLATFORMS.map((platform) => (
                <label key={platform} style={{ display: 'flex', gap: '0.3rem', alignItems: 'center', textTransform: 'none', fontWeight: 400 }}>
                  <input type="checkbox" name={`platform-${platform}`} defaultChecked={enabledPlatforms.includes(platform)} />
                  {PLATFORM_NAME[platform] ?? platform}
                </label>
              ))}
            </div>
          </div>
          <div className="settings-save">
            <SubmitButton pendingLabel="Saving…">Save changes</SubmitButton>
          </div>
        </GatedForm>

        <GatedForm need="own" action={deleteBrand} className="form-row danger-zone">
          <input type="hidden" name="brandId" value={brand.id} />
          <div style={{ flex: 1, minWidth: 220 }}>
            <label htmlFor="delete-confirm">Type &quot;{brand.slug}&quot; to permanently delete this brand and all its content</label>
            <input type="text" name="confirmSlug" id="delete-confirm" placeholder={brand.slug} />
          </div>
          <SubmitButton className="danger" pendingLabel="Deleting…">
            <Icon name="trash" size={16} /> Delete brand
          </SubmitButton>
        </GatedForm>
      </details></Can>
      </div>
    </div>
  );
}

const PIPELINE_STAGES: { icon: IconName; label: string }[] = [
  { icon: 'grid', label: 'Skill pack' },
  { icon: 'sparkles', label: 'Idea' },
  { icon: 'pencil', label: 'Script' },
  { icon: 'eye', label: 'Manager review' },
  { icon: 'film', label: 'Render' },
  { icon: 'check', label: 'Your approval' },
];

const DRIVE_LIBRARY_STAGES: { icon: IconName; label: string }[] = [
  { icon: 'folder', label: 'Your Drive clip' },
  { icon: 'gem', label: 'Niche agent' },
  { icon: 'pencil', label: 'AI caption' },
  { icon: 'eye', label: 'Manager review' },
  { icon: 'text', label: 'On-screen text' },
  { icon: 'check', label: 'Your approval' },
  { icon: 'clock', label: 'Scheduled' },
];

/**
 * The "Drive library" brand's whole studio: no brainstorming, no AI
 * video generation — new clips from the connected Drive folder get a
 * title + caption written automatically and land straight in "Pending
 * your approval" below, where picking a schedule time and approving is
 * the only manual step left.
 */
/** "Currently pulling from A, B and C." — every Drive folder the brand uses. */
function FolderNames({ folders }: { folders: { id: string; name: string }[] }) {
  const label = (f: { id: string; name: string }) =>
    f.name ? <strong>{f.name}</strong> : <>folder ID <code>{f.id}</code></>;
  return (
    <>
      Currently pulling from{' '}
      {folders.map((folder, i) => (
        <span key={folder.id}>
          {i > 0 && (i === folders.length - 1 ? ' and ' : ', ')}
          {label(folder)}
        </span>
      ))}
      .
    </>
  );
}

/** "Click here" to the priority folder in Google Drive, where anyone it is shared with can add a video. */
function PriorityLinks({ folders }: { folders: { id: string; name: string }[] }) {
  return (
    <>
      {folders.map((folder) => (
        <a key={folder.id} className="priority-link" href={`https://drive.google.com/drive/folders/${folder.id}`} target="_blank" rel="noreferrer">
          <Icon name="bolt" size={15} /> Add videos to {folder.name || 'the priority folder'} <Icon name="arrow" size={13} />
        </a>
      ))}
    </>
  );
}

type OffTopicClip = { id: string; fileName: string; skipReason: string | null; nicheVerdict?: string | null; nicheSees?: string | null };

function DriveLibrarySection({
  brand,
  pending,
  driveConnected,
  folderList,
  offTopicClips,
  driveScan = null,
}: {
  brand: Brand & { contentItems: ContentItemWithTrail[] };
  pending: number;
  driveConnected: boolean;
  folderList: { id: string; name: string }[];
  offTopicClips: OffTopicClip[];
  driveScan?: DriveScanProgress | null;
}) {
  const approved = brand.contentItems.filter((item) => item.status === 'APPROVED').length;
  const published = brand.contentItems.filter((item) => item.status === 'PUBLISHED').length;
  const priorityFolders = parseExtraDriveFolders(brand.priorityDriveFolders);

  return (
    <section className="card studio-card">
      <h2>
        <Icon name="film" /> Human Studio
      </h2>
      <p className="section-hint">
        This brand posts your own real footage. Pick the business&apos;s main Drive folder and the engine looks through
        every folder inside it — newest videos and photos first, and at most {PER_FOLDER_LIMIT} from one folder before the other
        folders have had their turn, so you never get twenty takes of the same piece. The niche agent only lets in
        the ones about <strong>{brand.niche}</strong>. Those get a title, a caption
        and a short on-screen line written for them, are checked by an AI Manager, and then wait in the
        Review tab — never more than {DRIVE_PULL_LIMIT} at a time. A photo (JPEG, PNG or WebP) becomes a short moving
        clip, the whole photo in a tall frame with a slow push-in. Your clip keeps its own sound; add music in the
        editor if you want it. Open &quot;Who did what&quot; on any clip to see every step.
      </p>

      <div className="studio-pipeline" aria-label="Drive library pipeline">
        {DRIVE_LIBRARY_STAGES.map((stage, i) => (
          <span key={stage.label} className="studio-stage-wrap">
            <span className="studio-stage">
              <Icon name={stage.icon} size={14} /> {stage.label}
            </span>
            {i < DRIVE_LIBRARY_STAGES.length - 1 && (
              <span className="studio-stage-arrow" aria-hidden="true">
                <Icon name="arrow" size={13} />
              </span>
            )}
          </span>
        ))}
      </div>

      <div className="studio-stats">
        <div className="stat-tile">
          <div className="stat-num">{pending}</div>
          <div className="stat-label">Waiting on you</div>
        </div>
        <div className="stat-tile">
          <div className="stat-num">{approved}</div>
          <div className="stat-label">Approved, ready</div>
        </div>
        <div className="stat-tile">
          <div className="stat-num">{published}</div>
          <div className="stat-label">Published</div>
        </div>
      </div>

      {driveConnected ? (
        <>
          <div className="section-hint drive-folder-names">
            {folderList.length > 0 ? (
              <FolderNames folders={folderList} />
            ) : (
              'No folder picked yet. Pick the main folder for this business — there is no need to copy videos anywhere.'
            )}
          </div>
          {brand.driveFolderId === 'root' && (
            <div className="section-hint">
              The whole of My Drive is picked, so only videos sitting at the very top are used. Pick the business&apos;s own
              main folder to have everything inside it looked through.
            </div>
          )}
          {brand.driveFolderId && brand.driveFolderId !== 'root' && (
            <div className="section-hint" data-drive-scan>
              {driveScan ? (
                <>
                  {driveScan.folders === 0 ? (
                    <>{folderList.length > 1 ? 'These folders have' : 'This folder has'} no folders inside, so their own videos are used. </>
                  ) : (
                    <>
                      Looking through <strong>{driveScan.folders.toLocaleString('en-US')}</strong> folder{driveScan.folders === 1 ? '' : 's'} inside {folderList.length > 1 ? 'them' : 'it'}.{' '}
                    </>
                  )}
                  <strong>{(driveScan.found - driveScan.photos).toLocaleString('en-US')}</strong> video{driveScan.found - driveScan.photos === 1 ? '' : 's'} and{' '}
                  <strong>{driveScan.photos.toLocaleString('en-US')}</strong> photo{driveScan.photos === 1 ? '' : 's'} found so far
                  {driveScan.notOfferedYet > 0 ? <>, {driveScan.notOfferedYet.toLocaleString('en-US')} not shown to you yet</> : null}.{' '}
                  {driveScan.finished
                    ? 'Every folder has been looked through; new videos and photos are picked up within the hour.'
                    : driveScan.reachedBackTo
                      ? `Still working back through older videos — reached ${new Date(driveScan.reachedBackTo).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })}. It carries on by itself.`
                      : 'The search has just started.'}
                </>
              ) : (
                'The folders inside it have not been looked through yet — that starts with the next check, within the hour, or press the button below.'
              )}
            </div>
          )}
          <div className="drive-picker-launch">
            <Can do="setup"><DriveFolderBrowser brandId={brand.id} currentFolders={folderList} /></Can>
          </div>
          {brand.driveFolderId && brand.driveFolderId !== 'root' && (
            <div className="priority-box">
              <strong>
                <Icon name="bolt" size={15} /> Priority folder
              </strong>
              <div className="section-hint">
                Videos and photos in here always load first, before the general folders above, and skip the niche check. You
                still approve each one. If {DRIVE_PULL_LIMIT} videos are already waiting, they come in as places free up, or straight away when you
                press Reshuffle. Files up to 200 MB.
              </div>
              <div className="drive-picker-launch">
                <PriorityLinks folders={priorityFolders} />
                <Can do="setup"><DriveFolderBrowser brandId={brand.id} currentFolders={priorityFolders} list="priority" /></Can>
              </div>
            </div>
          )}
        </>
      ) : (
        <div className="section-hint">
          Connect Google Drive in <a href="#accounts">Setup</a> first, then pick a folder there.
        </div>
      )}

      {brand.driveFolderId && (
        <GatedForm need="edit" action={syncDriveNow} className="brainstorm-bar" style={{ marginTop: '0.8rem' }}>
          <input type="hidden" name="brandId" value={brand.id} />
          <SubmitButton className="brainstorm-cta" pendingLabel="Pulling from Drive… about a minute">
            <Icon name="cloud-down" size={18} /> Pull from Drive now
          </SubmitButton>
          <span className="section-hint" style={{ margin: 0 }}>
            Loads matching clips until {DRIVE_PULL_LIMIT} are waiting for you, a few per pull. The niche agent also
            does this by itself every 15 minutes.
          </span>
        </GatedForm>
      )}

      <div className="niche-rule">
        <Icon name="eye" size={15} />
        <span>
          Only clips that match this brand&apos;s niche are loaded: <strong>{brand.niche}</strong>. The niche agent
          looks at each clip first; anything that is not about that — or that it cannot be sure about — is set
          aside below, where you can overrule it. Each time you do, it learns where you draw the line. Nothing is
          ever changed in your Drive.
        </span>
      </div>

      {offTopicClips.length > 0 && (
        <details className="item-fold off-topic">
          <summary>
            <Icon name="folder" size={14} /> Not on topic — {offTopicClips.length} set aside
          </summary>
          <p className="section-hint" style={{ margin: '0.5rem 0' }}>
            These clips were found in your folder but the niche agent did not count them as {brand.niche} content,
            so they were not loaded. The files are still in your Drive, untouched. If it got one wrong, bring it
            in — it will treat clips like that one as matching from then on.
          </p>
          <ul className="off-topic-list">
            {offTopicClips.map((clip) => (
              <li key={clip.id}>
                <div className="off-topic-text">
                  <span className="off-topic-name">
                    {clip.fileName}{' '}
                    <span className={`pill niche-${clip.nicheVerdict === 'UNSURE' ? 'UNSURE' : 'NO_MATCH'}`}>
                      {clip.nicheVerdict === 'UNSURE' ? 'Not sure' : 'Off niche'}
                    </span>
                  </span>
                  {clip.nicheSees && <span className="off-topic-reason">Shows: {clip.nicheSees}</span>}
                  {clip.skipReason && <span className="off-topic-reason">{clip.skipReason}</span>}
                </div>
                <GatedForm need="edit" action={includeOffTopicClip}>
                  <input type="hidden" name="brandId" value={brand.id} />
                  <input type="hidden" name="clipId" value={clip.id} />
                  <SubmitButton className="secondary" pendingLabel="Bringing it in…">
                    Bring it in anyway
                  </SubmitButton>
                </GatedForm>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

const AUTO_POST_STAGES: { icon: IconName; label: string }[] = [
  { icon: 'folder', label: 'Your ready-made clip' },
  { icon: 'pencil', label: 'AI caption' },
  { icon: 'eye', label: 'Manager review' },
  { icon: 'bolt', label: 'Posted — no approval step' },
];

/**
 * "Auto Post" brands: for footage that's already fully edited and ready to
 * post as-is — no finishing pass, no human approval. The ONE control the
 * operator has over this is the pause toggle below, since otherwise
 * nothing here waits on a person at all before something goes out on a
 * real connected account.
 */
function AutoPostSection({
  brand,
  driveConnected,
  folderList,
}: {
  brand: Brand & { contentItems: ContentItemWithTrail[] };
  driveConnected: boolean;
  folderList: { id: string; name: string }[];
}) {
  const published = brand.contentItems.filter((item) => item.status === 'PUBLISHED').length;
  const failed = brand.contentItems.filter((item) => item.status === 'FAILED').length;

  return (
    <section className="card studio-card">
      <h2>
        <Icon name="bolt" /> Auto Post
      </h2>
      <p className="section-hint">
        This brand posts your own already-edited footage exactly as uploaded — no hook text burned in, no music
        mixed in, nothing cropped or trimmed. New clips from the Drive folder you pick in Setup get a title and caption
        written automatically, checked once by an AI Manager, and then <strong>post immediately — nobody reviews
        them first.</strong> Open &quot;Who did what&quot; on any video to see every step, including the
        auto-approval.
      </p>

      <div className="studio-pipeline" aria-label="Auto Post pipeline">
        {AUTO_POST_STAGES.map((stage, i) => (
          <span key={stage.label} className="studio-stage-wrap">
            <span className="studio-stage">
              <Icon name={stage.icon} size={14} /> {stage.label}
            </span>
            {i < AUTO_POST_STAGES.length - 1 && (
              <span className="studio-stage-arrow" aria-hidden="true">
                <Icon name="arrow" size={13} />
              </span>
            )}
          </span>
        ))}
      </div>

      <div className={brand.autoPostPaused ? 'notice-banner' : 'info-banner'} style={{ marginTop: '0.8rem' }}>
        {brand.autoPostPaused ? (
          <>Auto Post is <strong>paused</strong> for this brand — new clips won&apos;t post until you resume it.</>
        ) : (
          <>
            Auto Post is <strong>live</strong> for this brand — new clips post immediately with no review. Pause it
            anytime below.
          </>
        )}
        <GatedForm need="approve" action={toggleAutoPostPaused} style={{ marginTop: '0.5rem' }}>
          <input type="hidden" name="brandId" value={brand.id} />
          <SubmitButton className={brand.autoPostPaused ? undefined : 'danger'} pendingLabel="Saving…">
            <Icon name={brand.autoPostPaused ? 'play' : 'pause'} size={16} />{' '}
            {brand.autoPostPaused ? 'Resume Auto Post' : 'Pause Auto Post'}
          </SubmitButton>
        </GatedForm>
      </div>

      <div className="studio-stats">
        <div className="stat-tile">
          <div className="stat-num">{published}</div>
          <div className="stat-label">Posted</div>
        </div>
        <div className="stat-tile">
          <div className="stat-num">{failed}</div>
          <div className="stat-label">Failed to post</div>
        </div>
      </div>

      {driveConnected ? (
        <>
          <div className="section-hint drive-folder-names">
            {folderList.length > 0 ? <FolderNames folders={folderList} /> : 'No folder picked yet.'}
          </div>
          <div className="drive-picker-launch">
            <Can do="setup"><DriveFolderBrowser brandId={brand.id} currentFolders={folderList} /></Can>
          </div>
        </>
      ) : (
        <div className="section-hint">
          Connect Google Drive in <a href="#accounts">Setup</a> first, then pick a folder there.
        </div>
      )}

      {brand.driveFolderId && (
        <GatedForm need="approve" action={syncDriveNow} className="brainstorm-bar" style={{ marginTop: '0.8rem' }}>
          <input type="hidden" name="brandId" value={brand.id} />
          <SubmitButton className="brainstorm-cta" disabled={brand.autoPostPaused} pendingLabel="Checking Drive…">
            <Icon name="cloud-down" size={18} /> Check Drive for new videos now
          </SubmitButton>
          <span className="section-hint" style={{ margin: 0 }}>
            Also checked automatically every hour — this just does it right now instead of waiting.
          </span>
        </GatedForm>
      )}
    </section>
  );
}

/**
 * Each brand's own AI Studio: pick a skill pack (sets tone + pillars + a
 * matching video accent color in one click), see the automated pipeline
 * at a glance, then run it. Everything from "Brainstorm" through a
 * rendered, captioned reel happens with no further input — the only
 * manual step left anywhere on this page is Approve/Reject below.
 */
function StudioSection({
  brand,
  moodboard,
  pillars,
  competitors,
  images,
  pending,
}: {
  brand: Brand & { contentItems: ContentItemWithTrail[] };
  moodboard: Moodboard | null;
  pillars: string[];
  competitors: string[];
  images: string[];
  pending: number;
}) {
  const approved = brand.contentItems.filter((item) => item.status === 'APPROVED').length;
  const published = brand.contentItems.filter((item) => item.status === 'PUBLISHED').length;
  const activePackId = SKILL_PACKS.find((pack) => pack.renderStyle === brand.renderStyle)?.id;

  return (
    <section className="card studio-card">
      <h2>
        <Icon name="sparkles" /> Ai Studio
      </h2>
      <p className="section-hint">
        Fully automated: pick a skill pack below, hit brainstorm, and the AI writes the idea and the script, an AI
        Manager reviews the script before anything gets rendered (sending it back for one automatic redo if it&apos;s
        off-brief or broken), then it renders a free animated reel on its own. The only thing it ever waits on you
        for is the final approval. Open &quot;Who did what&quot; on any video to see every step.
      </p>

      <div className="studio-pipeline" aria-label="Automated pipeline">
        {PIPELINE_STAGES.map((stage, i) => (
          <span key={stage.label} className="studio-stage-wrap">
            <span className="studio-stage">
              <Icon name={stage.icon} size={14} /> {stage.label}
            </span>
            {i < PIPELINE_STAGES.length - 1 && (
              <span className="studio-stage-arrow" aria-hidden="true">
                <Icon name="arrow" size={13} />
              </span>
            )}
          </span>
        ))}
      </div>

      <div className="studio-stats">
        <div className="stat-tile">
          <div className="stat-num">{pending}</div>
          <div className="stat-label">Waiting on you</div>
        </div>
        <div className="stat-tile">
          <div className="stat-num">{approved}</div>
          <div className="stat-label">Approved, ready</div>
        </div>
        <div className="stat-tile">
          <div className="stat-num">{published}</div>
          <div className="stat-label">Published</div>
        </div>
      </div>

      <div className="skillpack-grid">
        {SKILL_PACKS.map((pack) => (
          <GatedForm need="setup" action={applySkillPack} key={pack.id}>
            <input type="hidden" name="brandId" value={brand.id} />
            <input type="hidden" name="skillPackId" value={pack.id} />
            <button type="submit" className={`skillpack-card${pack.id === activePackId ? ' active' : ''}`}>
              <span className="skillpack-icon" aria-hidden="true">
                {pack.icon}
              </span>
              <span className="skillpack-name">{pack.name}</span>
              <span className="skillpack-tagline">{pack.tagline}</span>
              {pack.id === activePackId && <span className="skillpack-active-badge">Active</span>}
            </button>
          </GatedForm>
        ))}
      </div>

      <AiVideoSkill brandId={brand.id} enabled={brand.useAiVideo} kids={brand.audience === 'MADE_FOR_KIDS'} />

      <GatedForm need="edit" action={brainstormIdeas} className="brainstorm-bar">
        <input type="hidden" name="brandId" value={brand.id} />
        <div>
          <label htmlFor="mb-count">Ideas to generate</label>
          <input type="number" name="count" id="mb-count" defaultValue={2} min={1} max={10} style={{ width: 70 }} />
        </div>
        <SubmitButton className="brainstorm-cta" pendingLabel="Brainstorming… this takes a minute">
          <Icon name="sparkles" size={18} /> Brainstorm ideas now
        </SubmitButton>
        <span className="section-hint" style={{ margin: 0 }}>
          Each idea runs all the way to a rendered reel, waiting for you in the Review tab.
        </span>
      </GatedForm>

      <details className="studio-finetune">
        <summary>Fine-tune manually</summary>
        <p className="section-hint" style={{ marginTop: '0.6rem' }}>
          A skill pack is just a starting point — edit anything here and it sticks until you pick another pack.
          Competitor links are used as <strong>style and topic inspiration only</strong>; the AI never copies or
          reposts a competitor&apos;s actual content.
        </p>
        <GatedForm need="setup" action={saveMoodboard} className="form-grid">
          <input type="hidden" name="brandId" value={brand.id} />
          <div>
            <label htmlFor="mb-tone">Tone notes</label>
            <input
              type="text"
              name="toneNotes"
              id="mb-tone"
              defaultValue={moodboard?.toneNotes ?? ''}
              placeholder="e.g. warm, playful, short punchy sentences"
            />
          </div>
          <div>
            <label htmlFor="mb-pillars">Content pillars (one per line)</label>
            <textarea name="contentPillars" id="mb-pillars" rows={3} defaultValue={pillars.join('\n')} placeholder={'e.g. morning routines\nbefore/after transformations'} />
          </div>
          <div>
            <label htmlFor="mb-competitors">Competitors to draw inspiration from (one link per line)</label>
            <textarea
              name="competitorLinks"
              id="mb-competitors"
              rows={3}
              defaultValue={competitors.join('\n')}
              placeholder={'https://youtube.com/@someaccount\nhttps://instagram.com/someaccount'}
            />
          </div>
          <div>
            <label htmlFor="mb-images">Reference image URLs (one per line)</label>
            <textarea name="referenceImageUrls" id="mb-images" rows={3} defaultValue={images.join('\n')} />
          </div>
          <SubmitButton style={{ justifySelf: 'start' }} pendingLabel="Saving…">
            Save moodboard
          </SubmitButton>
        </GatedForm>
      </details>
    </section>
  );
}

/** "3 hours ago" — short enough for a list row. */
/** Which model gave a ruling, in plain words. */
function judgeName(model: string): string {
  if (!model) return '';
  if (model === 'stand-in') return 'a stand-in (no AI key on this deployment)';
  const match = model.match(/^claude-([a-z]+)-(\d+)-(\d+)/);
  return match ? `Claude ${match[1]![0]!.toUpperCase()}${match[1]!.slice(1)} ${match[2]}.${match[3]}` : model;
}

/**
 * The "on duty" line for a background agent: what it is for, when it last
 * did a round, what that round found, and the few before it. Closed until
 * opened; the closed line still says when the agent is late or switched off.
 */
function AgentStrip({
  name,
  icon,
  status,
  everyMinutes,
  job,
  idle,
  off = false,
}: {
  name: string;
  icon: IconName;
  status: AgentStatus | null;
  everyMinutes: number;
  job: ReactNode;
  /** Shown before the first round. */
  idle: string;
  off?: boolean;
}) {
  const last = status?.lastRanAt ?? null;
  // Three missed rounds in a row is worth saying out loud.
  const late = !!last && Date.now() - last.getTime() > everyMinutes * 60_000 * 3 + 10 * 60_000;
  const state = off ? 'off' : late ? 'late' : 'on';
  const every = everyMinutes >= 60 ? 'every hour' : `every ${everyMinutes} minutes`;
  return (
    <details className={`agent-strip is-${state}`} id={`agent-${name.split(' ')[0]!.toLowerCase()}`}>
      <summary className="agent-strip-top">
        <span className="agent-dot" aria-hidden="true" />
        <Icon name={icon} size={16} />
        <strong>{name}</strong>
        <span className="agent-state">{off ? 'Switched off' : late ? 'Running late' : 'On duty'}</span>
        <span className="agent-when">{last ? `Last round ${ago(last)}` : 'No round yet'}</span>
        <Icon name="chevron" size={14} className="fold-chevron" />
      </summary>
      <div className="agent-job">
        {job} {off ? 'Turn it on below.' : `Works ${every}.`}
      </div>
      <div className="agent-note">{status?.recent[0]?.summary ?? idle}</div>
      {status && status.recent.length > 1 && (
        <details className="agent-log">
          <summary>Earlier rounds</summary>
          <ul>
            {status.recent.slice(1).map((run) => (
              <li key={run.ranAt.toISOString()}>
                <span>{ago(run.ranAt)}</span>
                {run.summary}
              </li>
            ))}
          </ul>
        </details>
      )}
    </details>
  );
}

/**
 * The manager agent on a brand page: its strip, the brand memory every agent
 * reads, and the earned-freedom switch (Human Studio only, off until the owner
 * turns it on).
 */
function ManagerSection({ brand, status, canAct }: { brand: Brand; status: AgentStatus | null; canAct: boolean }) {
  const memory = parseBrandMemory(brand.memory);
  const acts = brand.trustLevel === 'ACTS';
  const bullets = (entries: string[]) => (
    <ul>
      {entries.map((entry) => (
        <li key={entry}>{entry}</li>
      ))}
    </ul>
  );
  return (
    <>
      <AgentStrip
        name="Manager agent"
        icon="sparkles"
        status={status}
        everyMinutes={60}
        job={
          <>
            Keeps one shared memory for this brand that every other agent reads before it works, writes your morning
            brief, and tracks how much the agents can be trusted here.
          </>
        }
        idle="Starts within the hour: it reads what the other agents and your decisions have shown so far."
      />
      <details className="taste-fold" id="memory">
        <summary>
          <Icon name="sparkles" size={15} />
          <span>Brand memory — what every agent knows about this brand</span>
          <span className="taste-count">{memory ? (brand.memoryAt ? `updated ${ago(brand.memoryAt)}` : 'ready') : 'not written yet'}</span>
          <Icon name="chevron" size={14} className="taste-chevron" />
        </summary>
        <div className="taste-body">
          {memory ? (
            <>
              {memory.summary && <p>{memory.summary}</p>}
              {memory.works.length > 0 && (
                <div className="memory-list">
                  <strong>What works</strong>
                  {bullets(memory.works)}
                </div>
              )}
              {memory.avoid.length > 0 && (
                <div className="memory-list">
                  <strong>What to stay away from</strong>
                  {bullets(memory.avoid)}
                </div>
              )}
              {memory.voice && (
                <p>
                  <strong>Voice:</strong> {memory.voice}
                </p>
              )}
              {memory.timing && (
                <p>
                  <strong>Timing:</strong> {memory.timing}
                </p>
              )}
              {memory.watch.length > 0 && (
                <div className="memory-list">
                  <strong>Keeping an eye on</strong>
                  {bullets(memory.watch)}
                </div>
              )}
              <p className="taste-note">
                Written by the manager agent from your approvals and rejects, how posts did, the reach and timing
                agents&apos; findings and the comments that went out. Rewritten when something new happens, at most once a
                day. The niche, reach, engagement, review and idea agents all read it before they work.
              </p>
            </>
          ) : (
            <p>
              The manager agent writes this brand&apos;s first memory in its next round, from everything the other agents
              and your decisions have shown so far.
            </p>
          )}
        </div>
      </details>
      {canAct && (
        <details className="taste-fold" id="freedom">
          <summary>
            <Icon name="check" size={15} />
            <span>Earned freedom {brand.earnedFreedom ? 'is on' : 'is off'}</span>
            <span className="taste-count">{acts ? 'trusted to act' : 'still asks you'}</span>
            <Icon name="chevron" size={14} className="taste-chevron" />
          </summary>
          <div className="taste-body">
            <GatedForm need="own" action={setEarnedFreedom} className={`talk-auto${brand.earnedFreedom ? ' on' : ''}`}>
              <input type="hidden" name="brandId" value={brand.id} />
              <input type="hidden" name="on" value={brand.earnedFreedom ? '0' : '1'} />
              <div>
                <p>{brand.trustNote ?? `The agents start out asking you about everything. They earn trust after ${FREEDOM.minOwnerApprovals} approvals with few rejects.`}</p>
                <p>
                  {brand.earnedFreedom
                    ? `While the agents are trusted here, the manager may approve one waiting video a day itself (reach check ${FREEDOM.minReach}/10 or better, never a kids video). It posts no sooner than ${FREEDOM.stopWindowHours} hours later, so you can withdraw it from its card. One withdrawal or reject and it goes back to asking you for ${FREEDOM.coolOffDays} days.`
                    : `Turn it on to let the manager approve one strong video a day once it has earned your trust. It always leaves you ${FREEDOM.stopWindowHours} hours to stop it. Until then, nothing goes out without your approval.`}
                </p>
              </div>
              <SubmitButton className={brand.earnedFreedom ? 'ghost' : ''} pendingLabel={brand.earnedFreedom ? 'Turning off…' : 'Turning on…'}>
                {brand.earnedFreedom ? 'Turn off' : 'Turn on'}
              </SubmitButton>
            </GatedForm>
          </div>
        </details>
      )}
    </>
  );
}

function ago(date: Date): string {
  const minutes = Math.max(0, Math.round((Date.now() - date.getTime()) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}

/**
 * One video as a row in a list: what it is, where it stands, and — once
 * opened — its whole card. Rows that share a `group` open one at a time,
 * so a list of twenty videos is twenty lines, not twenty full cards.
 */
function VideoRow({
  item,
  posting,
  fromDrive = false,
  group,
  open = false,
  lead,
}: {
  item: ContentItemWithTrail;
  posting: PostingContext;
  fromDrive?: boolean;
  /** Rows with the same group name close each other. */
  group: string;
  open?: boolean;
  /** Shown before the title — the time of day on the schedule. */
  lead?: ReactNode;
}) {
  const platform = item.platform as Platform;
  const platformName = PLATFORM_NAME[item.platform] ?? item.platform;
  const placements = PLACEMENT_OPTIONS[platform]
    ? resolvePlacements(platform, item.placements, posting.defaultPlacements)
        .map((placement) => placementLabel(platform, placement))
        .join(' + ')
    : null;
  const failure = item.activityLog.filter((entry) => entry.action === 'Publish failed').at(-1)?.detail;
  const nicheFlag =
    item.status === 'PENDING_APPROVAL' && (item.nicheVerdict === 'NO_MATCH' || item.nicheVerdict === 'UNSURE') ? item.nicheVerdict : null;

  let detail: string;
  if (item.status === 'PENDING_APPROVAL') detail = `${platformName} · loaded ${ago(item.createdAt)}`;
  else if (item.status === 'APPROVED') {
    detail = [
      placements ? `${platformName} · ${placements}` : platformName,
      item.scheduledFor && item.requestedFor ? 'moved by the timing agent' : null,
      item.scheduleLocked ? 'pinned' : null,
    ]
      .filter(Boolean)
      .join(' · ');
  } else if (item.status === 'PUBLISHED') detail = `${platformName} · published ${ago(item.updatedAt)}`;
  else if (item.status === 'FAILED') detail = `${platformName} · ${failure ? plainPublishFailure(failure, 80, true) : 'did not go out'}`;
  else if (item.status === 'REJECTED') detail = `${platformName} · rejected ${ago(item.updatedAt)}`;
  else detail = `${platformName} · created ${ago(item.createdAt)}`;

  return (
    <details className="vrow" id={`item-${item.id}`} data-status={item.status} open={open} {...{ name: group }}>
      <summary>
        {lead ? <span className="vrow-lead">{lead}</span> : null}
        <PlatformMarks platforms={[item.platform]} size={15} />
        <span className="vrow-main">
          <strong>{item.topic}</strong>
          <small>
            {posting.twins[item.id] && <b className="twin-mark">{item.status === 'APPROVED' ? 'Booked twice?' : 'Repeat?'}</b>}
            {detail}
          </small>
        </span>
        {nicheFlag && <span className={`pill niche-${nicheFlag}`}>{nicheFlag === 'NO_MATCH' ? 'Off niche' : 'Not sure it fits'}</span>}
        <span className={`pill status-${item.status}`}>{STATUS_LABEL[item.status] ?? item.status}</span>
        <Icon name="chevron" size={18} className="vrow-chevron" />
      </summary>
      {nicheFlag && (
        <div className={`niche-flag is-${nicheFlag}`}>
          <Icon name="gem" size={16} />
          <div className="niche-flag-text">
            <strong>{nicheFlag === 'NO_MATCH' ? 'The niche agent says this clip does not match this brand’s niche.' : 'The niche agent is not sure this clip matches this brand’s niche.'}</strong>
            {item.nicheNote && <span>{item.nicheNote}</span>}
          </div>
          <GatedForm need="edit" action={keepFlaggedClip}>
            <input type="hidden" name="id" value={item.id} />
            <SubmitButton className="secondary" pendingLabel="Keeping…">
              It belongs — keep it
            </SubmitButton>
          </GatedForm>
        </div>
      )}
      <TwinNote item={item} posting={posting} />
      <ContentItemCard item={item} posting={posting} fromDrive={fromDrive} />
    </details>
  );
}

const TWIN_WHY: Record<Twin['reason'], string> = {
  FILE: 'the same video file',
  TITLE: 'the same title',
  WEIGHT: 'the same carat weight',
  WORDS: 'nearly the same title',
};

/** "Booked for Fri 25 Dec, 18:00 on YouTube", "Posted 17 Dec …", "Also waiting for review". */
function twinWhere(twin: Twin, zone: string): string {
  const on = twin.platforms.map((platform) => PLATFORM_NAME[platform] ?? platform).join(', ');
  if (twin.state === 'WAITING') return 'Also waiting for review';
  if (twin.state === 'BOOKED') return twin.at ? `Booked for ${formatLocal(twin.at, zone)} on ${on}` : `Approved for ${on}, no time set`;
  return `Posted ${twin.at ? formatLocal(twin.at, zone).split(',')[0] : ''} on ${on}`;
}

/** The double-booking guard on an opened card. It only points; nothing is stopped. */
function TwinNote({ item, posting }: { item: ContentItemWithTrail; posting: PostingContext }) {
  const twins = posting.twins[item.id];
  if (!twins) return null;
  const booked = item.status === 'APPROVED';
  return (
    <div className="niche-flag twin-note">
      <Icon name="alert" size={16} />
      <div className="niche-flag-text">
        <strong>{booked ? 'This may be going out twice.' : 'You may already have this one.'}</strong>
        <ul>
          {twins.slice(0, 3).map((twin) => (
            <li key={`${twin.id}-${twin.state}`}>
              {twinWhere(twin, posting.timeZone)}: {TWIN_WHY[twin.reason]}
              {twin.reason === 'TITLE' || twin.reason === 'FILE' ? '' : `, “${twin.title}”`}.{' '}
              {(twin.state === 'BOOKED' || posting.onPage.has(twin.id)) && <a href={`#item-${twin.id}`}>See it</a>}
            </li>
          ))}
        </ul>
        {twins.length > 3 && <span>And {twins.length - 3} more.</span>}
        <span>{booked ? 'If it is one piece, cancel one or move it further away.' : 'If it is another piece, approve it as usual. A clearer title helps people tell them apart.'}</span>
      </div>
    </div>
  );
}

/** An instant as the value of a date-and-time box, on the audience's clock. */
function localBoxValue(date: Date, zone: string): string {
  const { year, month, day, hour, minute } = localParts(date, zone);
  const two = (value: number) => String(value).padStart(2, '0');
  return `${year}-${two(month)}-${two(day)}T${two(hour)}:${two(minute)}`;
}

/**
 * The Schedule tab: everything approved, in the order it goes out, day by
 * day on the audience's clock — with the week at a glance on top.
 */
async function ScheduleView({ brandId, items, posting }: { brandId: string; items: ContentItemWithTrail[]; posting: PostingContext }) {
  const canMove = viewerCan(await currentViewer(), 'approve');
  const zone = posting.timeZone;
  const zoneLabel = timeZoneLabel(zone);
  const now = new Date();
  const keyOf = (date: Date) => {
    const parts = localParts(date, zone);
    return `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
  };
  const timed = items
    .filter((item) => item.scheduledFor)
    .sort((a, b) => a.scheduledFor!.getTime() - b.scheduledFor!.getTime() || a.id.localeCompare(b.id));
  const untimed = items.filter((item) => !item.scheduledFor);

  const days: { key: string; label: string; items: ContentItemWithTrail[] }[] = [];
  const todayKey = keyOf(now);
  const tomorrowKey = keyOf(new Date(now.getTime() + 86_400_000));
  for (const item of timed) {
    const key = keyOf(item.scheduledFor!);
    let day = days.find((entry) => entry.key === key);
    if (!day) {
      const dateText = formatLocal(item.scheduledFor!, zone).split(',')[0]!;
      day = { key, label: key === todayKey ? `Today · ${dateText}` : key === tomorrowKey ? `Tomorrow · ${dateText}` : dateText, items: [] };
      days.push(day);
    }
    day.items.push(item);
  }
  const week = Array.from({ length: 7 }, (_, offset) => {
    const date = new Date(now.getTime() + offset * 86_400_000);
    const parts = localParts(date, zone);
    const key = keyOf(date);
    return { key, weekday: offset === 0 ? 'Today' : WEEKDAY_NAMES[parts.weekday]!, day: parts.day, count: days.find((entry) => entry.key === key)?.items.length ?? 0 };
  });
  const next = timed.find((item) => item.scheduledFor!.getTime() >= now.getTime()) ?? timed[0];
  const timeOf = (date: Date) => formatLocal(date, zone).split(', ')[1] ?? '';

  return (
    <section className="schedule-view">
      <div className="review-head">
        <div>
          <h2>
            <Icon name="calendar" /> Schedule
            <span className="review-count">{items.length}</span>
          </h2>
          <p className="section-hint">
            {next ? (
              <>
                Next out: <strong>{next.topic}</strong>, {formatLocal(next.scheduledFor!, zone)} {zoneLabel} time. Times
                are shown on your audience&apos;s clock.
              </>
            ) : (
              <>Approved videos wait here until they go out. Times are shown on your audience&apos;s clock ({zoneLabel}).</>
            )}
          </p>
        </div>
      </div>

      <div className="week-strip" aria-label="The next seven days">
        {week.map((day) =>
          day.count > 0 ? (
            <a key={day.key} href={`#day-${day.key}`} className="week-day has-posts">
              <span>{day.weekday}</span>
              <strong>{day.day}</strong>
              <em>
                {day.count} {day.count === 1 ? 'post' : 'posts'}
              </em>
            </a>
          ) : (
            <div key={day.key} className="week-day">
              <span>{day.weekday}</span>
              <strong>{day.day}</strong>
              <em>—</em>
            </div>
          ),
        )}
      </div>

      {items.length === 0 && (
        <div className="empty-state">
          <Icon name="calendar" size={22} />
          <div>
            <strong>Nothing is scheduled.</strong>
            <span>
              Approve a video in <a href="#review">Review</a> and it appears here with its time.
            </span>
          </div>
        </div>
      )}

      {canMove && timed.length > 0 && (
        <p className="section-hint move-hint">
          <span aria-hidden="true" /> Hold this mark on a post and drag it up or down, or drop it on another day. For an exact time, open the post.
        </p>
      )}
      <ScheduleBoard
        brandId={brandId}
        week={week}
        canMove={canMove}
        days={days.map((day) => ({
          key: day.key,
          label: day.label,
          posts: day.items.map((item) => ({
            id: item.id,
            title: item.topic,
            at: item.scheduledFor!.toISOString(),
            time: timeOf(item.scheduledFor!),
            movable: !item.publishClaimedAt && item.scheduledFor!.getTime() > now.getTime() + 5 * 60_000,
            row: (
              <VideoRow item={item} posting={posting} group="schedule-open" lead={<SlotTime id={item.id} time={timeOf(item.scheduledFor!)} />} />
            ),
          })),
        }))}
      />

      {untimed.length > 0 && (
        <div className="day-group">
          <h3 className="day-title">
            Approved, no time set
            <span>publish by hand</span>
          </h3>
          <div className="vlist">
            {untimed.map((item) => (
              <VideoRow key={item.id} item={item} posting={posting} group="schedule-open" />
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

/**
 * Why a publish failed, in plain words where the reason is known. `short`
 * is the one-line version for a list row; otherwise the full explanation
 * shown on the opened card.
 */
function plainPublishFailure(detail: string, maxChars: number, short = false): string {
  if (detail.includes('videoFile.s3key')) {
    return short
      ? 'a fault on our side, since fixed — safe to try again'
      : "the video file never reached YouTube — a fault on our side, since fixed. It's safe to try again.";
  }
  if (isYouTubeDailyLimit(detail)) {
    return short
      ? "YouTube's daily upload limit was used up — safe to try again"
      : "YouTube's daily upload limit for this channel was used up that day. Nothing is wrong with the video. Try again: if the limit is used up again, it now waits and goes out by itself after the limit resets.";
  }
  return detail.slice(0, maxChars);
}

/** The History tab: what went out, what failed and what was turned down — with a filter. */
function HistoryView({ items, posting }: { items: ContentItemWithTrail[]; posting: PostingContext }) {
  const count = (status: string) => items.filter((item) => item.status === status).length;
  const filters = [
    { value: 'ALL', label: 'All', count: items.length },
    { value: 'FAILED', label: 'Needs attention', count: count('FAILED') },
    { value: 'PUBLISHED', label: 'Published', count: count('PUBLISHED') },
    { value: 'REJECTED', label: 'Rejected', count: count('REJECTED') },
  ].filter((filter) => filter.value === 'ALL' || filter.count > 0);

  return (
    <section className="history-view">
      <div className="review-head">
        <div>
          <h2>
            <Icon name="clock" /> History
            <span className="review-count">{items.length}</span>
          </h2>
          <p className="section-hint">Everything that has gone out, failed or been turned down. Open one to see the details.</p>
        </div>
      </div>
      {items.length === 0 ? (
        <div className="empty-state">
          <Icon name="clock" size={22} />
          <div>
            <strong>No history yet.</strong>
            <span>Videos appear here once they are published or rejected.</span>
          </div>
        </div>
      ) : (
        <>
          {filters.length > 2 && (
            <div className="filter-chips" role="radiogroup" aria-label="Show">
              {filters.map((filter, index) => (
                <label key={filter.value} className="filter-chip">
                  <input type="radio" name="history-filter" value={filter.value} defaultChecked={index === 0} />
                  {filter.label} <b>{filter.count}</b>
                </label>
              ))}
            </div>
          )}
          <div className="vlist">
            {items.map((item) => (
              <VideoRow key={item.id} item={item} posting={posting} group="history-open" />
            ))}
          </div>
        </>
      )}
    </section>
  );
}

/** The other cards that came out of the same approval. */
function relativesOf(item: ContentItemWithTrail, posting: PostingContext) {
  return (posting.family[item.copyOfId ?? item.id] ?? []).filter((member) => member.id !== item.id);
}

function destinationsFor(item: ContentItemWithTrail, posting: PostingContext) {
  const relatives = relativesOf(item, posting);
  return posting.destinations.map((choice) => {
    const own = choice.platform === item.platform;
    const taken = relatives.some((member) => member.platform === choice.platform && member.status !== 'REJECTED');
    return {
      ...choice,
      own,
      off: taken ? 'This video already has its own card for it' : choice.off,
      options: PLACEMENT_OPTIONS[choice.platform] ?? null,
      ticked: resolvePlacements(choice.platform, own ? item.placements : null, posting.defaultPlacements),
    };
  });
}

/** The waiting videos as "Swipe to review" shows them: same choices as the card, with its defaults. */
function swipeCards(items: ContentItemWithTrail[], posting: PostingContext, fromDrive: boolean): SwipeCard[] {
  return items.flatMap((item) => {
    if (!item.assetPath || !/^https?:\/\//.test(item.assetPath)) return [];
    const canChoose = fromDrive && !!item.rawAssetPath;
    const choices = destinationsFor(item, posting).filter((choice) => canChoose || choice.own);
    return [
      {
        id: item.id,
        title: item.topic,
        caption: item.caption ?? '',
        src: item.assetPath,
        priority: item.nicheVerdict === 'PRIORITY',
        kids: item.madeForKids,
        reachScore: parseReachCheck(item.reachCheck)?.score ?? null,
        twin: posting.twins[item.id] ? `${twinWhere(posting.twins[item.id]![0]!, posting.timeZone)}: ${TWIN_WHY[posting.twins[item.id]![0]!.reason]}.` : null,
        canChoose,
        places: choices.map((choice) => {
          const placements = (choice.options ?? []).filter((option) => option.available && choice.ticked.includes(option.placement));
          return {
            platform: choice.platform,
            name: PLATFORM_NAME[choice.platform] ?? choice.platform,
            placements: placements.map((option) => option.placement),
            placementNames: choice.options ? placements.map((option) => option.label).join(' + ') : 'Short',
            own: choice.own,
            // A single-social card can be approved before its account is connected, as on the full card.
            off: canChoose ? choice.off : null,
          };
        }),
      },
    ];
  });
}

function ContentItemCard({
  item,
  posting,
  fromDrive = false,
}: {
  item: ContentItemWithTrail;
  posting: PostingContext;
  /** Human Studio brands: the clip came from Drive, so the reject note says the file there is left alone. */
  fromDrive?: boolean;
}) {
  const isPlayableVideo = !!item.assetPath && /^https?:\/\//.test(item.assetPath);
  const isLocalOnlyAsset = !!item.assetPath && !isPlayableVideo;
  const isPending = item.status === 'PENDING_APPROVAL';
  // Posted (or rejected) over 30 days ago: the stored copy is gone, the Drive original is not (pipeline/posted-video-cleanup.ts).
  const storedCopyRemoved = (item.status === 'PUBLISHED' || item.status === 'REJECTED') && !item.assetPath && !!item.rawAssetPath;
  // Human Studio: the reach agent's advice on a waiting video (agents/reach-agent.ts).
  const reach = parseReachCheck(item.reachCheck);
  // Set once the clip has been saved from the in-page editor — lets the
  // badge below name the actual song instead of a generic "music added".
  const editedTrackName = item.editorState ? parseClipEdit(item.editorState, '').musicTrackName : null;
  // Why the last publish attempt failed, in plain words, for the retry row
  // on a FAILED card. The newest "Publish failed" entry wins whichever way
  // the trail happens to be sorted.
  const lastFailure = item.activityLog
    .filter((entry) => entry.action === 'Publish failed' || entry.action === 'Uploaded, but needs attention')
    .reduce<ActivityLogEntry | null>((latest, entry) => (!latest || entry.createdAt > latest.createdAt ? entry : latest), null);
  const lastPublishError = lastFailure?.detail ? plainPublishFailure(lastFailure.detail, 220) : null;
  const canEditInPage = isPending && !!item.rawAssetPath && /^https?:\/\//.test(item.rawAssetPath);
  const cameFromDrive = fromDrive && !!item.rawAssetPath;
  // Instagram / Facebook: where this video goes, and what of that is already out.
  const platform = item.platform as Platform;
  const placementOptions = PLACEMENT_OPTIONS[platform] ?? null;
  const placements = resolvePlacements(platform, item.placements, posting.defaultPlacements);
  const logsHere = item.publishLogs.filter((log) => log.platform === item.platform);
  const allOut = logsHere.some((log) => log.placement === null);
  const outPlacements = placements.filter((placement) => allOut || logsHere.some((log) => log.placement === placement));
  const owedPlacements = placements.filter((placement) => !outPlacements.includes(placement));
  const placementNames = (list: typeof placements) => list.map((placement) => placementLabel(platform, placement)).join(' + ');
  const suggestedTime = posting.suggested[platform] ?? suggestPublishTime(platform);
  const zoneLabel = timeZoneLabel(posting.timeZone);
  // Human Studio: the socials this one approval can send the video to. The
  // social the video was loaded for starts ticked (when it is connected);
  // another card that came out of the same approval already covers its social.
  const relatives = relativesOf(item, posting);
  const destinationChoices = cameFromDrive ? destinationsFor(item, posting) : null;
  const sameVideoElsewhere = relatives.filter((member) => member.status !== 'REJECTED').map((member) => PLATFORM_NAME[member.platform] ?? member.platform);
  // TikTok cannot be posted to from here yet, so an approved video gets the
  // by-hand steps: copy the caption, get the file, post in the app, tick it off.
  const showTikTokByHand = isPlayableVideo && TIKTOK_HAND_STATUSES.includes(item.status);
  const tiktokPostedAt = posting.tiktokByHand[item.copyOfId ?? item.id] ?? null;
  const tiktokCaption = item.caption?.trim() || item.topic;

  return (
    <article className={`item${isPlayableVideo ? ' has-media' : ''}${isPending ? ' is-review' : ''}`}>
      {isPlayableVideo && (
        <div className="item-media">
          <ReelPreview src={item.assetPath!} preload={isPending || item.status === 'APPROVED' ? 'metadata' : 'none'} />
          {isPending && <div className="item-media-note">The exact file that gets posted</div>}
          {canEditInPage && (
            <Can do="edit"><ClipEditor
              contentItemId={item.id}
              topic={item.topic}
              rawAssetPath={item.rawAssetPath!}
              hookOverlay={item.hookOverlay}
              editorState={item.editorState}
            /></Can>
          )}
        </div>
      )}

      <div className="item-body">
        <div className="item-top">
          <h3>{item.topic}</h3>
          <div className="item-pills">
            {item.nicheVerdict === 'PRIORITY' && <span className="pill priority">Priority</span>}
            {item.madeForKids && <span className="pill kids">Kids</span>}
            <span className={`pill status-${item.status}`}>{STATUS_LABEL[item.status] ?? item.status}</span>
          </div>
        </div>
        {storedCopyRemoved && (
          <p className="section-hint">
            {item.status === 'REJECTED' ? 'You rejected this one' : 'Posted more than 30 days ago'}, so the copy stored here was removed. Your original is still in Google Drive.
          </p>
        )}
        {sameVideoElsewhere.length > 0 && (
          <div className="item-also">
            <Icon name="send" size={14} /> The same video also has its own card for {sameVideoElsewhere.join(' and ')}.
          </div>
        )}
        <div className="item-meta">
          <PlatformMarks platforms={[item.platform]} size={14} />
          <span>created {item.createdAt.toLocaleString()}</span>
          {isLocalOnlyAsset && <span>local asset: {item.assetPath}</span>}
          {item.publishedUrl && (
            <a href={item.publishedUrl} target="_blank" rel="noreferrer">
              View published <Icon name="arrow" size={12} />
            </a>
          )}
          {placementOptions &&
            !allOut &&
            logsHere
              .filter((log, index) => logsHere.findIndex((other) => other.url === log.url) === index)
              .map((log) => (
                <a key={log.id} href={log.url} target="_blank" rel="noreferrer">
                  {logsHere
                    .filter((other) => other.url === log.url && other.placement)
                    .map((other) => placementLabel(platform, other.placement as 'REEL' | 'POST' | 'STORY'))
                    .join(' + ')}{' '}
                  <Icon name="arrow" size={12} />
                </a>
              ))}
        </div>

        {(item.caption || isPending) && (
          <div className="caption-block">
            <div className="caption-label">
              <Icon name="text" size={13} /> Caption{isPending ? ' — the text posted with this video' : ''}
            </div>
            {item.caption ? (
              <p className="item-caption">{item.caption}</p>
            ) : (
              <p className="item-detail">No caption yet — write one below.</p>
            )}
            {isPending && (
              <Can do="edit"><details className="item-fold caption-ai">
                <summary>
                  <Icon name="sparkles" size={14} /> Edit caption
                </summary>
                <GatedForm need="edit" action={regenerateCaption} className="caption-ai-form">
                  <input type="hidden" name="id" value={item.id} />
                  <label htmlFor={`caption-notes-${item.id}`}>AI caption — your words</label>
                  <textarea
                    id={`caption-notes-${item.id}`}
                    name="notes"
                    rows={3}
                    required
                    maxLength={MAX_CAPTION_NOTES_CHARS}
                    placeholder="Type what you want it to say, in any rough form — e.g. new blue sapphire ring, handmade, message us to order"
                  />
                  <div className="caption-ai-row">
                    <SubmitButton pendingLabel="Writing your caption…">
                      <Icon name="sparkles" size={16} /> Regenerate caption
                    </SubmitButton>
                    <span className="section-hint" style={{ margin: 0 }}>
                      The AI writes the caption from your words. The video is not changed and nothing is posted
                      until you approve.
                    </span>
                  </div>
                </GatedForm>
                <GatedForm need="edit" action={saveCaption} className="caption-ai-form">
                  <input type="hidden" name="id" value={item.id} />
                  <label htmlFor={`caption-final-${item.id}`}>Or write the final caption yourself</label>
                  <textarea
                    id={`caption-final-${item.id}`}
                    name="caption"
                    rows={4}
                    maxLength={MAX_CAPTION_CHARS}
                    defaultValue={item.caption ?? ''}
                  />
                  <SubmitButton className="secondary" style={{ justifySelf: 'start' }} pendingLabel="Saving…">
                    Save caption
                  </SubmitButton>
                </GatedForm>
              </details></Can>
            )}
          </div>
        )}
        {isPending && reach && (
          <details className="item-fold reach-check" open={reach.score <= 6}>
            <summary>
              <Icon name="chart" size={14} /> Reach check
              <span className={`reach-score ${reach.score >= 8 ? 'is-good' : reach.score >= 5 ? 'is-mid' : 'is-low'}`}>{reach.score}/10</span>
              <span className="reach-sub">how likely it is to reach people who don&apos;t follow you</span>
            </summary>
            <div className="reach-body">
              {reach.opening && (
                <p>
                  <strong>First second:</strong> {reach.opening}
                </p>
              )}
              {reach.hookLine && (
                <p>
                  <strong>Try this on-screen line:</strong> &quot;{reach.hookLine}&quot; <span className="reach-hint">(add it with Edit video → Text)</span>
                </p>
              )}
              {reach.tips.length > 0 && (
                <ul className="reach-tips">
                  {reach.tips.map((tip) => (
                    <li key={tip}>{tip}</li>
                  ))}
                </ul>
              )}
              {reach.searchWords.length > 0 && (
                <p className="reach-words">
                  <strong>Words people search:</strong> {reach.searchWords.join(' · ')}
                </p>
              )}
              <div className="reach-caption">
                <strong>Caption written to reach new people</strong>
                <p>{reach.caption}</p>
                <GatedForm need="edit" action={saveCaption}>
                  <input type="hidden" name="id" value={item.id} />
                  <input type="hidden" name="caption" value={reach.caption} />
                  <SubmitButton className="secondary" pendingLabel="Saving…">
                    Use this caption
                  </SubmitButton>
                </GatedForm>
              </div>
              {platform === 'INSTAGRAM' && reach.trialReel && (
                <p className="reach-hint">
                  <strong>Good trial reel:</strong> {reach.trialReason} A trial reel is shown first only to people who
                  don&apos;t follow you.
                </p>
              )}
              <p className="reach-hint">
                Advice from the reach agent{reach.frames ? `, after looking at ${reach.frames} frames from the opening` : ''}. Nothing
                changes unless you press &quot;Use this caption&quot;.
              </p>
            </div>
          </details>
        )}
        {item.rawAssetPath && (
          <div className="item-tags">
            <span className="tag">
              <Icon name="music" size={13} />
              {item.musicAdded ? (editedTrackName ? `Music: ${editedTrackName}` : 'Music added') : 'Original sound only'}
            </span>
            <span className="tag">
              <Icon name="text" size={13} />
              {item.hookOverlay ? <>&quot;{item.hookOverlay}&quot;</> : 'No on-screen text'}
            </span>
            {item.coverPath && (
              <a className="tag cover-tag" href={item.coverPath} target="_blank" rel="noreferrer" title="The cover photo shown before people tap">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={item.coverPath} alt="" />
                Cover photo
              </a>
            )}
          </div>
        )}

        {showTikTokByHand && (
          <details className={`item-fold tiktok-hand${tiktokPostedAt ? ' is-done' : ''}`} id={`tiktok-${item.id}`}>
            <summary>
              <PlatformMarks platforms={['TIKTOK']} size={14} />
              {tiktokPostedAt ? (
                <>
                  Posted on TikTok by hand <Icon name="check" size={14} />
                </>
              ) : (
                'Post on TikTok by hand'
              )}
            </summary>
            <div className="tiktok-hand-body">
              <p className="section-hint">
                This site cannot post to TikTok yet, so a person posts this one in the TikTok app. It takes three steps.
              </p>
              <ol className="tiktok-steps">
                <li>
                  <strong>Copy the caption</strong>
                  <CopyCaption id={`tiktok-caption-${item.id}`} text={tiktokCaption} />
                </li>
                <li>
                  <strong>Get the video onto your phone</strong>
                  <VideoForTikTok videoUrl={item.assetPath!} fileName={tiktokFileName(item.topic)} caption={tiktokCaption} />
                </li>
                <li>
                  <strong>Post it in TikTok, then tick it off here</strong>
                  <p className="section-hint">In TikTok tap +, pick the video, paste the caption and post.</p>
                  {tiktokPostedAt ? (
                    <GatedForm need="approve" action={markTikTokByHand} className="tiktok-mark">
                      <input type="hidden" name="id" value={item.id} />
                      <input type="hidden" name="undo" value="1" />
                      <span className="tiktok-mark-done">
                        <Icon name="check" size={14} /> Ticked off {formatLocal(tiktokPostedAt, posting.timeZone)} (
                        {timeZoneLabel(posting.timeZone)} time)
                      </span>
                      <SubmitButton className="link-button" pendingLabel="Taking it back…">
                        Undo
                      </SubmitButton>
                    </GatedForm>
                  ) : (
                    <GatedForm need="approve" action={markTikTokByHand} className="tiktok-mark">
                      <input type="hidden" name="id" value={item.id} />
                      <SubmitButton className="secondary" pendingLabel="Saving…">
                        <Icon name="check" size={16} /> I posted it on TikTok
                      </SubmitButton>
                    </GatedForm>
                  )}
                </li>
              </ol>
            </div>
          </details>
        )}

        {item.activityLog.length > 0 && (
          <details className="item-fold">
            <summary>
              <Icon name="users" size={14} /> Who did what ({item.activityLog.length})
            </summary>
            <ul className="activity-trail">
              {item.activityLog.map((entry) => (
                <li key={entry.id}>
                  <Icon name={ROLE_ICON[entry.role] ?? 'check'} size={13} /> <strong>{entry.role}</strong> — {entry.action}
                  {entry.detail && <span className="section-hint"> ({entry.detail})</span>}
                  <span className="section-hint"> · {entry.createdAt.toLocaleString()}</span>
                </li>
              ))}
            </ul>
          </details>
        )}

        {item.scriptText && (
          <details className="item-fold">
            <summary>
              <Icon name="pencil" size={14} /> Script
            </summary>
            <div className="script-preview">{item.scriptText}</div>
          </details>
        )}

        {item.status === 'SCRIPT_READY' && (
          <div className="actions">
            <GatedForm need="edit" action={renderContent}>
              <input type="hidden" name="id" value={item.id} />
              <SubmitButton pendingLabel="Rendering… about a minute">
                <Icon name="film" size={16} /> Render video
              </SubmitButton>
            </GatedForm>
          </div>
        )}

        {item.status === 'IDEA' && (
          <div className="item-detail">Script generation didn&apos;t finish — try brainstorming again.</div>
        )}

        {isPending && (
          <Can do="edit"><details className="item-fold">
            <summary>
              <Icon name="sliders" size={14} /> Make changes before you decide
            </summary>
            <GatedForm need="edit" action={editContent} className="form-grid" style={{ marginTop: '0.6rem' }}>
              <input type="hidden" name="id" value={item.id} />
              <div>
                <label htmlFor={`edit-topic-${item.id}`}>Topic</label>
                <input type="text" id={`edit-topic-${item.id}`} name="topic" defaultValue={item.topic} required />
              </div>
              <div>
                <label htmlFor={`edit-script-${item.id}`}>
                  Script {item.scriptText ? '(changing this re-renders the video)' : ''}
                </label>
                <textarea id={`edit-script-${item.id}`} name="scriptText" rows={5} defaultValue={item.scriptText ?? ''} />
              </div>
              <SubmitButton style={{ justifySelf: 'start' }} pendingLabel="Saving…">
                Save changes
              </SubmitButton>
            </GatedForm>

            {item.rawAssetPath && (
              <GatedForm need="edit" action={regenerateDriveClip} className="form-grid" style={{ marginTop: '0.8rem' }}>
                <input type="hidden" name="id" value={item.id} />
                <div>
                  <label htmlFor={`edit-hook-${item.id}`}>On-screen text (burned onto the video)</label>
                  <input
                    type="text"
                    id={`edit-hook-${item.id}`}
                    name="hookOverlay"
                    defaultValue={item.hookOverlay ?? ''}
                    placeholder="POV: ..."
                    maxLength={80}
                    required
                  />
                </div>
                <div>
                  <label htmlFor={`edit-music-${item.id}`}>Music mood</label>
                  <select
                    id={`edit-music-${item.id}`}
                    name="musicStyle"
                    defaultValue={item.musicAdded === false ? '' : '__default__'}
                  >
                    <option value="">🔇 No music (clip already has its own sound)</option>
                    <option value="__default__">🎵 Default for this brand</option>
                    {SKILL_PACKS.map((pack) => (
                      <option key={pack.id} value={pack.renderStyle}>
                        {pack.icon} {pack.name}
                      </option>
                    ))}
                  </select>
                  <div className="section-hint" style={{ marginTop: '0.2rem' }}>
                    Picks a royalty-free chord bed mixed under the clip&apos;s own audio — not tied to this brand&apos;s
                    own look, so you can try any mood on any clip.
                  </div>
                </div>
                <div style={{ display: 'flex', gap: '0.6rem' }}>
                  <div>
                    <label htmlFor={`edit-trim-start-${item.id}`}>Trim start (seconds)</label>
                    <input type="number" id={`edit-trim-start-${item.id}`} name="trimStart" min={0} step={0.5} placeholder="0" />
                  </div>
                  <div>
                    <label htmlFor={`edit-trim-end-${item.id}`}>Trim end (seconds)</label>
                    <input type="number" id={`edit-trim-end-${item.id}`} name="trimEnd" min={0} step={0.5} placeholder="whole clip" />
                  </div>
                </div>
                <div className="section-hint" style={{ marginTop: '-0.3rem' }}>
                  Leave both blank to use the whole clip (up to 3 minutes). Trim is always cut from your original footage, so
                  you can re-trim differently any time — it never stacks on a previous trim.
                </div>
                <SubmitButton style={{ justifySelf: 'start' }} pendingLabel="Regenerating… about a minute">
                  <Icon name="refresh" size={16} /> Regenerate from original
                </SubmitButton>
              </GatedForm>
            )}

            {item.rawAssetPath && <EditInStudio contentItemId={item.id} assetPath={item.assetPath ?? ''} />}
          </details></Can>
        )}

        {isPending && item.aiVideoRequestId && (
          <GatedForm need="edit" action={useAiClip} className="ai-clip-waiting">
            <input type="hidden" name="id" value={item.id} />
            <span className="section-hint">
              This version uses a stock background — its AI clip was still being made. The clip is already paid for.
            </span>
            <SubmitButton className="secondary" pendingLabel="Fetching the clip…">
              <Icon name="film" size={16} /> Use the AI clip
            </SubmitButton>
          </GatedForm>
        )}

        {isPending && item.scriptText && !item.rawAssetPath && item.assetPath && (
          <Can do="edit"><MotionVideoButton
            contentItemId={item.id}
            defaultTheme={posting.motionTheme}
            isMotion={/-motion-\d+\.mp4$/.test(item.assetPath)}
          /></Can>
        )}

        {isPending && (
          <Can do="approve" otherwise={<p className="section-hint">Waiting for a manager or the owner to approve it.</p>}><div className="decide">
            <GatedForm need="approve" action={decideApproval} className="decide-approve">
              <input type="hidden" name="id" value={item.id} />
              <div className="decide-fields">
                <div>
                  <label htmlFor={`by-${item.id}`}>Decided by</label>
                  <DecidedBy id={`by-${item.id}`} />
                </div>
                <div>
                  <label htmlFor={`schedule-${item.id}`}>Post at (UTC)</label>
                  <input
                    type="datetime-local"
                    id={`schedule-${item.id}`}
                    name="scheduledFor"
                    defaultValue={toDatetimeLocalUtc(suggestedTime)}
                  />
                </div>
                <div className="decide-note">
                  <label htmlFor={`note-${item.id}`}>
                    Compliance note{item.madeForKids ? ' (required — made for kids)' : ' (optional)'}
                  </label>
                  <input
                    type="text"
                    id={`note-${item.id}`}
                    name="note"
                    placeholder="Reviewed kids checklist, no ads/comments/cards."
                    required={item.madeForKids}
                  />
                </div>
              </div>
              {destinationChoices ? (
                <fieldset className="destinations">
                  <legend>Where to post it</legend>
                  <input type="hidden" name="platformsShown" value="1" />
                  {destinationChoices.map((choice) => (
                    <div key={choice.platform} className={`destination${choice.off ? ' is-off' : ''}`}>
                      <label className="destination-pick">
                        <input
                          type="checkbox"
                          name="platforms"
                          value={choice.platform}
                          defaultChecked={choice.own && !choice.off}
                          disabled={!!choice.off}
                        />
                        <PlatformMarks platforms={[choice.platform]} size={18} />
                        <span>
                          <strong>{PLATFORM_NAME[choice.platform] ?? choice.platform}</strong>
                          <small>{choice.off ?? choice.account ?? 'Connected'}</small>
                        </span>
                      </label>
                      {!choice.off && choice.platform === 'YOUTUBE' && (
                        <div className="destination-places">
                          <div className="placement is-fixed">
                            <Icon name="check" size={16} />
                            <span>
                              <strong>Short</strong>
                              <small>
                                A vertical clip up to 3 minutes goes out as a Short. YouTube decides that from the
                                video itself, so there is nothing to tick.
                              </small>
                            </span>
                          </div>
                        </div>
                      )}
                      {!choice.off && choice.options && (
                        <div className="destination-places">
                          {choice.options.map((option) => (
                            <label key={option.placement} className={`placement${option.available ? '' : ' is-off'}`}>
                              <input
                                type="checkbox"
                                name={`placements_${choice.platform}`}
                                value={option.placement}
                                defaultChecked={option.available && choice.ticked.includes(option.placement)}
                                disabled={!option.available}
                              />
                              <span>
                                <strong>{option.label}</strong>
                                <small>{option.hint}</small>
                              </span>
                            </label>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                  <p className="destinations-note">
                    One approval sends this same video and caption to every place you tick. Each one gets its own card
                    on the Schedule, so you can still cancel or re-time one without touching the others.
                  </p>
                </fieldset>
              ) : placementOptions && (
                <fieldset className="placements">
                  <legend>Where it goes on {PLATFORM_NAME[item.platform] ?? item.platform}</legend>
                  <input type="hidden" name="placementsShown" value="1" />
                  {placementOptions.map((option) => (
                    <label key={option.placement} className={`placement${option.available ? '' : ' is-off'}`}>
                      <input
                        type="checkbox"
                        name="placements"
                        value={option.placement}
                        defaultChecked={option.available && placements.includes(option.placement)}
                        disabled={!option.available}
                      />
                      <span>
                        <strong>{option.label}</strong>
                        <small>{option.hint}</small>
                      </span>
                    </label>
                  ))}
                </fieldset>
              )}
              {posting.agentOn ? (
                <>
                  <div className="section-hint">
                    Prefilled with the timing agent&apos;s next strong, free time for this account:{' '}
                    <strong>
                      {formatLocal(suggestedTime, posting.timeZone)} {zoneLabel} time
                    </strong>
                    . Pick any time you like — if it is a weak hour, or within {posting.gapHours} hours of another post,
                    the agent moves it to a better one. Clear it to publish by hand later.
                    {destinationChoices && ' When you tick more than one place, each account is timed on its own, so they can end up at different hours.'}
                  </div>
                  <label className="keep-time">
                    <input type="checkbox" name="keepExactTime" />
                    <span>Keep exactly this time — the timing agent will not move it</span>
                  </label>
                </>
              ) : (
                <div className="section-hint">
                  The timing agent is off for this brand, so the video goes out at exactly the time set here. Clear it
                  to publish by hand later.
                </div>
              )}
              <SubmitButton className="approve-btn" pendingLabel="Approving…">
                <Icon name="check" size={18} /> Approve
              </SubmitButton>
            </GatedForm>
            <GatedForm need="approve" action={decideApproval} className="decide-reject">
              <input type="hidden" name="id" value={item.id} />
              <input type="hidden" name="reject" value="true" />
              <input type="hidden" name="decidedBy" value="operator" />
              <SubmitButton className="danger" pendingLabel="Rejecting…">
                <Icon name="x" size={16} /> Reject
              </SubmitButton>
              {cameFromDrive && (
                <span className="section-hint">
                  Removed from this list only. The file stays in your Drive, and the next clip loads in its place.
                </span>
              )}
            </GatedForm>
          </div></Can>
        )}

        {item.status === 'APPROVED' && (
          <div className="actions" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: '0.4rem' }}>
            {placementOptions && (
              <div className="item-detail">
                <Icon name="send" size={14} /> Goes out on {PLATFORM_NAME[item.platform] ?? item.platform} as:{' '}
                <strong>{placementNames(placements)}</strong>
              </div>
            )}
            {item.scheduledFor && (
              <div className="item-detail">
                <Icon name="clock" size={14} /> Scheduled to auto-publish{' '}
                <strong>
                  {formatLocal(item.scheduledFor, posting.timeZone)} {zoneLabel} time
                </strong>{' '}
                ({utcStamp(item.scheduledFor)})
              </div>
            )}
            {item.scheduledFor && item.requestedFor && (
              <div className="retimed">
                <span>
                  <Icon name="sparkles" size={14} /> The timing agent moved this from your{' '}
                  {formatLocal(item.requestedFor, posting.timeZone)} to a stronger, free time.
                </span>
                <GatedForm need="approve" action={useMyScheduledTime}>
                  <input type="hidden" name="id" value={item.id} />
                  <SubmitButton className="secondary" pendingLabel="Putting it back…">
                    Use my time instead
                  </SubmitButton>
                </GatedForm>
              </div>
            )}
            {item.scheduledFor && item.scheduleLocked && (
              <div className="item-detail">
                <Icon name="check" size={14} /> Pinned to this time — the timing agent leaves it alone.
              </div>
            )}
            {item.scheduledFor && (
              <GatedForm need="approve" action={changePostTime} className="change-time">
                <input type="hidden" name="id" value={item.id} />
                <input type="hidden" name="from" value={item.scheduledFor.toISOString()} />
                <label>
                  Move to ({zoneLabel} time)
                  <input type="datetime-local" name="when" required defaultValue={localBoxValue(item.scheduledFor, posting.timeZone)} />
                </label>
                <SubmitButton className="secondary" pendingLabel="Moving…">
                  <Icon name="calendar" size={16} /> Move
                </SubmitButton>
              </GatedForm>
            )}
            {item.platform === 'YOUTUBE' && (
              <div className="section-hint">
                Publish uploads as Public — visible on the channel straight away. (A schedule set before 6 Dec 2026
                03:30 UTC still uploads as Private.)
              </div>
            )}
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
              <GatedForm need="approve" action={publishContent}>
                <input type="hidden" name="id" value={item.id} />
                <SubmitButton pendingLabel="Publishing…">
                  <Icon name="send" size={16} /> {item.scheduledFor ? 'Publish now instead' : 'Publish'}
                </SubmitButton>
              </GatedForm>
              <GatedForm need="approve" action={withdrawApproval}>
                <input type="hidden" name="id" value={item.id} />
                <SubmitButton className="danger" pendingLabel="Sending back…">
                  <Icon name="undo" size={16} /> {item.scheduledFor ? 'Cancel schedule — back to review' : 'Cancel — back to review'}
                </SubmitButton>
              </GatedForm>
            </div>
          </div>
        )}
        {item.status === 'FAILED' && (
          <div className="actions" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: '0.4rem' }}>
            {lastPublishError && (
              <div className="item-detail">
                <Icon name="alert" size={14} /> Last attempt: {lastPublishError}
              </div>
            )}
            {placementOptions && outPlacements.length > 0 && owedPlacements.length > 0 ? (
              // Part of it is out. Only what is missing is sent again.
              <>
                <div className="item-detail">
                  Already out: <strong>{placementNames(outPlacements)}</strong>
                  {item.publishedUrl && (
                    <>
                      {' '}
                      —{' '}
                      <a href={item.publishedUrl} target="_blank" rel="noreferrer">
                        open it
                      </a>
                    </>
                  )}
                  . Still to go: <strong>{placementNames(owedPlacements)}</strong>.
                </div>
                <GatedForm need="approve" action={retryPublishContent}>
                  <input type="hidden" name="id" value={item.id} />
                  <SubmitButton pendingLabel="Publishing…">
                    <Icon name="refresh" size={16} /> Send the {placementNames(owedPlacements)} again
                  </SubmitButton>
                </GatedForm>
              </>
            ) : item.publishedUrl ? (
              // The video did upload — sending it again would only duplicate it.
              <div className="item-detail">
                The video is on the platform:{' '}
                <a href={item.publishedUrl} target="_blank" rel="noreferrer">
                  open it
                </a>{' '}
                and finish the step above there.
              </div>
            ) : (
              <GatedForm need="approve" action={retryPublishContent}>
                <input type="hidden" name="id" value={item.id} />
                <SubmitButton pendingLabel="Publishing…">
                  <Icon name="refresh" size={16} /> Try publishing again
                </SubmitButton>
              </GatedForm>
            )}
          </div>
        )}
      </div>
    </article>
  );
}


const hoursText = (hours: number[]) => hours.map((hour) => `${String(hour).padStart(2, '0')}:00`).join(' · ');
/** Before an account has numbers of its own the best hours are the same each day — say so once instead of seven times. */
const sameHoursEveryDay = (view: BestTimeView) => view.topHours.every((day) => day.hours.join() === view.topHours[0]?.hours.join());

/** Monday first — how the week is shown, while the scores themselves are stored Sunday first. */
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];
const GAP_CHOICES = [2, 3, 4, 6];
const PER_DAY_CHOICES = [0, 1, 2, 3, 4];

/**
 * The brand's posting plan: where Instagram / Facebook videos go by
 * default, and the timing agent — on/off, whose clock it works on, the gap
 * it keeps between posts, and what it currently believes the best hours
 * are and why.
 */
function PostingPlan({
  brand,
  enabledPlatforms,
  bestTimes,
  agent,
}: {
  brand: Brand;
  enabledPlatforms: Platform[];
  bestTimes: BestTimeView[];
  agent: AgentStatus | null;
}) {
  const today = localParts(new Date(), brand.audienceTimeZone).weekday;
  const hoursOn = (rows: Array<{ weekday: number; hours: number[] }> | null) => (rows ? hoursText((rows.find((entry) => entry.weekday === today) ?? rows[0])?.hours ?? []) : '');
  const zoneLabel = timeZoneLabel(brand.audienceTimeZone);
  const zoneChoices = TIME_ZONE_CHOICES.some((choice) => choice.id === brand.audienceTimeZone)
    ? TIME_ZONE_CHOICES
    : [...TIME_ZONE_CHOICES, { id: brand.audienceTimeZone, label: brand.audienceTimeZone }];
  const gapChoices = GAP_CHOICES.includes(brand.minPostGapHours) ? GAP_CHOICES : [...GAP_CHOICES, brand.minPostGapHours].sort((a, b) => a - b);
  const placementPlatforms = enabledPlatforms.filter((platform) => PLACEMENT_OPTIONS[platform]);

  return (
    <section className="card posting-plan" id="timing">
      <h2>
        <Icon name="clock" /> Posting plan &amp; timing agent
      </h2>
      <p className="section-hint">
        The timing agent works out the best hours for each of this brand&apos;s accounts separately. It weighs
        general research against that account&apos;s own results, gives a verdict, and keeps every scheduled video
        at a strong hour, at least {brand.minPostGapHours} hours from the next one
        {brand.maxPostsPerDay ? <>, and never more than {brand.maxPostsPerDay === 1 ? 'one video' : `${brand.maxPostsPerDay} videos`} a day on one account</> : null}. It measures each video a day
        after it goes out and tries the strongest hours in turn, so the answer keeps getting more exact.
      </p>

      <AgentStrip
        name="Timing agent"
        icon="clock"
        status={agent}
        everyMinutes={60}
        off={!brand.timingAgent}
        job={<>Measures yesterday&apos;s videos, re-reads each account, and re-times what is scheduled.</>}
        idle="Starts its first round within the hour."
      />

      <GatedForm need="setup" action={savePostingPlan} className="plan-form">
        <input type="hidden" name="brandId" value={brand.id} />
        <label className="keep-time plan-switch">
          <input type="checkbox" name="timingAgent" defaultChecked={brand.timingAgent} />
          <span>
            <strong>Timing agent on</strong> — move scheduled videos to the best times
          </span>
        </label>
        <div className="plan-fields">
          <div>
            <label htmlFor="plan-zone">Your audience&apos;s time zone</label>
            <select id="plan-zone" name="audienceTimeZone" defaultValue={brand.audienceTimeZone}>
              {zoneChoices.map((choice) => (
                <option key={choice.id} value={choice.id}>
                  {choice.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="plan-gap">Gap between posts on one account</label>
            <select id="plan-gap" name="minPostGapHours" defaultValue={brand.minPostGapHours}>
              {gapChoices.map((hours) => (
                <option key={hours} value={hours}>
                  At least {hours} hours
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="plan-per-day">Most videos per day on one account</label>
            <select id="plan-per-day" name="maxPostsPerDay" defaultValue={brand.maxPostsPerDay ?? 0}>
              {PER_DAY_CHOICES.map((count) => (
                <option key={count} value={count}>
                  {count === 0 ? 'No limit' : count === 1 ? 'One a day' : `Up to ${count} a day`}
                </option>
              ))}
            </select>
          </div>
        </div>

        {placementPlatforms.map((platform) => {
          const chosen = brandDefaultPlacements(platform, brand.defaultPlacements);
          return (
            <fieldset className="placements" key={platform}>
              <legend>{PLATFORM_NAME[platform]} videos usually go to</legend>
              <input type="hidden" name={`placementsShown-${platform}`} value="1" />
              {PLACEMENT_OPTIONS[platform]!.map((option) => (
                <label key={option.placement} className={`placement${option.available ? '' : ' is-off'}`}>
                  <input
                    type="checkbox"
                    name={`placements-${platform}`}
                    value={option.placement}
                    defaultChecked={option.available && chosen.includes(option.placement)}
                    disabled={!option.available}
                  />
                  <span>
                    <strong>{option.label}</strong>
                    <small>{option.hint}</small>
                  </span>
                </label>
              ))}
            </fieldset>
          );
        })}
        {placementPlatforms.length > 0 && (
          <div className="section-hint">
            This is only the starting choice — every video&apos;s approval card lets you change it for that one video
            {brand.contentMode === 'DRIVE_AUTO_POST' ? ', and Auto Post uses it as is' : ''}.
          </div>
        )}
        <SubmitButton style={{ justifySelf: 'start' }} pendingLabel="Saving…">
          Save posting plan
        </SubmitButton>
      </GatedForm>

      <div className="best-times">
        <div className="best-times-head">
          <h3>Best times, {zoneLabel} time</h3>
          <GatedForm need="setup" action={researchBestTimes}>
            <input type="hidden" name="brandId" value={brand.id} />
            <SubmitButton className="secondary" pendingLabel="Researching… up to a minute">
              <Icon name="refresh" size={15} /> Research now
            </SubmitButton>
          </GatedForm>
        </div>
        {bestTimes.map((view, index) => (
          <details className="best-time" key={view.platform} open={index === 0} {...{ name: 'best-time-open' }}>
            <summary className="best-time-top">
              <PlatformMarks platforms={[view.platform]} size={15} />
              <strong>{PLATFORM_NAME[view.platform]}</strong>
              <span className="best-time-peek">{hoursOn(view.topHours)}</span>
              <span className={`pill ${view.accountShare > 0 ? 'conn-CONNECTED' : 'conn-NOT_CONNECTED'}`}>
                {view.accountShare > 0 ? `${view.accountShare}% this account’s own numbers` : 'General research so far'}
              </span>
              <Icon name="chevron" size={18} className="vrow-chevron" />
            </summary>

            <div className="debate">
              <div className="debate-side">
                <h4>General research says</h4>
                <div className="debate-hours">{hoursOn(view.generalTopHours)}</div>
                <p>{view.generalCase || 'What studies of many accounts find works on this platform, shifted to your audience’s clock.'}</p>
              </div>
              <div className={`debate-side${view.accountTopHours ? '' : ' is-empty'}`}>
                <h4>This account&apos;s own numbers say</h4>
                <div className="debate-hours">{view.accountTopHours ? hoursOn(view.accountTopHours) : 'Not enough yet'}</div>
                <p>{view.accountCase || 'Nothing has been read from this account yet.'}</p>
              </div>
            </div>

            <div className="verdict">
              <div className="verdict-head">
                <strong>Verdict</strong>
                <span className={`pill confidence-${view.confidence}`}>
                  {view.confidence === 'HIGH' ? 'High confidence' : view.confidence === 'MEDIUM' ? 'Medium confidence' : 'Early days'}
                </span>
              </div>
              <p>{view.verdict || view.summary}</p>
              <div
                className="weigh"
                role="img"
                aria-label={`${100 - view.accountShare}% of the decision comes from general research, ${view.accountShare}% from this account's own numbers`}
              >
                <div className="weigh-bar">
                  <i className="weigh-general" style={{ flexGrow: Math.max(100 - view.accountShare, 0.001) }} />
                  {view.accountShare > 0 && <i className="weigh-account" style={{ flexGrow: view.accountShare }} />}
                </div>
                <div className="weigh-legend">
                  <span>
                    <i className="weigh-general" /> General research {100 - view.accountShare}%
                  </span>
                  <span>
                    <i className="weigh-account" /> This account {view.accountShare}%
                  </span>
                </div>
              </div>
              <div className="verdict-facts">
                <span>{view.postsAnalyzed} of this account&apos;s posts studied</span>
                <span>{view.hoursTried} of 24 hours tried so far</span>
                <span>{view.judgedBy ? `Ruled by ${judgeName(view.judgedBy)}` : view.researchedAt ? 'Worked out from the numbers' : 'No ruling yet'}</span>
              </div>
            </div>

            <div className="heat" role="img" aria-label={`How strong each hour of the week is on ${PLATFORM_NAME[view.platform]}`}>
              <div className="heat-row heat-axis" aria-hidden="true">
                <span />
                {Array.from({ length: 24 }, (_, hour) => (
                  <em key={hour}>{hour % 6 === 0 ? hour : ''}</em>
                ))}
              </div>
              {WEEK_ORDER.map((weekday) => (
                <div className="heat-row" key={weekday}>
                  <span>{WEEKDAY_NAMES[weekday]}</span>
                  {view.grid[weekday]!.map((score, hour) => (
                    <i key={hour} style={{ opacity: 0.07 + 0.93 * score }} title={`${WEEKDAY_NAMES[weekday]} ${hour}:00`} />
                  ))}
                </div>
              ))}
            </div>
            <ul className="best-time-days">
              {sameHoursEveryDay(view) ? (
                <li>
                  <span className="wide">Every day</span>
                  {hoursText(view.topHours[0]?.hours ?? [])}
                </li>
              ) : (
                WEEK_ORDER.map((weekday) => (
                  <li key={weekday}>
                    <span>{WEEKDAY_NAMES[weekday]}</span>
                    {hoursText(view.topHours.find((entry) => entry.weekday === weekday)?.hours ?? [])}
                  </li>
                ))
              )}
            </ul>
            <div className="section-hint">
              {view.basis}{' '}
              {view.checkedAt
                ? `Last checked ${ago(view.checkedAt)}${view.researchedAt ? `; the conclusion last changed ${formatLocal(view.researchedAt, brand.audienceTimeZone)}` : ''}.`
                : 'Not read yet — the agent does its first round within the hour, or press Research now.'}
            </div>
          </details>
        ))}
        {bestTimes.length === 0 && <div className="item-detail">Turn on at least one platform for this brand to see its best times.</div>}
      </div>
    </section>
  );
}

/**
 * AI Studio's "AI generated video" skill: one switch per brand. When on,
 * each new video's picture is a short clip made by a paid video model
 * (see render/ai-video-clip.ts) instead of stock footage; the voice,
 * captions, music and the approval step are unchanged. Shown as "not set
 * up" — with no switch to press — until the service key is on this site.
 */
function AiVideoSkill({ brandId, enabled, kids }: { brandId: string; enabled: boolean; kids: boolean }) {
  const ready = isAiVideoConfigured();
  const service = aiVideoProviderName();
  const on = ready && enabled;
  return (
    <div className={`ai-video-skill${on ? ' is-on' : ''}`}>
      <span className="ai-video-icon" aria-hidden="true">
        <Icon name="film" size={20} />
      </span>
      <div className="ai-video-body">
        <div className="ai-video-title">
          AI generated video
          <span className={`tag${on ? ' tag-accent' : ''}`}>{!ready ? 'Not set up' : on ? 'On' : 'Off'}</span>
        </div>
        <p className="section-hint" style={{ margin: 0 }}>
          {!ready ? (
            <>
              Makes each video&apos;s picture with an AI video model, drawn from the caption written for the post,
              instead of stock footage. It needs a Higgsfield (or MuAPI) account and key added to this site before it
              can be switched on.
            </>
          ) : (
            <>
              Each new video gets one AI-made clip{service ? ` from ${service}` : ''}, drawn from the caption written for
              the post; the voice, captions and music are added as usual and nothing posts without your approval.{' '}
              <strong>Every clip is a paid generation.</strong>
              {kids && ' Clips for this made-for-kids brand are requested as gentle, child-safe animation.'}
            </>
          )}
        </p>
      </div>
      {ready && (
        <GatedForm need="setup" action={setAiVideo}>
          <input type="hidden" name="brandId" value={brandId} />
          <input type="hidden" name="enable" value={on ? 'false' : 'true'} />
          <SubmitButton className={on ? 'secondary' : undefined} pendingLabel="Saving…">
            {on ? 'Turn off' : 'Turn on'}
          </SubmitButton>
        </GatedForm>
      )}
    </div>
  );
}
