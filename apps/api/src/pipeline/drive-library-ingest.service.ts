import { loadReachBrief } from '../agents/reach-agent.js';
import { guideBrief, loadGuide, wordsToAvoid } from '../agents/marketing-guide.js';
import { loadVoiceBrief } from '../agents/owner-voice.js';
import { joinTrial, loadExperimentBrief, nextTrial } from '../agents/experiments.js';
import type { Audience, Platform } from '@baza/shared';
import { prisma } from '../prisma/client.js';
import { BrandScopedContentRepository } from '../common/tenancy/brand-scoped.repository.js';
import { claimNextDriveClip, downloadDriveClip, recordNicheRuling, returnClipToQueue } from '../render/drive-source.js';
import { judgeClip, loadNicheContext } from '../agents/niche-judge.js';
import { polishDriveClip } from '../render/drive-clip-polish.js';
import { AUTO_MUSIC_VOLUME, automaticEditorState, pickLibraryMusic } from '../render/library-music.js';
import { checkClipSound } from '../render/clip-sound.js';
import { resolveFfmpegPath } from '../render/ffmpeg-path.js';
import { extractPreviewFrames } from '../render/drive-frame-extractor.js';
import type { DriveCaptionWriter } from '../render/drive-caption-writer.interface.js';
import { logActivity } from '../activity/activity-log.service.js';
import type { ManagerReviewer } from '../review/manager-reviewer.interface.js';
import { looksLikeOwnerNote, TITLE_IS_A_NOTE_FEEDBACK } from '../render/public-title.js';
import { folderTag, withFolderTag } from '../render/folder-tag.js';

/** What one ingest attempt did: drafted a clip, or set one aside because it does not fit the brand's niche. */
export type DriveIngestOutcome =
  | { kind: 'loaded'; item: { id: string } }
  | { kind: 'off-topic'; fileName: string; reason: string }
  /** The niche agent could not be reached, so the clip went back in line unjudged and nothing was loaded. */
  | { kind: 'not-judged'; fileName: string };

/**
 * "Drive library" brands skip brainstorm/script/render entirely — the
 * Drive clip itself IS the content. This claims the next queued clip (see
 * drive-source.ts), downloads it, pulls a few real preview frames from it
 * (drive-frame-extractor.ts) so the caption writer can actually look at the
 * footage instead of guessing from the filename, has it title the clip
 * runs a finishing pass (drive-clip-polish.ts: mixes a song from the
 * business's own music library under the clip's own audio, no on-screen
 * text — see the comment at the call below), uploads both the pristine original
 * (rawAssetPath — so "Regenerate", actions.ts, can re-polish from scratch
 * with different wording instead of stacking onto an already-polished
 * video) and the polished result (assetPath, what the publisher actually
 * posts) to the same blob storage FfmpegVideoRenderer uses, and drops it
 * straight into PENDING_APPROVAL — ready for the human to pick a schedule
 * time and approve, same as any other content item.
 */
export class DriveLibraryIngestService {
  constructor(
    private readonly contentRepo: BrandScopedContentRepository,
    private readonly brandId: string,
    private readonly brandSlug: string,
    private readonly brandNiche: string,
    private readonly brandAudience: Audience,
    private readonly brandRenderStyle: string | null,
    private readonly brandDriveConnectedAccountId: string | null,
    private readonly captionWriter: DriveCaptionWriter,
    private readonly managerReviewer: ManagerReviewer,
  ) {}

