import { AccountErasureService } from './account/account-erasure.service.js';
import type { Audience, Platform } from '@baza/shared';
import { prisma } from './prisma/client.js';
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
import { ComposioInstagramPublisher } from './integration/composio-instagram-publisher.js';
import { ComposioFacebookPublisher } from './integration/composio-facebook-publisher.js';
import { MockSocialPublisher } from './integration/mock-social-publisher.js';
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
import { fillAiStudio, type AiStudioFillResult } from './pipeline/ai-studio-reshuffle.js';

export const brandService = new BrandService();
export const moodboardService = new MoodboardService();

/**
 * Shared across the web dashboard's connect/disconnect routes. Reports
 * `isConfigured === false` until a real COMPOSIO_API_KEY is set — the
 * routes surface that plainly instead of pretending to work.
 */
export const socialConnectionService = new SocialConnectionService(process.env.COMPOSIO_API_KEY);

// "Delete account" and "Delete brand". The sign-in clean-up needs Composio;
// without a key those tasks simply wait (see AccountErasureService.processPending).
export const accountErasureService = new AccountErasureService({
  revokeConnection: socialConnectionService.isConfigured
    ? (id) => socialConnectionService.revokeConnectedAccount(id)
    : undefined,
});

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
  // Phase 0's demo/test brands need some Account to hang off of, same as
  // any real brand since the multi-tenant Account layer was added — this
  // is a throwaway one for the CLI demo only, never the house account real
  // brands live under.
  const demoAccount = await prisma.account.upsert({
    where: { email: 'demo@baza.internal' },
    create: { email: 'demo@baza.internal', name: 'Demo (seedBrands)', passwordHash: 'unused', plan: 'UNLIMITED' },
    update: {},
  });
  const brandA = await brandService.register({
    accountId: demoAccount.id,
    slug: 'tiny-tunes',
    name: 'Tiny Tunes Studio',
    niche: 'kids nursery rhymes',
    audience: 'MADE_FOR_KIDS',
    renderStyle: 'paper-popup',
    enabledPlatforms: ['YOUTUBE'],
  });
  const brandB = await brandService.register({
    accountId: demoAccount.id,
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
    new Map([['YOUTUBE', new MockYouTubePublisher()]] as [Platform, MockYouTubePublisher][]),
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
  enabledPlatforms?: Platform[];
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

  // One Publisher per platform this brand actually reaches — the brand's
  // own connected account per platform (see SocialConnectionService), not
  // a single global COMPOSIO_USER_ID, and never another brand's account.
  // Every enabled platform gets *some* publisher (real when connected,
  // MockSocialPublisher otherwise) so ContentPipelineService.publish()
  // never has to guess or throw for a platform the brand says it uses —
  // see TIKTOK's note below for the one platform that's always mock.
  const enabledPlatforms = brand.enabledPlatforms ?? ['YOUTUBE'];
  const publishers = new Map<Platform, Publisher>();
  for (const platform of enabledPlatforms) {
    if (platform === 'TIKTOK') {
      // TikTok's Content Posting API only allows privacy_level: SELF_ONLY
      // for an unaudited app — a real post would be private to the poster,
      // not actually public, so there's no honest real adapter to build
      // here yet. That's TikTok's own audit requirement, not something
      // this app can route around.
      publishers.set('TIKTOK', new MockSocialPublisher('TIKTOK'));
      continue;
    }
    const connected = socialConnectionService.isConfigured
      ? await socialConnectionService.getConnectedAccount(brand.id, platform)
      : null;
    if (!connected) {
      console.warn(`[agent] Brand "${brand.slug}" has no CONNECTED ${platform} account — falling back to MockSocialPublisher (no real upload).`);
      publishers.set(platform, new MockSocialPublisher(platform));
      continue;
    }
    const apiKey = process.env.COMPOSIO_API_KEY!;
    // A shared sign-in (Facebook) belongs to the business, so it comes with
    // its own user id and the Page this brand chose.
    const common = { apiKey, userId: connected.userId ?? brand.slug, connectedAccountId: connected.composioConnectedAccountId };
    if (platform === 'YOUTUBE') publishers.set('YOUTUBE', new ComposioYouTubePublisher(common));
    else if (platform === 'INSTAGRAM') publishers.set('INSTAGRAM', new ComposioInstagramPublisher(common));
    else if (platform === 'FACEBOOK') publishers.set('FACEBOOK', new ComposioFacebookPublisher({ ...common, pageId: connected.pageId }));
  }
  // YOUTUBE always gets a publisher regardless of enabledPlatforms — every
  // content mode's render/publish flow predates per-platform targeting and
  // still defaults to it (e.g. a manually-typed topic with no idea-
  // generator platform choice).
  if (!publishers.has('YOUTUBE')) {
    const connected = socialConnectionService.isConfigured
      ? await socialConnectionService.getConnectedAccount(brand.id, 'YOUTUBE')
      : null;
    publishers.set(
      'YOUTUBE',
      connected
        ? new ComposioYouTubePublisher({ apiKey: process.env.COMPOSIO_API_KEY!, userId: brand.slug, connectedAccountId: connected.composioConnectedAccountId })
        : new MockYouTubePublisher(),
    );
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
    publishers,
    ideaGenerator,
    managerReviewer,
  );
  // Why this brand cannot send a video to a social ticked on the Human
  // Studio approval card — only a social that is switched on for the brand
  // AND really connected can be ticked, so a video never "goes out" through
  // a mock publisher. (Where connections are not set up at all — local
  // runs — the video's own social still works as it always has.)
  const approval = new ApprovalService(contentRepo, async (platform, own) => {
    if (!socialConnectionService.isConfigured) return own ? null : 'connections are not set up on this site.';
    if (platform === 'TIKTOK') return 'posting there is not available yet.';
    if (!enabledPlatforms.includes(platform)) return 'it is not switched on for this brand. Tick it under Settings first.';
    const connected = await socialConnectionService.getConnectedAccount(brand.id, platform);
    return connected ? null : 'it is not connected yet. Connect it under Connections first.';
  });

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
  // publishToAllEnabled() so PublishLog/activity-log/FAILED-on-error all
  // stay in one place instead of being duplicated for this mode — and so
  // the one ready-made clip actually fans out to every platform the brand
  // has enabled (real or mock), not just the first one, matching what Auto
  // Post was asked for. visibility: 'public' because Auto Post is the one
  // mode that explicitly skips human review end to end — see
  // composio-youtube-publisher.ts's doc comment on the privacy default.
  const driveAutoPost = new DriveAutoPostIngestService(
    contentRepo,
    brand.id,
    brand.slug,
    brand.niche,
    brand.audience,
    driveConnected?.composioConnectedAccountId ?? null,
    captionWriter,
    managerReviewer,
    enabledPlatforms,
    (contentItemId, platforms) => pipeline.publishToAllEnabled(contentItemId, platforms, { visibility: 'public' }),
  );

  return { contentRepo, pipeline, approval, driveLibrary, driveAutoPost };
}

/**
 * One step toward a full review list after "Reshuffle" on an AI Studio
 * brand, with that brand's own pipeline (see fillAiStudio). Shared by the
 * brand page's refill requests and the every-few-minutes job, so both do
 * exactly the same thing.
 */
export async function fillAiStudioForBrand(brand: {
  id: string;
  slug: string;
  niche: string;
  audience: string;
  contentMode: string;
  enabledPlatforms: string;
  renderStyle: string | null;
  useAiBackground: boolean;
  driveFolderId: string | null;
}): Promise<AiStudioFillResult> {
  const { pipeline } = await buildAgentPipelineForBrand({
    id: brand.id,
    slug: brand.slug,
    niche: brand.niche,
    audience: brand.audience as Audience,
    renderStyle: brand.renderStyle,
    useAiBackground: brand.useAiBackground,
    driveFolderId: brand.driveFolderId,
    enabledPlatforms: JSON.parse(brand.enabledPlatforms) as Platform[],
  });
  return fillAiStudio(brand, pipeline);
}

/**
 * Owner check, read only: the Stories Facebook reports on a brand's chosen
 * Page, through that brand's own Facebook connection. Posts nothing.
 */
export async function listFacebookPageStoriesForBrand(brandId: string, limit = 15) {
  if (!socialConnectionService.isConfigured) return { pageId: '', stories: [], error: 'Connections are not set up on this server.' };
  const connected = await socialConnectionService.getConnectedAccount(brandId, 'FACEBOOK');
  if (!connected) return { pageId: '', stories: [], error: 'This brand has no connected Facebook Page.' };
  const publisher = new ComposioFacebookPublisher({
    apiKey: process.env.COMPOSIO_API_KEY!,
    userId: connected.userId ?? brandId,
    connectedAccountId: connected.composioConnectedAccountId,
    pageId: connected.pageId,
  });
  return publisher.listPageStories(limit);
}
