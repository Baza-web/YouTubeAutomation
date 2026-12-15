import type { Audience, Platform } from '@baza/shared';
import type { IdeaMemory } from '../agents/idea-memory.js';

/** One brainstormed content idea, ready to go straight into intake(). */
export interface Idea {
  topic: string;
  caption: string;
  platform: Platform;
}

export interface MoodboardContext {
  niche: string;
  audience: Audience;
  enabledPlatforms: Platform[];
  toneNotes: string | null;
  contentPillars: string[];
  /**
   * Raw inspiration URLs (competitor channels/profiles) — passed to the
   * model as context the writer reasons about, not fetched or scraped.
   * Live competitor-content ingestion is a follow-up (see PROGRESS.md):
   * YouTube's read API shares Composio's managed-app quota (already seen
   * exhausted once this session), so pulling real competitor video lists
   * needs a dedicated custom OAuth app first, not casual per-brainstorm calls.
   */
  competitorLinks: string[];
  /**
   * What this brand has already made, approved, rejected and swapped out
   * (agents/idea-memory.ts). Filled in by the pipeline before each batch,
   * so the generator never starts from nothing.
   */
  memory?: IdeaMemory | null;
}

export interface IdeaGenerator {
  brainstorm(context: MoodboardContext, count: number): Promise<Idea[]>;
}