  /**
   * Handles at most one clip. Returns what happened to it, or null if there
   * was nothing to claim/download.
   *
   * Niche gate (owner's rule: only clips that match the niche set for the
   * brand are pulled in). The niche agent (agents/niche-screener.ts) is the
   * one judge. It usually has ruled on a clip before it gets here — the
   * queue hands out its matches first — and a clip it has not seen yet is
   * judged on the spot, before anything is captioned, stored or shown for
   * approval. Only a match goes on. A clip the agent could not judge at
   * all (no answer from the model) goes back in line rather than being
   * loaded unchecked. Nothing happens to the file in Drive, and the owner
   * can overrule the agent from the "Not on topic" list (that sets
   * forceInclude, which skips the gate here).
   */
  async ingestNext(platform: Platform): Promise<DriveIngestOutcome | null> {
    if (!this.brandDriveConnectedAccountId) return null;
    const claimed = await claimNextDriveClip(this.brandId);
    if (!claimed) return null;

    const rawBytes = await downloadDriveClip(this.brandSlug, claimed.driveFileId, this.brandDriveConnectedAccountId);
    if (!rawBytes) return null;

    // A video put in a priority folder was chosen by hand (drive-priority.ts).
    const chosen = claimed.forceInclude || claimed.isPriority;
    let nicheNote = claimed.isPriority ? 'It comes from your priority folder, so it goes first.' : claimed.trendAngle ? `You picked it for a trend: ${claimed.trendAngle}` : claimed.forceInclude ? 'It was set aside as not on topic and you brought it in anyway.' : `Fits ${this.brandNiche}.`;
    if (!chosen && claimed.nicheVerdict !== 'MATCH') {
      const context = await loadNicheContext(this.brandId);
      if (context) {
        const ruling = await judgeClip(context, claimed.fileName, rawBytes);
        if (ruling.failed) {
          await returnClipToQueue(this.brandId, claimed.driveFileId);
          return { kind: 'not-judged', fileName: claimed.fileName };
        }
        await recordNicheRuling(this.brandId, claimed.driveFileId, ruling);
        if (ruling.verdict !== 'MATCH') {
          return { kind: 'off-topic', fileName: claimed.fileName, reason: ruling.reason || `Does not look like ${this.brandNiche} content.` };
        }
        if (ruling.reason) nicheNote = ruling.reason;
      }
    }

    // Real stills from the actual clip, so the caption writer can look at
    // the footage instead of guessing from the filename (ai-drive-caption-writer.ts).
    const previewFrames = await extractPreviewFrames(rawBytes);

    const moodboard = await prisma.moodboard.findUnique({ where: { brandId: this.brandId } });
    const contentPillars = moodboard ? (JSON.parse(moodboard.contentPillars) as string[]) : [];
    const toneNotes = moodboard?.toneNotes ?? null;

    // What has reached non-followers on this brand so far (reach-agent.ts). Best effort.
    // The guide the owner saved for this brand comes first (marketing-guide.ts).
    const guide = await loadGuide(this.brandId).catch(() => null);
    const lessons = (await Promise.all([loadReachBrief(this.brandId), loadExperimentBrief(this.brandId)].map((brief) => brief.catch(() => [] as string[])))).flat();
    // Which of two ways this caption is written, when a test is running (experiments.ts).
    // A clip picked for a trend has its own idea to follow, so it stays out of the test.
    const trial = claimed.trendAngle ? null : await nextTrial(this.brandId);
    // How the owner words things, from the captions and titles they changed (owner-voice.ts). Best effort.
    const voice = await loadVoiceBrief(this.brandId).catch(() => [] as string[]);
    const draft = await this.captionWriter.write({
      guide: guideBrief(guide),
      lessons,
      voice,
      trial: trial?.tell,
      angle: claimed.trendAngle ?? undefined,
      fileName: claimed.fileName,
      folderName: claimed.folderName,
      niche: this.brandNiche,
      audience: this.brandAudience,
      toneNotes,
      contentPillars,
      platform,
      previewFrames,
    });
    // The writer also suggests an on-screen hook line; it is not used —
    // the owner adds on-screen text themselves in the clip editor.
    let { topic, caption } = draft;

    // Content Creator's draft is created as an item right away (not just
    // held in memory) so the Manager review below — and any revision —
    // has a real contentItemId to log against; see pipeline.service.ts for
    // the same pattern on the AUTOMATED side.
    const item = await this.contentRepo.create({
      platform,
      topic,
      caption,
      madeForKids: this.brandAudience === 'MADE_FOR_KIDS',
    });
    // The item carries the gate's answer, so the niche agent's audit of
    // waiting clips (niche-agent.ts) does not look at it a second time.
    await prisma.contentItem
      .update({ where: { id: item.id }, data: { nicheVerdict: claimed.isPriority ? 'PRIORITY' : claimed.forceInclude ? 'OWNER' : 'MATCH', nicheCheckedAt: new Date() } })
      .catch(() => undefined);
    await logActivity(
      item.id,
      'Content Creator',
      'Wrote the title and caption',
      previewFrames.length > 0
        ? `looked at ${previewFrames.length} real frames from your clip "${claimed.fileName}"${claimed.folderName ? ` (Drive folder "${claimed.folderName}")` : ''}`
        : `no preview frames available — went off the filename "${claimed.fileName}" only`,
    );
    await logActivity(
      item.id,
      'Niche Agent',
      claimed.isPriority ? 'Niche check skipped — priority video' : claimed.forceInclude ? 'Niche check skipped — you asked for this clip' : 'Checked it matches the niche',
      nicheNote,
    );

    // A title that is really a note to the owner ("OFF-NICHE FLAG: …")
    // goes back to the writer the same way a Manager flag does
    // (public-title.ts) — it must never reach YouTube as the public title.
    const titleIsNote = looksLikeOwnerNote(topic);
    const managerReview = titleIsNote
      ? { approved: false, feedback: TITLE_IS_A_NOTE_FEEDBACK }
      : await this.safeManagerReview({
          niche: this.brandNiche,
          audience: this.brandAudience,
          toneNotes,
          topic,
          contentText: `Caption: ${caption}`,
        });

    // Words the owner's guide leaves out are caught here, whatever the Manager thought.
    const avoid = wordsToAvoid(`${topic}\n${caption}`, guide?.avoidWords ?? []);
    const review = avoid.length
      ? { approved: false, feedback: [managerReview.approved ? '' : managerReview.feedback, `Write it without: ${avoid.join(', ')}.`].filter(Boolean).join(' ') }
      : managerReview;

    if (!review.approved) {
      await logActivity(
        item.id,
        'Manager',
        titleIsNote ? 'The title read like a note to you, not a public title — asked for a new one' : 'Flagged the caption/hook for a revision',
        review.feedback,
      );
      const revised = await this.captionWriter.write({
        fileName: claimed.fileName,
        folderName: claimed.folderName,
        niche: this.brandNiche,
        audience: this.brandAudience,
        toneNotes,
        contentPillars,
        platform,
        previewFrames,
        revisionNote: review.feedback,
        guide: guideBrief(guide),
        lessons,
        voice,
        trial: trial?.tell,
      angle: claimed.trendAngle ?? undefined,
      });
      topic = revised.topic;
      caption = revised.caption;
      // Trusted without a second review call — bounds this to one extra
      // AI round-trip worst case, same reasoning as pipeline.service.ts's
      // generateScript(). The human approver is the real backstop either way.
      await logActivity(item.id, 'Content Creator', 'Revised the caption/hook to address Manager feedback', review.feedback);
    } else {
      await logActivity(item.id, 'Manager', 'Approved', review.feedback);
    }

    // Finishing pass (owner's rules): no on-screen text is burned in — the
    // owner adds a POV/hook line themselves in the clip editor when they
    // want one. A song from the business's own music library (the songs
    // uploaded in the clip editor) goes only on clips whose own sound is
    // nothing worth keeping — silent, or raw camera footage with just room
    // noise — and then it replaces that sound. A finished edit that already
    // has its own music or voice keeps it, with no song added
    // (render/clip-sound.ts). With one song in the library every such video
    // gets it; with more, one is picked at random (render/library-music.ts).
    // Best-effort — an empty library or a song that will not load means no
    // added music, and any render failure falls back to the raw clip; never
    // blocks ingestion.
    const sound = await checkClipSound(await resolveFfmpegPath(), rawBytes);
    const music = sound.decision.addSong ? await pickLibraryMusic(this.brandId) : null;
    const { bytes: polishedBytes, musicAdded } = await polishDriveClip(rawBytes, this.brandRenderStyle, '', false, undefined, {
      music: music ? { bytes: music.bytes, extension: music.extension, volume: AUTO_MUSIC_VOLUME, startSeconds: 0 } : undefined,
      // Raw room noise is replaced by the song; if no song could be used, the clip keeps its own sound.
      originalVolume: music ? sound.decision.originalVolume : 1,
    });
    const [rawAssetPath, assetPath] = await Promise.all([
      uploadClip(this.brandSlug, `${claimed.driveFileId}-raw`, rawBytes),
      uploadClip(this.brandSlug, claimed.driveFileId, polishedBytes),
    ]);

    // Owner's rule: the caption ends with the Drive folder's product code,
    // e.g. folder "GB 1111" → "[GB1111]" (render/folder-tag.ts).
    caption = withFolderTag(caption, folderTag(claimed.folderName));
    const result = await this.contentRepo.setStatus(item.id, 'PENDING_APPROVAL', {
      topic,
      caption,
      assetPath,
      rawAssetPath,
      // Nothing is burned in, so nothing is recorded as on-screen text; the
      // editor opens with the song that was used and an empty text box.
      hookOverlay: null,
      musicAdded,
      editorState: automaticEditorState(musicAdded ? music : null, musicAdded ? sound.decision.originalVolume : 1),
    });
    await joinTrial(trial, { brandId: this.brandId, contentItemId: item.id, caption });
    if (claimed.isPhoto) {
      await logActivity(
        item.id,
        'Video Editor',
        'Turned your photo into a short moving clip',
        `"${claimed.fileName}": the whole photo in the middle of a tall frame, with a slow push-in.`,
      );
    }
    await logActivity(
      item.id,
      'Video Editor',
      'Polished your clip',
      musicAdded && music
        ? `added "${music.trackName}" from your music library — ${sound.decision.reason} · no on-screen text (add some in the editor if you like)`
        : sound.decision.addSong
          ? 'kept the clip as it is (no song in your music library could be used) · no on-screen text'
          : `no song added — ${sound.decision.reason} · no on-screen text`,
    );
    return { kind: 'loaded', item: result };
  }

