import type { VideoRenderer } from './renderer.interface.js';

/**
 * Tries a real renderer first; if it throws (missing font, ffmpeg binary
 * issue, a malformed script this brand hasn't seen before), falls back to
 * the mock so one bad render doesn't take down an entire brainstorm batch.
 * The failure is logged loudly, never swallowed silently.
 */
export class FallbackVideoRenderer implements VideoRenderer {
  constructor(
    private readonly primary: VideoRenderer,
    private readonly fallback: VideoRenderer,
  ) {}

  async render(scriptText: string, brandSlug: string, contentItemId: string, renderStyle: string | null): Promise<string> {
    try {
      return await this.primary.render(scriptText, brandSlug, contentItemId, renderStyle);
    } catch (err) {
      console.error(
        `[render] Real renderer failed for ${brandSlug}/${contentItemId}, falling back to mock:`,
        err instanceof Error ? err.message : err,
      );
      return this.fallback.render(scriptText, brandSlug, contentItemId, renderStyle);
    }
  }
}
