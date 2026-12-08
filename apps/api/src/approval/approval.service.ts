import { prisma } from '../prisma/client.js';
import type { BrandScopedContentRepository } from '../common/tenancy/brand-scoped.repository.js';
import { logActivity } from '../activity/activity-log.service.js';

/**
 * The one mandatory human gate. GemLab never lets AI independently certify
 * a result; the equivalent rule here is that AI generates content but a
 * human decision is what moves it from PENDING_APPROVAL to APPROVED —
 * nothing publishes on AI judgment alone.
 */
export class ApprovalService {
  constructor(private readonly contentRepo: BrandScopedContentRepository) {}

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
    },
  ) {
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
