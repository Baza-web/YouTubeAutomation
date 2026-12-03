/**
 * Two swappable seams. Phase 0 ships mock implementations so the pipeline
 * is provably correct end to end; Phase 1 swaps each for a real adapter
 * without touching PipelineService or anything upstream of it.
 */

export interface ScriptWriter {
  writeScript(topic: string, brandNiche: string): Promise<string>;
}

export interface VideoRenderer {
  /**
   * Returns a local path (or URL) to the finished asset. `renderStyle` is
   * a lemo-opuscar style slug (e.g. "paper-popup") or null if the brand
   * hasn't chosen one yet — a real adapter maps this straight onto
   * "make a film in the <style> style about <topic>."
   */
  render(scriptText: string, brandSlug: string, contentItemId: string, renderStyle: string | null): Promise<string>;
}
