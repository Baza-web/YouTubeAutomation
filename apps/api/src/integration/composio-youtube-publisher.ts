import { isPublicHttps } from './composio-instagram-publisher.js';
import { writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Composio } from '@composio/core';
import { UploadedButIncompleteError, postText, type Publisher, type PublishResult } from './publisher.interface.js';

/**
 * A real render's assetPath is a Vercel Blob URL when it was produced in a
 * serverless invocation (see FfmpegVideoRenderer) — a local path only
 * survives the one process that wrote it, and render/publish are separate
 * invocations. Composio's upload tool only reads local paths, so a URL
 * asset has to be downloaded to a throwaway temp file first.
 */
async function resolveLocalVideoPath(assetPath: string): Promise<{ path: string; cleanup: () => Promise<void> }> {
  if (!assetPath.startsWith('http://') && !assetPath.startsWith('https://')) {
    return { path: assetPath, cleanup: async () => {} };
  }
  const response = await fetch(assetPath);
  if (!response.ok) throw new Error(`Failed to download render asset from ${assetPath}: ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const tmpPath = join(tmpdir(), `baza-publish-${randomUUID()}.mp4`);
  await writeFile(tmpPath, bytes);
  return { path: tmpPath, cleanup: () => rm(tmpPath, { force: true }) };
}

const UPLOAD_TOOL = 'YOUTUBE_MULTIPART_UPLOAD_VIDEO';

/**
 * YouTube rejects the whole upload if the title is over 100 characters or
 * contains an angle bracket. Topics are free text (some written by AI, some
 * typed by hand), so make them fit rather than fail the publish — cut at a
 * word boundary where there is one. The full topic still goes in the
 * description.
 */
function youTubeTitle(topic: string): string {
  const clean = topic.replace(/[<>]/g, '').replace(/\s+/g, ' ').trim() || 'Untitled';
  if (clean.length <= 100) return clean;
  const cut = clean.slice(0, 99);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > 60 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

export interface ComposioYouTubePublisherOptions {
  /**
   * In this project's cloud environment, backend.composio.dev has a saved
   * network credential — the proxy injects the real key and this value is
   * never sent as-is. Outside that environment, set a real COMPOSIO_API_KEY.
   */
  apiKey: string;
  /** Composio user id whose connected YouTube account should be used. */
  userId: string;
  /**
   * The brand's connected YouTube account id (SocialConnection.
   * composioConnectedAccountId). Composio's session auto-discovery by
   * userId doesn't reliably find an existing connected account — confirmed
   * empirically on the Drive toolkit, where it threw "No active connection
   * found" for a genuinely ACTIVE account — so it has to be wired in
   * explicitly via connectedAccounts.
   */
  connectedAccountId: string;
  categoryId?: string;
  privacyStatus?: 'public' | 'private' | 'unlisted';
}

/**
 * Real adapter for Publisher, against the YouTube account already
 * connected via Composio. Two calls per publish, not one:
 *
 * 1. `YOUTUBE_MULTIPART_UPLOAD_VIDEO` — the predefined tool. Uploads the
 *    video plus title/description/tags. `videoFile` is file_uploadable:
 *    the file is staged first with `composio.files.upload()` and the tool
 *    is given the staged descriptor (see publish()).
 * 2. A direct PUT to the YouTube Data API's `videos?part=status` via
 *    `session.proxyExecute()`. This is NOT optional: checked against both
 *    `YOUTUBE_MULTIPART_UPLOAD_VIDEO` and `YOUTUBE_UPDATE_VIDEO`'s live
 *    schemas on 2026-12-03 (docs/phase1-publishing.md) — neither exposes
 *    `status.selfDeclaredMadeForKids`. Composio's prebuilt YouTube tools
 *    cannot make this COPPA declaration; only the raw API call can, so the
 *    real adapter always makes it explicitly, true or false, rather than
 *    leave it to YouTube's own upload default.
 *
 * Privacy is whatever the caller passes as args.visibility. Since
 * 2026-12-06 (the owner's decision) every publish from the site passes
 * 'public': a person's approval is the gate, and a post that landed as
 * Private read as "it didn't post". Auto Post has always passed 'public'.
 * With nothing passed, the adapter still falls back to 'private'.
 */
export class ComposioYouTubePublisher implements Publisher {
  readonly platform = 'YOUTUBE' as const;
  private readonly composio: Composio;

  constructor(private readonly opts: ComposioYouTubePublisherOptions) {
    this.composio = new Composio({ apiKey: opts.apiKey });
  }

  async publish(args: {
    brandSlug: string;
    topic: string;
    caption?: string | null;
    assetPath: string;
    madeForKids: boolean;
    visibility?: 'public' | 'private';
    coverUrl?: string | null;
  }): Promise<PublishResult> {
    const session = await this.composio.create(this.opts.userId, {
      toolkits: ['youtube'],
      connectedAccounts: { youtube: this.opts.connectedAccountId },
    });

    const privacyStatus = args.visibility ?? this.opts.privacyStatus ?? 'private';
    const { path: localVideoPath, cleanup } = await resolveLocalVideoPath(args.assetPath);
    let uploadResult;
    try {
      // Stage the file with Composio ourselves, then hand the tool the
      // resulting { name, mimetype, s3key } descriptor. Passing a local
      // `path` and letting the SDK stage it only works when the SDK is
      // created with dangerouslyAllowAutoUploadDownloadFiles — off by
      // default — so every publish was rejected up front with
      // "Following fields are missing: {'videoFile.s3key'}" and nothing
      // ever reached YouTube. Explicit staging is the SDK's documented
      // route and doesn't depend on that flag or its directory allowlist.
      const staged = await this.composio.files.upload({
        file: localVideoPath,
        toolSlug: UPLOAD_TOOL,
        toolkitSlug: 'youtube',
      });
      uploadResult = await session.execute(UPLOAD_TOOL, {
        title: youTubeTitle(args.topic),
        // The approved caption is the description. Angle brackets make
        // YouTube reject the whole upload, same as in the title.
        description: args.caption?.trim()
          ? postText(args, 4900).replace(/[<>]/g, '')
          : `${args.topic} — ${args.brandSlug}`.replace(/[<>]/g, ''),
        categoryId: this.opts.categoryId ?? '27',
        privacyStatus,
        videoFile: { name: basename(localVideoPath), mimetype: 'video/mp4', s3key: staged.s3key },
      });
    } finally {
      await cleanup();
    }
    // The tool wraps YouTube's video resource: the id is at data.video.id.
    // (Reading data.id — where it was first assumed to be — made the very
    // first upload that actually reached YouTube get recorded as a failure.)
    // The flatter shapes are kept as fallbacks in case the wrapper changes.
    const data = uploadResult.data as { id?: unknown; video?: { id?: unknown }; response_data?: { id?: unknown } } | undefined;
    const videoId = [data?.video?.id, data?.id, data?.response_data?.id].find(
      (candidate): candidate is string => typeof candidate === 'string' && candidate.length > 0,
    );
    if (uploadResult.resultType !== 'completed' || !videoId) {
      throw new Error(`YouTube upload did not return a video id: ${JSON.stringify(uploadResult)}`);
    }
    const result: PublishResult = { externalId: videoId, url: `https://youtube.com/watch?v=${videoId}` };

    // From here on the video exists on YouTube, so nothing below may surface
    // as a plain failure — that would invite a retry and a duplicate upload.
    let statusProblem: string | null = null;
    for (let attempt = 1; attempt <= 2 && (attempt === 1 || statusProblem); attempt++) {
      try {
        const statusResult = await session.proxyExecute({
          toolkit: 'youtube',
          endpoint: '/videos?part=status',
          method: 'PUT',
          // videos.update replaces the whole `status` part, so the privacy
          // chosen at upload is restated here rather than left to be reset.
          body: { id: videoId, status: { privacyStatus, selfDeclaredMadeForKids: args.madeForKids } },
        });
        statusProblem = statusResult.resultType === 'completed' ? null : JSON.stringify(statusResult).slice(0, 600);
      } catch (err) {
        statusProblem = err instanceof Error ? err.message : String(err);
      }
    }
    if (statusProblem && args.madeForKids) {
      // A kids item without its COPPA declaration is not "published" in any
      // sense we can stand behind — report it, with the video's location.
      throw new UploadedButIncompleteError(
        `Uploaded to ${result.url} but the made-for-kids declaration did not go through — set "Made for kids" on it in YouTube Studio. (${statusProblem})`,
        result,
      );
    }
    const warnings: string[] = [];
    if (statusProblem) {
      warnings.push(`Uploaded, but the audience ("not made for kids") setting could not be confirmed, so the channel's own default applies. (${statusProblem})`);
    }

    // The owner's cover photo as the video's thumbnail. YouTube only allows
    // custom thumbnails on phone-verified channels, so a refusal here is a
    // note on the trail, never a failure — the video is already up.
    if (isPublicHttps(args.coverUrl)) {
      try {
        const thumb = await session.execute('YOUTUBE_UPDATE_THUMBNAIL', { videoId, thumbnailUrl: args.coverUrl });
        if (thumb.resultType !== 'completed' || (thumb as { successful?: boolean }).successful === false) {
          warnings.push('Posted, but YouTube did not take the cover photo (custom thumbnails need a phone-verified channel). YouTube picked its own.');
        }
      } catch {
        warnings.push('Posted, but YouTube did not take the cover photo. YouTube picked its own.');
      }
    }
    if (warnings.length) result.warning = warnings.join(' ');
    return result;
  }
}
