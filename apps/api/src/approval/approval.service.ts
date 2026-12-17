import type { ContentItem } from '@prisma/client';
import { prisma } from '../prisma/client.js';
import type { Platform } from '@baza/shared';
import { PLATFORMS, cleanPlacements, platformHasPlacements } from '@baza/shared';
import type { BrandScopedContentRepository } from '../common/tenancy/brand-scoped.repository.js';
import { logActivity } from '../activity/activity-log.service.js';

/** One social a video is approved for, with where on it (Instagram / Facebook only). */
export interface ApprovalDestination {
  platform: Platform;
  placements?: string[];
}

/** Thrown for a choice the approver can fix on the card — safe to show as it is. */
export class ApprovalChoiceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ApprovalChoiceError';
  }
}

const PLATFORM_LABEL: Record<Platform, string> = { YOUTUBE: 'YouTube', INSTAGRAM: 'Instagram', FACEBOOK: 'Facebook', TIKTOK: 'TikTok' };

/** "YouTube", "YouTube and Instagram", "YouTube, Instagram and Facebook". */
function listOf(names: string[]): string {
  return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/**
 * The one mandatory human gate. GemLab never lets AI independently certify
 * a result; the equivalent rule here is that AI generates content but a
 * human decision is what moves it from PENDING_APPROVAL to APPROVED —
 * nothing publishes on AI judgment alone.
 */
export class ApprovalService {
  /**
   * `whyNotPostTo` answers, for this brand, why a video cannot be sent to a
   * social (not switched on, not connected, ...) or null when it can. It is
   * asked about every social ticked on the approval card; `own` is true for
   * the social the video was loaded for. Without it, no social can be added
   * to a video at all.
   */
  constructor(
    private readonly contentRepo: BrandScopedContentRepository,
    private readonly whyNotPostTo?: (platform: Platform, own: boolean) => Promise<string | null>,
  ) {}

  /**
   * `scheduledFor`, when given on an APPROVED decision, defers publishing
   * to that future time instead of leaving it for a manual Publish click —
   * the publish-scheduled cron (apps/web/app/api/cron/publish-scheduled)
   * picks it up once it's due. A past/omitted time behaves exactly as
   * before: APPROVED and published only when someone (or that same cron,
   * for nothing — it only acts on non-null scheduledFor) triggers it.
   */
  async decide(
    contentItemId: string,
    decision: 'APPROVED' | 'REJECTED',
    decidedBy: string,
    note?: string,
    scheduledFor?: Date,
    extra?: {
      /** "Keep exactly this time" — the timing agent will not move it. */
      keepExactTime?: boolean;
      /** Instagram / Facebook: where it goes (already validated for the platform). */
      placements?: string[];
      /**
       * Every social this one approval sends the video to (see
       * decideForDestinations). When given, `placements` above is ignored.
       */
      destinations?: ApprovalDestination[];
    },
  ): Promise<ContentItem & { copies?: Array<{ id: string; platform: string }> }> {
    if (decision === 'APPROVED' && extra?.destinations) {
      return this.decideForDestinations(contentItemId, decidedBy, note, scheduledFor, !!extra.keepExactTime, extra.destinations);
    }
    const item = await this.contentRepo.findById(contentItemId); // enforces brand scoping
    if (item.status !== 'PENDING_APPROVAL') {
      throw new Error(`Content item ${contentItemId} is "${item.status}", not awaiting approval`);
    }
    if (decision === 'APPROVED' && item.madeForKids && !note?.trim()) {
      // This item is going out with selfDeclaredMadeForKids=true (COPPA —
      // docs/compliance.md). Require the approver to actually record that
      // they checked it, not just click a button.
      throw new Error(
        `Content item ${contentItemId} is made-for-kids; approval requires a note confirming the compliance checklist was reviewed`,
      );
    }

    await prisma.approvalDecision.create({
      data: { contentItemId, decision, decidedBy, note },
    });

    const scheduled = decision === 'APPROVED' ? scheduledFor ?? null : null;
    const result = await this.contentRepo.setStatus(contentItemId, decision, {
      scheduledFor: scheduled,
      // A fresh decision is a fresh schedule: the timing agent looks at it
      // again, unless the approver pinned the time.
      requestedFor: null,
      scheduleOptimizedAt: null,
      scheduleLocked: !!scheduled && !!extra?.keepExactTime,
      ...(decision === 'APPROVED' && extra?.placements?.length ? { placements: JSON.stringify(extra.placements) } : {}),
    });

    await logActivity(
      contentItemId,
      'CEO',
      decision === 'APPROVED' ? 'Approved' : 'Rejected',
      [decidedBy, note, scheduledFor ? `scheduled for ${scheduledFor.toISOString()}` : null].filter(Boolean).join(' · '),
    );

    return result;
  }

  /**
   * One approval, several socials. The reviewed item keeps its own social
   * when that is still ticked (otherwise it moves to the first one chosen);
   * every other social gets its own approved copy of it — same video, same
   * caption, same time — with its own approval record. From there each one
   * is an ordinary approved item: scheduled, re-timed, published, retried
   * and cancelled on its own, so nothing about publishing changes.
   *
   * It stays the human gate: nothing here publishes, and every copy exists
   * only because a person ticked that social on the approval card.
   */
  private async decideForDestinations(
    contentItemId: string,
    decidedBy: string,
    note: string | undefined,
    scheduledFor: Date | undefined,
    keepExactTime: boolean,
    raw: ApprovalDestination[],
  ) {
    const item = await this.contentRepo.findById(contentItemId); // enforces brand scoping
    if (item.status !== 'PENDING_APPROVAL') {
      throw new Error(`Content item ${contentItemId} is "${item.status}", not awaiting approval`);
    }
    if (item.madeForKids && !note?.trim()) {
      throw new Error(
        `Content item ${contentItemId} is made-for-kids; approval requires a note confirming the compliance checklist was reviewed`,
      );
    }

    // What was ticked, cleaned: real platforms only, each once, in the
    // app's own order, with placements only where the platform has them.
    const destinations: Array<{ platform: Platform; placements: string[] | null }> = [];
    for (const platform of PLATFORMS) {
      const chosen = raw.find((entry) => entry.platform === platform);
      if (!chosen) continue;
      if (!platformHasPlacements(platform)) {
        destinations.push({ platform, placements: null });
        continue;
      }
      const placements = cleanPlacements(platform, chosen.placements ?? []);
      if (placements.length === 0) {
        throw new ApprovalChoiceError(`Tick where it goes on ${PLATFORM_LABEL[platform]} — Reel, Post or Story.`);
      }
      destinations.push({ platform, placements });
    }
    if (destinations.length === 0) throw new ApprovalChoiceError('Tick at least one place to post it.');

    // The same video must never be queued twice for one social: another
    // card from the same approval (or an earlier one) may already cover it.
    const rootId = item.copyOfId ?? item.id;
    const family = await prisma.contentItem.findMany({
      where: { brandId: item.brandId, OR: [{ id: rootId }, { copyOfId: rootId }], NOT: { id: item.id } },
      select: { platform: true, status: true },
    });
    const taken = new Set(family.filter((member) => member.status !== 'REJECTED').map((member) => member.platform));
    for (const { platform } of destinations) {
      if (taken.has(platform)) {
        throw new ApprovalChoiceError(
          `This video already has its own ${PLATFORM_LABEL[platform]} card. Untick ${PLATFORM_LABEL[platform]} here, or cancel that card first.`,
        );
      }
      const own = platform === item.platform;
      const why = this.whyNotPostTo ? await this.whyNotPostTo(platform, own) : own ? null : 'connections are not set up here.';
      if (why) throw new ApprovalChoiceError(`${PLATFORM_LABEL[platform]}: ${why}`);
    }

    const own = destinations.find((entry) => entry.platform === item.platform) ?? destinations[0];
    const others = destinations.filter((entry) => entry !== own);
    const scheduled = scheduledFor ?? null;
    const schedule = {
      scheduledFor: scheduled,
      requestedFor: null,
      scheduleOptimizedAt: null,
      scheduleLocked: !!scheduled && keepExactTime,
    };
    const names = listOf(destinations.map((entry) => PLATFORM_LABEL[entry.platform]));

    const { updated, copies } = await prisma.$transaction(async (tx) => {
      // Only one approval can win: a second click finds it no longer waiting.
      const claimed = await tx.contentItem.updateMany({
        where: { id: item.id, brandId: item.brandId, status: 'PENDING_APPROVAL' },
        data: {
          status: 'APPROVED',
          platform: own.platform,
          placements: own.placements ? JSON.stringify(own.placements) : null,
          ...schedule,
        },
      });
      if (claimed.count !== 1) throw new Error(`Content item ${contentItemId} is no longer awaiting approval`);
      await tx.approvalDecision.create({ data: { contentItemId: item.id, decision: 'APPROVED', decidedBy, note } });

      const made: Array<{ id: string; platform: string }> = [];
      for (const other of others) {
        const copy = await tx.contentItem.create({
          data: {
            brandId: item.brandId,
            platform: other.platform,
            topic: item.topic,
            caption: item.caption,
            status: 'APPROVED',
            madeForKids: item.madeForKids,
            scriptText: item.scriptText,
            assetPath: item.assetPath,
            rawAssetPath: item.rawAssetPath,
            hookOverlay: item.hookOverlay,
            musicAdded: item.musicAdded,
            editorState: item.editorState,
            coverPath: item.coverPath,
            nicheVerdict: item.nicheVerdict,
            nicheNote: item.nicheNote,
            nicheCheckedAt: item.nicheCheckedAt,
            placements: other.placements ? JSON.stringify(other.placements) : null,
            copyOfId: rootId,
            ...schedule,
          },
        });
        await tx.approvalDecision.create({
          data: {
            contentItemId: copy.id,
            decision: 'APPROVED',
            decidedBy,
            note: [note, `Approved together for ${names}`].filter(Boolean).join(' · '),
          },
        });
        made.push({ id: copy.id, platform: copy.platform });
      }
      const fresh = await tx.contentItem.findUniqueOrThrow({ where: { id: item.id } });
      return { updated: fresh, copies: made };
    });

    const when = scheduledFor ? `scheduled for ${scheduledFor.toISOString()}` : null;
    await logActivity(
      item.id,
      'CEO',
      'Approved',
      [decidedBy, note, destinations.length > 1 || own.platform !== item.platform ? `going to ${names}` : null, when].filter(Boolean).join(' · '),
    );
    for (const copy of copies) {
      await logActivity(
        copy.id,
        'CEO',
        'Approved',
        [decidedBy, `the same video and caption, approved together for ${names}`, when].filter(Boolean).join(' · '),
      );
    }
    return { ...updated, copies };
  }

  /**
   * Takes an approval back before the item has gone out: APPROVED returns
   * to PENDING_APPROVAL and any scheduled publish time is cleared, so the
   * publish-scheduled cron will not pick it up. Without this an approved
   * (and especially a scheduled) item could only ever be published — there
   * was no way to change your mind. It tightens the human gate rather than
   * loosening it: the item needs a fresh approval before it can publish.
   */
  async withdraw(contentItemId: string, decidedBy: string) {
    const item = await this.contentRepo.findById(contentItemId); // enforces brand scoping
    if (item.status !== 'APPROVED') {
      throw new Error(`Content item ${contentItemId} is "${item.status}", not approved-and-waiting`);
    }
    const result = await this.contentRepo.setStatus(contentItemId, 'PENDING_APPROVAL', {
      scheduledFor: null,
      requestedFor: null,
      scheduleOptimizedAt: null,
      scheduleLocked: false,
    });
    await logActivity(contentItemId, 'CEO', 'Approval withdrawn', `${decidedBy} · sent back for review`);
    return result;
  }
}
