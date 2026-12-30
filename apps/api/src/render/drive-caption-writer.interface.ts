import type { Audience, Platform } from '@baza/shared';

export interface DriveCaptionInput {
  /** The Drive file's own name — a hint, but previewFrames (when present) is the real source of truth. */
  fileName: string;
  /**
   * The name of the Drive folder the file sits in, when known (deep search).
   * The owner names product folders after the piece ("BZ1412 Yellow Sapphire
   * 16.09 Carats"), so it often says what the clip shows. A hint only.
   */
  folderName?: string | null;
  niche: string;
  audience: Audience;
  toneNotes: string | null;
  contentPillars: string[];
  platform: Platform;
  /**
   * A few JPEG stills pulled from the actual clip (drive-frame-extractor.ts)
   * so a vision-capable writer can caption what's really on screen instead
   * of guessing from the filename. Empty when extraction failed or the
   * writer has no vision support (MockDriveCaptionWriter ignores this).
   */
  previewFrames: Buffer[];
  /** The Manager's feedback (manager-reviewer.interface.ts) on a first draft that got flagged — present only on the one allowed revision call. */
  revisionNote?: string;
  /** What has reached new people on this brand so far (agents/reach-agent.ts). Empty until it has learned something. */
  lessons?: string[];
  /** What the business agreed this brand is and may claim (agents/marketing-guide.ts). Empty until someone saved it. */
  guide?: string[];
  /** How this brand's owner writes, learned from their own edits (agents/owner-voice.ts). Empty until there are enough. */
  voice?: string[];
  /** One thing to do in this caption, for a running test (agents/experiments.ts). */
  trial?: string;
  /** The idea to write along, when the owner picked this clip for a trend (agents/trend-scout.ts). */
  angle?: string;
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
  /**
   * Whether the clip belongs on this brand's channel at all, judged from
   * the same frames. Lenient on purpose: false only when the footage is
   * clearly about something unrelated to the niche. Always true when the
   * writer could not see the clip (no frames) — it must never set a clip
   * aside on a guess.
   */
  fitsNiche: boolean;
  /** One short plain sentence: what the clip shows and why it does or does not fit. */
  nicheReason: string;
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
