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

  async render(
    scriptText: string,
    brandSlug: string,
    contentItemId: string,
    renderStyle: string | null,
    topic?: string,
    useAiBackground?: boolean,
    driveClipBuffer?: Buffer | null,
  ): Promise<string> {
    try {
      return await this.primary.render(scriptText, brandSlug, contentItemId, renderStyle, topic, useAiBackground, driveClipBuffer);
    } catch (primaryErr) {
      const primaryMessage = primaryErr instanceof Error ? primaryErr.message : String(primaryErr);
      console.error(`[render] Real renderer failed for ${brandSlug}/${contentItemId}, falling back to mock:`, primaryMessage);
      try {
        return await this.fallback.render(scriptText, brandSlug, contentItemId, renderStyle, topic, useAiBackground, driveClipBuffer);
      } catch (fallbackErr) {
        const fallbackMessage = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
        console.error(`[render] Mock fallback also failed for ${brandSlug}/${contentItemId}:`, fallbackMessage);
        // Surface the ORIGINAL failure, not the fallback's — the fallback
        // failing too is usually an unrelated secondary issue (e.g. a
        // read-only filesystem) that would otherwise mask the real cause.
        throw new Error(`Render failed: ${primaryMessage} (fallback also failed: ${fallbackMessage})`);
      }
    }
  }
}
