import type { Audience } from '@baza/shared';
import { BrandService } from './brand/brand.service.js';
import { BrandContext, BrandScopedContentRepository } from './common/tenancy/brand-scoped.repository.js';
import { ContentPipelineService } from './pipeline/pipeline.service.js';
import { DriveLibraryIngestService } from './pipeline/drive-library-ingest.service.js';
import { DriveAutoPostIngestService } from './pipeline/drive-auto-post-ingest.service.js';
import { ApprovalService } from './approval/approval.service.js';
import { MockScriptWriter } from './render/mock-script-writer.js';
import { AIScriptWriter } from './render/ai-script-writer.js';
import { MockVideoRenderer } from './render/mock-video-renderer.js';
import { FfmpegVideoRenderer } from './render/ffmpeg-video-renderer.js';
import { FallbackVideoRenderer } from './render/fallback-video-renderer.js';
import { MockYouTubePublisher } from './integration/mock-youtube-publisher.js';
import { ComposioYouTubePublisher } from './integration/composio-youtube-publisher.js';
import { SocialConnectionService } from './integration/social-connection.service.js';
import { MoodboardService } from './moodboard/moodboard.service.js';
import { MockIdeaGenerator } from './render/mock-idea-generator.js';
import { AIIdeaGenerator } from './render/ai-idea-generator.js';
import { MockDriveCaptionWriter } from './render/mock-drive-caption-writer.js';
import { AIDriveCaptionWriter } from './render/ai-drive-caption-writer.js';
import { MockManagerReviewer } from './review/mock-manager-reviewer.js';
import { AIManagerReviewer } from './review/ai-manager-reviewer.js';
import type { ScriptWriter } from './render/renderer.interface.js';
import type { Publisher } from './integration/publisher.interface.js';
import type { IdeaGenerator } from './render/idea-generator.interface.js';
import type { DriveCaptionWriter } from './render/drive-caption-writer.interface.js';
import type { ManagerReviewer } from './review/manager-reviewer.interface.js';

export const brandService = new BrandService();
export const moodboardService = new MoodboardService();

/**
 * Shared across the web dashboard's connect/disconnect routes. Reports
 * `isConfigured === false` until a real COMPOSIO_API_KEY is set — the
 * routes surface that plainly instead of pretending to work.
 */
export const socialConnectionService = new SocialConnectionService(process.env.COMPOSIO_API_KEY);

/**
 * Brand A is the one brand Phase 0 actually pushes through the full
 * pipeline. Brand B exists only so the isolation test has a second brand
 * to prove it can't see Brand A's content — it gets no pipeline run here.
 *
 * Brand A is MADE_FOR_KIDS (see docs/compliance.md) — nursery rhymes for
 * under-13s is exactly the FTC's child-directed content test, not a style
 * choice. Brand B is GENERAL: gem/jewelry knowledge content is not
 * directed at children.
 *
 * Brand A's renderStyle is lemo-opuscar's "paper-popup" (pop-up storybook
 * on a real desk, saturated children's-book colour, never neon) — picked
 * from styles/README.md for the nursery-rhyme niche. Brand B has none yet;
 * it isn't being rendered in Phase 0.
 */
export async function seedBrands() {
  const brandA = await brandService.register({
    slug: 'tiny-tunes',
    name: 'Tiny Tunes Studio',
    niche: 'kids nursery rhymes',
    audience: 'MADE_FOR_KIDS',
    renderStyle: 'paper-popup',
    enabledPlatforms: ['YOUTUBE'],
  });
  const brandB = await brandService.register({
    slug: 'gem-and-glow',
    name: 'Gem & Glow',
    niche: 'gem and jewelry knowledge',
    audience: 'GENERAL',
    enabledPlatforms: ['YOUTUBE', 'INSTAGRAM'],
  });
  return { brandA, brandB };
}

export function buildPipelineForBrand(brand: {
  id: string;
  slug: string;
  niche: string;
  audience: Audience;
  renderStyle?: string | null;
  useAiBackground?: boolean;
  driveFolderId?: string | null;
}) {
  const ctx = new BrandContext(brand.id);
  const contentRepo = new BrandScopedContentRepository(ctx);
  const pipeline = new ContentPipelineService(
    contentRepo,
    brand.id,
    brand.slug,
    brand.niche,
    brand.audience,
    brand.renderStyle ?? null,
    brand.useAiBackground ?? false,
    brand.driveFolderId ?? null,
    null,
    new MockScriptWriter(),
    new MockVideoRenderer(),
    new MockYouTubePublisher(),
    new MockIdeaGenerator(),
    new MockManagerReviewer(),
  );
  const approval = new ApprovalService(contentRepo);
  return { contentRepo, pipeline, approval };
}

/**
 * Real-adapter wiring for the instruction-driven agent CLI
 * (src/cli/run-agent-*.ts) — distinct from buildPipelineForBrand, which
 * stays mock-only so Phase 0's demo/test evidence never silently changes.
 *
 * Each adapter is chosen by whether its credential is actually present,
 * never guessed: an agent run must tell you plainly which parts are real
 * and which are still mocked, not blur the two.
 */
