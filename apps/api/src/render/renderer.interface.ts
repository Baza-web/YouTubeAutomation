import type { Audience } from '@baza/shared';

/**
 * Two swappable seams. Phase 0 ships mock implementations so the pipeline
 * is provably correct end to end; Phase 1 swaps each for a real adapter
 * without touching PipelineService or anything upstream of it.
 */

export interface ScriptWriter {
  /**
   * `audience` is the brand's snapshotted classification (docs/compliance.md)
   * — a real writer must treat MADE_FOR_KIDS as a hard content constraint
   * (no frightening imagery, no calls to action aimed at adults, nothing
   * that reads as an ad), not just a tag to carry through.
   */
  /**
   * `revisionNote`, when present, is the Manager's feedback (manager-reviewer.interface.ts)
   * on a first draft that got flagged — a real adapter should address it,
   * not just regenerate blind. Omitted on the normal first-draft call.
   */
  /**
   * `lessons`, when present, are what this brand's posted videos showed
   * (agents/performance-learning.ts) — a real adapter should write the new
   * script the way the stronger videos were written.
   */
  writeScript(topic: string, brandNiche: string, audience: Audience, revisionNote?: string, lessons?: string[]): Promise<string>;
}

export interface VideoRenderer {
  /**
   * Returns a local path (or URL) to the finished asset. `renderStyle` is
   * a lemo-opuscar style slug (e.g. "paper-popup") or null if the brand
   * hasn't chosen one yet — a real adapter maps this straight onto
   * "make a film in the <style> style about <topic>." `topic` is the
   * content item's own idea text, used (when present) to search for
   * matching real stock footage instead of a plain animated background.
   * `useAiBackground`, when true, generates a one-off Gemini image instead
   * of searching Pixabay — a brand's opt-in since it costs real money
   * (see gemini-image-background.ts), off by default. `driveClipBuffer`,
   * when present, is a brand-supplied video clip (pulled from the brand's
   * connected Drive folder — see drive-source.ts) to use as the background
   * instead of any of the above; it takes priority over both.
   */
  render(
    scriptText: string,
    brandSlug: string,
    contentItemId: string,
    renderStyle: string | null,
    topic?: string,
    useAiBackground?: boolean,
    driveClipBuffer?: Buffer | null,
  ): Promise<string>;
}
