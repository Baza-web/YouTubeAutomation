/**
 * Two swappable seams. Phase 0 ships mock implementations so the pipeline
 * is provably correct end to end; Phase 1 swaps each for a real adapter
 * without touching PipelineService or anything upstream of it.
 */

export interface ScriptWriter {
  writeScript(topic: string, brandNiche: string): Promise<string>;
}

export interface VideoRenderer {
  /** Returns a local path (or URL) to the finished asset. */
  render(scriptText: string, brandSlug: string, contentItemId: string): Promise<string>;
}
