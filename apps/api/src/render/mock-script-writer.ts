import type { ScriptWriter } from './renderer.interface.js';

/**
 * Phase 0 stand-in for an LLM call. Deterministic on purpose, so the
 * demo and the isolation test don't depend on any external API key.
 * Phase 1 swaps this for a real script-writing call (Claude, scoped to
 * the brand's tone/niche config) behind the same ScriptWriter interface.
 */
export class MockScriptWriter implements ScriptWriter {
  async writeScript(topic: string, brandNiche: string): Promise<string> {
    return [
      `[${brandNiche}] "${topic}"`,
      '',
      'HOOK: one line that makes a scrolling thumb stop.',
      'BODY: 3 short beats that deliver on the hook.',
      'CTA: like/follow/subscribe, brand-appropriate.',
    ].join('\n');
  }
}