  /** Never lets a flaky review call block ingestion — same best-effort convention as every other step here. */
  private async safeManagerReview(input: Parameters<ManagerReviewer['review']>[0]) {
    try {
      return await this.managerReviewer.review(input);
    } catch (err) {
      console.error('[drive-library-ingest] Manager review failed, approving by default', err);
      return { approved: true, feedback: 'Review unavailable — approved by default.' };
    }
  }
}

/**
 * Same Vercel Blob / local-tmp-fallback convention as FfmpegVideoRenderer.render
 * — see its doc comment. Exported (as uploadDriveLibraryClip, index.ts) so the
 * "Regenerate" action (actions.ts) can re-upload a re-polished clip under the
 * same naming/storage convention without duplicating this.
 */
export async function uploadClip(brandSlug: string, driveFileId: string, bytes: Buffer): Promise<string> {
  if (process.env.BLOB_READ_WRITE_TOKEN) {
    const { put } = await import('@vercel/blob');
    const blob = await put(`drive-library/${brandSlug}/${driveFileId}.mp4`, bytes, {
      access: 'public',
      contentType: 'video/mp4',
      addRandomSuffix: false,
      // A clip the owner removed and later brought back is loaded a second
      // time under the same name.
      allowOverwrite: true,
    });
    return blob.url;
  }

  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { mkdir, writeFile } = await import('node:fs/promises');
  const assetPath = join(tmpdir(), 'baza-output', brandSlug, `${driveFileId}.mp4`);
  await mkdir(join(tmpdir(), 'baza-output', brandSlug), { recursive: true });
  await writeFile(assetPath, bytes);
  return assetPath;
}