export async function buildAgentPipelineForBrand(brand: {
  id: string;
  slug: string;
  niche: string;
  audience: Audience;
  renderStyle?: string | null;
  useAiBackground?: boolean;
  driveFolderId?: string | null;
}) {
  const ctx = new BrandContext(brand.id);
  const contentRepo = new BrandScopedContentRepository(ctx);

  const anthropicKey = process.env.ANTHROPIC_API_KEY;
  let scriptWriter: ScriptWriter;
  let ideaGenerator: IdeaGenerator;
  let captionWriter: DriveCaptionWriter;
  let managerReviewer: ManagerReviewer;
  if (anthropicKey) {
    scriptWriter = new AIScriptWriter({ apiKey: anthropicKey });
    ideaGenerator = new AIIdeaGenerator({ apiKey: anthropicKey });
    captionWriter = new AIDriveCaptionWriter({ apiKey: anthropicKey });
    managerReviewer = new AIManagerReviewer({ apiKey: anthropicKey });
  } else {
    console.warn('[agent] ANTHROPIC_API_KEY not set — falling back to MockScriptWriter (deterministic placeholder script).');
    scriptWriter = new MockScriptWriter();
    ideaGenerator = new MockIdeaGenerator();
    captionWriter = new MockDriveCaptionWriter();
    managerReviewer = new MockManagerReviewer();
  }

  // Real, free rendering: a captioned vertical "text reel" built from the
  // script's own beat sheet via ffmpeg (no headless browser, no per-video
  // API cost) — see ffmpeg-video-renderer.ts. Falls back to the mock if a
  // render ever throws, so one bad script doesn't break a whole batch.
  // Real, free rendering: a captioned vertical "text reel" built from the
  // script's own beat sheet via ffmpeg (no headless browser, no per-video
  // API cost) — see ffmpeg-video-renderer.ts. Falls back to the mock if a
  // render ever throws, so one bad script doesn't break a whole batch.
  const videoRenderer = new FallbackVideoRenderer(new FfmpegVideoRenderer(), new MockVideoRenderer());

  // This brand's own connected YouTube account (see SocialConnectionService),
  // not a single global COMPOSIO_USER_ID — each brand publishes through the
  // account it connected via the dashboard's Connect button, never another
  // brand's.
  const connected = socialConnectionService.isConfigured
    ? await socialConnectionService.getConnectedAccount(brand.id, 'YOUTUBE')
    : null;
  let publisher: Publisher;
  if (connected) {
    publisher = new ComposioYouTubePublisher({
      apiKey: process.env.COMPOSIO_API_KEY!,
      userId: brand.slug,
      connectedAccountId: connected.composioConnectedAccountId,
    });
  } else {
    console.warn(`[agent] Brand "${brand.slug}" has no CONNECTED YouTube account — falling back to MockYouTubePublisher (no real upload).`);
    publisher = new MockYouTubePublisher();
  }

  const driveConnected = socialConnectionService.isConfigured
    ? await socialConnectionService.getConnectedAccount(brand.id, 'GOOGLE_DRIVE')
    : null;

  const pipeline = new ContentPipelineService(
    contentRepo,
    brand.id,
    brand.slug,
    brand.niche,
    brand.audience,
    brand.renderStyle ?? null,
    brand.useAiBackground ?? false,
    brand.driveFolderId ?? null,
    driveConnected?.composioConnectedAccountId ?? null,
    scriptWriter,
    videoRenderer,
    publisher,
    ideaGenerator,
    managerReviewer,
  );
  const approval = new ApprovalService(contentRepo);

  // Built regardless of the brand's actual contentMode — cheap to
  // construct, and callers (actions.ts, the drive-sync cron) decide
  // whether to use it based on Brand.contentMode === 'DRIVE_LIBRARY'.
  const driveLibrary = new DriveLibraryIngestService(
    contentRepo,
    brand.id,
    brand.slug,
    brand.niche,
    brand.audience,
    brand.renderStyle ?? null,
    driveConnected?.composioConnectedAccountId ?? null,
    captionWriter,
    managerReviewer,
  );

  // Same "built regardless, caller decides by contentMode" convention —
  // see driveLibrary above. publishFn reuses this same pipeline's own
  // publish() so PublishLog/activity-log/FAILED-on-error all stay in one
  // place instead of being duplicated for this mode.
  const driveAutoPost = new DriveAutoPostIngestService(
    contentRepo,
    brand.id,
    brand.slug,
    brand.niche,
    brand.audience,
    driveConnected?.composioConnectedAccountId ?? null,
    captionWriter,
    managerReviewer,
    (contentItemId) => pipeline.publish(contentItemId),
  );

  return { contentRepo, pipeline, approval, driveLibrary, driveAutoPost };
}
