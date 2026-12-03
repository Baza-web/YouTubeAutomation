import type { ScriptWriter } from './renderer.interface.js';

/**
 * Phase 0 stand-in for an LLM call. Deterministic on purpose, so the
 * demo and the isolation test don't depend on any external API key.
 * Phase 1's real writer (ai-script-writer.ts) keeps the same beat shape —
 * it's what the real renderer's treatment step expects.
 *
 * The beat structure below follows lemo-opuscar's DIRECTOR.md directing
 * method (installed as a Claude Code skill — /lemo-opuscar:lemo-opuscar),
 * not an invented template: hook in the first 3 seconds, one subject/one
 * goal/one turn, an ending that echoes the opening, sound called out
 * explicitly since "sound is half the film."
 */
export class MockScriptWriter implements ScriptWriter {
  async writeScript(topic: string, brandNiche: string): Promise<string> {
    return [
      `[${brandNiche}] "${topic}"`,
      '',
      'HOOK (0-3s): one line/image that stops a scrolling thumb — no slow intro.',
      'SETUP: who/what wants something, established fast.',
      'TURN: the one thing that changes — the whole reason this film exists.',
      'ENDING: echoes the opening image or line; land, don\'t trail off.',
      'SOUND: name the ambience bed, the foley, and when music drops out before the turn.',
      'CTA: like/follow/subscribe, brand-appropriate.',
    ].join('\n');
  }
}
