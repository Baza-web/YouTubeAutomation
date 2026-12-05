import type { Audience, Platform } from '@baza/shared';

export interface DriveCaptionInput {
  /** The Drive file's own name — the only hint of what's actually in the clip (no vision/video analysis yet). */
  fileName: string;
  niche: string;
  audience: Audience;
  toneNotes: string | null;
  contentPillars: string[];
  platform: Platform;
}

export interface DriveCaptionResult {
  /** Short working title for the item (shown in the dashboard, not posted as-is). */
  topic: string;
  /** The actual social-post caption text (incl. hashtags), ready to post as-is. */
  caption: string;
  /**
   * A short (<=40 char) "POV: ..."-style hook line burned onto the video
   * itself (drive-clip-polish.ts) — the trending-reel on-screen text, not
   * the social caption. Same no-invented-visual-details rule as caption.
   */
  hookOverlay: string;
}

/**
 * Writes a title + caption for a brand's own real Drive footage — the
 * "Drive library" content mode's one AI step. Deliberately text-only: it
 * never claims to describe what's actually visible in the clip (it hasn't
 * seen it), it just writes something that reads naturally for the brand's
 * niche/tone/pillars, same way a creator captions their own footage.
 */
export interface DriveCaptionWriter {
  write(input: DriveCaptionInput): Promise<DriveCaptionResult>;
}
