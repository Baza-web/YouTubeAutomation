import type { Audience } from '@baza/shared';

/**
 * The "Manager" seam in the org-chart workflow: a cheap, automatic QA pass
 * that runs on the Content Creator's text (script, or caption+hook) before
 * the item is allowed to land in the human's approval queue. It never
 * blocks forever — pipeline.service.ts and drive-library-ingest.service.ts
 * each allow at most one revision round, then forward the item to the
 * human regardless, with an honest note either way. The human (ApprovalService)
 * stays the only real gate — this just means less of what reaches them is
 * obviously broken or off-brief.
 */
export interface ManagerReviewInput {
  niche: string;
  audience: Audience;
  toneNotes: string | null;
  topic: string;
  /** Whatever the Content Creator produced for this item — the script (AUTOMATED) or caption + on-screen hook (DRIVE_LIBRARY). */
  contentText: string;
}

export interface ManagerReviewResult {
  approved: boolean;
  /** Always set, even when approved — a real reason, not a rubber stamp, so the activity trail stays honest. */
  feedback: string;
}

export interface ManagerReviewer {
  review(input: ManagerReviewInput): Promise<ManagerReviewResult>;
}
