import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { VideoRenderer } from './renderer.interface.js';

/**
 * Phase 0 stand-in for lemo-opuscar (installed as a Claude Code skill —
 * see /lemo-opuscar:lemo-opuscar). A real render takes an agent 30–60
 * minutes and needs ffmpeg/Node/Python; that's real Phase 1 integration
 * work, not something to fake convincingly here. This writes a small
 * placeholder file instead, so the pipeline's RENDERED state is backed
 * by a real file on disk with a real path, exercising the same seam
 * (VideoRenderer.render) the real renderer will fill.
 *
 * Defaults to a path under the OS temp dir rather than process.cwd() —
 * the latter is read-only outside /tmp on Vercel's serverless filesystem,
 * which matters here because this class also serves as FallbackVideoRenderer's
 * last resort when the real renderer throws.
 */
export class MockVideoRenderer implements VideoRenderer {
  constructor(private readonly outputRoot = join(tmpdir(), 'baza-output')) {}

  async render(
    scriptText: string,
    brandSlug: string,
    contentItemId: string,
    renderStyle: string | null,
    _topic?: string,
    _useAiBackground?: boolean,
    _driveClipBuffer?: Buffer | null,
  ): Promise<string> {
    const assetPath = join(this.outputRoot, brandSlug, `${contentItemId}.mp4.stub`);
    await mkdir(dirname(assetPath), { recursive: true });
    await writeFile(
      assetPath,
      `# PLACEHOLDER ASSET — Phase 0 mock render\n` +
        `# Real adapter: /lemo-opuscar:lemo-opuscar, style "${renderStyle ?? '(none chosen)'}"\n\n${scriptText}\n`,
    );
    return assetPath;
  }
}
