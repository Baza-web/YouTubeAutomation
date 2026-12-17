'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { upload } from '@vercel/blob/client';
import { checkClipEditLanded, deleteMusicTrack, listMusicTracks, registerMusicTrack, saveClipEdit, suggestClipTouchUp } from './actions';
import {
  COLOR_LOOKS,
  colorCssFilter,
  finishedTime,
  isCut,
  splitParts,
  MAX_SPLITS,
  MIN_OVERLAY_WIDTH,
  type ClipOverlayKind,
  type ClipRange,
  warmthMultipliers,
  type ClipColorSettings,
  type ClipCoverMode,
  FRAME_ASPECT,
  MAX_OFFSET,
  MAX_ZOOM,
  MIN_ZOOM,
  fillZoom,
  videoBoxInFrame,
  videoCoversFrame,
  type ClipBackground,
  type ClipFrameShape,
  MAX_CLIP_SECONDS,
  MAX_TEXT_LENGTH,
  TEXT_INTRO_SECONDS,
  TEXT_MARGIN_V,
  TEXT_SIZING,
  parseClipEdit,
  wrapTextLines,
  type ClipEdit,
  type ClipTextPosition,
  type ClipTextSize,
  type MusicTrackView,
} from './clip-edit-types';

const THUMBNAIL_COUNT = 8;
const MIN_CLIP_SECONDS = 1;
const MAX_MUSIC_UPLOAD_BYTES = 60 * 1024 * 1024;
const MAX_COVER_UPLOAD_BYTES = 20 * 1024 * 1024;
const MAX_OVERLAY_UPLOAD_BYTES = 100 * 1024 * 1024;
/** A split can't sit closer than this to the edge of a part. */
const MIN_PART_SECONDS = 0.2;
/** Quick length picks in the Trim panel, in seconds. */
const LENGTH_PICKS: [number, string][] = [
  [15, '15 s'],
  [30, '30 s'],
  [60, '1 min'],
  [120, '2 min'],
  [180, '3 min'],
];
/** How far a finger has to move before a touch on the video counts as moving it rather than a tap (play / pause). */
const DRAG_THRESHOLD_PX = 6;
/** Within this fraction of the frame from the centre line, the video snaps onto it. */
const SNAP_FRACTION = 0.015;
/** If the reply to Save never arrives, keep checking whether the save landed for this long. */
const SAVE_CHECK_MS = 15 * 60 * 1000;
const SAVE_CHECK_EVERY_MS = 8000;

type Panel = 'frame' | 'trim' | 'split' | 'audio' | 'text' | 'color' | 'cover' | 'overlay' | null;

/** Where playback carries on from if `time` is inside a deleted part: the end of that part (repeated for back-to-back parts). */
function skipCuts(time: number, cuts: ClipRange[]): number {
  let next = time;
  for (let guard = 0; guard < 50; guard += 1) {
    const cut = cuts.find((range) => next >= range.start - 0.001 && next < range.end - 0.001);
    if (!cut) break;
    next = cut.end;
  }
  return next;
}

/** `cuts` with the range [start, end) brought back. */
function withoutRange(cuts: ClipRange[], start: number, end: number): ClipRange[] {
  const result: ClipRange[] = [];
  for (const cut of cuts) {
    if (cut.end <= start + 0.001 || cut.start >= end - 0.001) {
      result.push(cut);
      continue;
    }
    if (cut.start < start - 0.05) result.push({ start: cut.start, end: start });
    if (cut.end > end + 0.05) result.push({ start: end, end: cut.end });
  }
  return result;
}

interface ClipEditorProps {
  contentItemId: string;
  topic: string;
  /** The pristine original clip — the editor always previews and re-renders from this, never from an earlier edit. */
  rawAssetPath: string;
  hookOverlay: string | null;
  editorState: string | null;
}

/**
 * Human Studio's in-page editor for a pending clip, laid out like a phone
 * video editor: preview on top, a timeline strip with trim handles, an
 * audio row and a text row, and a small toolbar. It only contains tools
 * that really change the saved video (trim, music + volumes, on-screen
 * text) — no placeholder buttons.
 *
 * The preview is the original clip with the text drawn over it and the
 * chosen song played alongside, so choices can be heard and seen instantly.
 * Nothing is rendered until Save, which re-renders on the server
 * (saveClipEdit) and replaces the pending item's video; approving is still
 * the separate, human step below the card.
 */
export function ClipEditor(props: ClipEditorProps) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <button type="button" className="ce-open" onClick={() => setOpen(true)}>
        Edit video — size, music, text, trim, split
      </button>
      {open && createPortal(<EditorScreen {...props} onClose={() => setOpen(false)} />, document.body)}
    </>
  );
}

function EditorScreen({
  contentItemId,
  topic,
  rawAssetPath,
  hookOverlay,
  editorState,
  onClose,
}: ClipEditorProps & { onClose: () => void }) {
  const initialEdit = useMemo(() => parseClipEdit(editorState, hookOverlay ?? ''), [editorState, hookOverlay]);
  const [edit, setEdit] = useState<ClipEdit>(initialEdit);
  const editRef = useRef(edit);
  editRef.current = edit;

  const [duration, setDuration] = useState(0);
  const [videoSize, setVideoSize] = useState({ width: 9, height: 16 });
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });
  const [currentTime, setCurrentTime] = useState(initialEdit.trimStart);
  const [playing, setPlaying] = useState(false);
  const [panel, setPanel] = useState<Panel>(null);

  const [tracks, setTracks] = useState<MusicTrackView[]>([]);
  const [uploadPrefix, setUploadPrefix] = useState('');
  const [coverUploadPrefix, setCoverUploadPrefix] = useState('');
  const [touchUp, setTouchUp] = useState<{ busy: boolean; notes: string[]; error: string | null }>({ busy: false, notes: [], error: null });
  const [coverUploadProgress, setCoverUploadProgress] = useState<number | null>(null);
  const [coverMessage, setCoverMessage] = useState<string | null>(null);
  const [overlayUploadPrefix, setOverlayUploadPrefix] = useState('');
  const [overlayUploadProgress, setOverlayUploadProgress] = useState<number | null>(null);
  const [overlayMessage, setOverlayMessage] = useState<string | null>(null);
  /** The picked overlay file, shown straight away from the phone while (and after) it uploads. */
  const [overlayLocal, setOverlayLocal] = useState<{ url: string; kind: ClipOverlayKind } | null>(null);
  const [overlayDuration, setOverlayDuration] = useState(0);
  const [libraryState, setLibraryState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [libraryMessage, setLibraryMessage] = useState<string | null>(null);
  const [musicDuration, setMusicDuration] = useState(0);
  const [previewingTrackId, setPreviewingTrackId] = useState<string | null>(null);
  const [volumeLocked, setVolumeLocked] = useState(false);

  const [saving, setSaving] = useState(false);
  /** True once the Save request itself failed and we're checking whether the save landed anyway. */
  const [confirmingSave, setConfirmingSave] = useState(false);
  const stopConfirmingRef = useRef(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  /** Which centre lines the video is snapped to while it's being moved — drawn as guides. */
  const [guides, setGuides] = useState<{ x: boolean; y: boolean } | null>(null);

  const videoRef = useRef<HTMLVideoElement>(null);
  const musicRef = useRef<HTMLAudioElement>(null);
  const overlayVideoRef = useRef<HTMLVideoElement>(null);
  const overlayDragRef = useRef<{ pointerId: number; x: number; y: number; startX: number; startY: number } | null>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const backgroundRef = useRef<HTMLCanvasElement>(null);
  const thumbSourceRef = useRef<HTMLVideoElement>(null);
  const thumbCanvasRefs = useRef<(HTMLCanvasElement | null)[]>([]);
  /** Fingers / mouse currently on the video, and where the gesture started. */
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const gestureRef = useRef<{
    moved: boolean;
    startZoom: number;
    startOffsetX: number;
    startOffsetY: number;
    startMid: { x: number; y: number };
    startDistance: number;
  } | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const draggingRef = useRef<'start' | 'end' | null>(null);
  const musicDurationRef = useRef(0);
  musicDurationRef.current = musicDuration;

  const selectedTrack = tracks.find((track) => track.id === edit.musicTrackId) ?? null;
  const clipEnd = edit.trimEnd ?? duration;
  // What will actually be rendered: the render step never produces more than MAX_CLIP_SECONDS.
  const effectiveEnd = duration > 0 ? Math.min(clipEnd, edit.trimStart + MAX_CLIP_SECONDS, duration) : clipEnd;
  const effectiveEndRef = useRef(effectiveEnd);
  effectiveEndRef.current = effectiveEnd;
  const selectedSeconds = Math.max(0, effectiveEnd - edit.trimStart);
  const dirty = JSON.stringify(edit) !== JSON.stringify(initialEdit);

  const update = useCallback((patch: Partial<ClipEdit>) => setEdit((previous) => ({ ...previous, ...patch })), []);
  /** Repaints the blurred background from the current video frame; replaced each render with one that knows the latest frame shape. */
  const drawBackgroundRef = useRef<() => void>(() => undefined);

  // ---- playback -----------------------------------------------------------

  /** Puts the song at the position matching the video's playhead (song start offset + time into the trimmed clip), wrapping if the song is shorter — the same loop the render step does. */
  const syncMusic = useCallback(() => {
    const video = videoRef.current;
    const music = musicRef.current;
    if (!video || !music || !editRef.current.musicTrackId) return;
    // Deleted parts don't count: the song runs on through the finished video.
    let position = editRef.current.musicStart + finishedTime(video.currentTime, editRef.current.trimStart, editRef.current.cuts);
    if (musicDurationRef.current > 0) position %= musicDurationRef.current;
    try {
      music.currentTime = position;
    } catch {
      // Not seekable yet (metadata still loading) — it starts from wherever it is.
    }
  }, []);

  const stopTrackPreview = useCallback(() => {
    previewAudioRef.current?.pause();
    setPreviewingTrackId(null);
  }, []);

  const pause = useCallback(() => {
    videoRef.current?.pause();
    musicRef.current?.pause();
    setPlaying(false);
  }, []);

  const play = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    stopTrackPreview();
    if (video.currentTime < editRef.current.trimStart || video.currentTime >= effectiveEndRef.current - 0.05) {
      video.currentTime = editRef.current.trimStart;
    }
    // Start after any deleted part the playhead is sitting in.
    const from = skipCuts(video.currentTime, editRef.current.cuts);
    if (from !== video.currentTime) video.currentTime = from < effectiveEndRef.current - 0.05 ? from : skipCuts(editRef.current.trimStart, editRef.current.cuts);
    syncMusic();
    // Both started inside the same tap, which is what lets a phone browser play the song as well as the video.
    void video.play().catch(() => setPlaying(false));
    if (editRef.current.musicTrackId) void musicRef.current?.play().catch(() => undefined);
    setPlaying(true);
  }, [stopTrackPreview, syncMusic]);

  const seekTo = useCallback(
    (seconds: number) => {
      const video = videoRef.current;
      if (!video) return;
      const target = Math.min(Math.max(0, seconds), Math.max(0, (video.duration || 0) - 0.05));
      video.currentTime = target;
      setCurrentTime(target);
      if (!video.paused) syncMusic();
    },
    [syncMusic],
  );

  // Smooth playhead + loop back at the end of the selected range.
  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    const tick = () => {
      const video = videoRef.current;
      if (video) {
        if (video.currentTime >= effectiveEndRef.current - 0.03 || video.ended) {
          video.currentTime = skipCuts(editRef.current.trimStart, editRef.current.cuts);
          syncMusic();
          if (video.paused) void video.play().catch(() => undefined);
        } else if (isCut(video.currentTime, editRef.current.cuts)) {
          // Jump over a deleted part, as the saved video will.
          const next = skipCuts(video.currentTime, editRef.current.cuts);
          video.currentTime = next < effectiveEndRef.current - 0.03 ? next : skipCuts(editRef.current.trimStart, editRef.current.cuts);
          syncMusic();
        }
        setCurrentTime(video.currentTime);
        drawBackgroundRef.current();
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, syncMusic]);

  // Live volumes. A phone browser may ignore `volume` (see volumeLocked), but muting always works.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = edit.originalVolume === 0;
    video.volume = edit.originalVolume;
  }, [edit.originalVolume]);
  useEffect(() => {
    if (musicRef.current) musicRef.current.volume = edit.musicVolume;
  }, [edit.musicVolume, selectedTrack?.id]);

  // A newly chosen song joins in straight away if the clip is already playing.
  useEffect(() => {
    const music = musicRef.current;
    if (!music) return;
    if (!selectedTrack) {
      music.pause();
      return;
    }
    if (playing) {
      syncMusic();
      void music.play().catch(() => undefined);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedTrack?.id, edit.musicStart]);

  // ---- screen setup ---------------------------------------------------------

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeButtonRef.current?.focus();
    const probe = document.createElement('audio');
    probe.volume = 0.5;
    setVolumeLocked(probe.volume !== 0.5);
    return () => {
      document.body.style.overflow = previousOverflow;
      previewAudioRef.current?.pause();
    };
  }, []);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    // clientWidth includes the stage's side padding; the video has to fit inside it, not over it.
    const measure = () => {
      const style = getComputedStyle(stage);
      setStageSize({
        width: stage.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
        height: stage.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom),
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let cancelled = false;
    listMusicTracks()
      .then((result) => {
        if (cancelled) return;
        setTracks(result.tracks);
        setUploadPrefix(result.uploadPrefix);
        setCoverUploadPrefix(result.coverUploadPrefix);
        setOverlayUploadPrefix(result.overlayUploadPrefix);
        setLibraryState('ready');
        // A song that was on this clip but has since been deleted from the library can't be used again.
        setEdit((previous) =>
          previous.musicTrackId && !result.tracks.some((track) => track.id === previous.musicTrackId)
            ? { ...previous, musicTrackId: null, musicTrackName: null }
            : previous,
        );
      })
      .catch(() => {
        if (!cancelled) setLibraryState('error');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const requestClose = useCallback(() => {
    if (saving) return;
    if (dirty && !window.confirm('Close without saving your changes?')) return;
    onClose();
  }, [dirty, onClose, saving]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (panel) setPanel(null);
      else requestClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [panel, requestClose]);

  // ---- trim -----------------------------------------------------------------

  const setTrim = useCallback(
    (start: number, end: number) => {
      if (duration <= 0) return;
      let nextStart = Math.min(Math.max(0, start), duration - MIN_CLIP_SECONDS);
      let nextEnd = Math.min(Math.max(nextStart + MIN_CLIP_SECONDS, end), duration);
      if (nextEnd - nextStart > MAX_CLIP_SECONDS) {
        // Whichever edge was just moved wins; the other follows to keep the selection inside the limit.
        if (start !== editRef.current.trimStart) nextEnd = nextStart + MAX_CLIP_SECONDS;
        else nextStart = nextEnd - MAX_CLIP_SECONDS;
      }
      nextStart = roundTenth(nextStart);
      nextEnd = roundTenth(nextEnd);
      update({ trimStart: nextStart, trimEnd: nextEnd >= duration - 0.05 ? null : nextEnd });
    },
    [duration, update],
  );

  const timeFromPointer = useCallback(
    (clientX: number) => {
      const strip = stripRef.current;
      if (!strip || duration <= 0) return 0;
      const rect = strip.getBoundingClientRect();
      return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)) * duration;
    },
    [duration],
  );

  const onHandleDown = (edge: 'start' | 'end') => (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    draggingRef.current = edge;
    pause();
  };
  const onHandleMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const edge = draggingRef.current;
    if (!edge) return;
    const time = timeFromPointer(event.clientX);
    if (edge === 'start') {
      setTrim(time, effectiveEndRef.current);
      seekTo(Math.min(time, effectiveEndRef.current - MIN_CLIP_SECONDS));
    } else {
      setTrim(editRef.current.trimStart, time);
      seekTo(Math.max(time - 0.1, editRef.current.trimStart));
    }
  };
  const onHandleUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = null;
    event.currentTarget.releasePointerCapture(event.pointerId);
    seekTo(editRef.current.trimStart);
  };

  // ---- music library ----------------------------------------------------------

  const selectTrack = (track: MusicTrackView | null) => {
    stopTrackPreview();
    setMusicDuration(0);
    update({ musicTrackId: track?.id ?? null, musicTrackName: track?.name ?? null, musicStart: 0 });
  };

  const toggleTrackPreview = (track: MusicTrackView) => {
    if (previewingTrackId === track.id) {
      stopTrackPreview();
      return;
    }
    pause();
    const audio = previewAudioRef.current ?? new Audio();
    previewAudioRef.current = audio;
    audio.src = track.url;
    audio.onended = () => setPreviewingTrackId(null);
    void audio.play().catch(() => setPreviewingTrackId(null));
    setPreviewingTrackId(track.id);
  };

  const handleUpload = async (file: File | undefined) => {
    if (!file || !uploadPrefix) return;
    if (file.size > MAX_MUSIC_UPLOAD_BYTES) {
      setLibraryMessage('That file is over 60 MB — please pick a smaller one.');
      return;
    }
    setLibraryMessage(null);
    setUploadProgress(0);
    try {
      const safeName = file.name.replace(/[^a-zA-Z0-9._-]+/g, '-').slice(-80) || 'track.mp3';
      const blob = await upload(`${uploadPrefix}/${safeName}`, file, {
        access: 'public',
        handleUploadUrl: '/api/music/upload',
        onUploadProgress: ({ percentage }) => setUploadProgress(Math.round(percentage)),
      });
      const result = await registerMusicTrack(file.name, blob.url);
      if (result.error || !result.track) {
        setLibraryMessage(result.error ?? 'The upload could not be saved.');
        return;
      }
      setTracks((previous) => [result.track!, ...previous]);
      selectTrack(result.track);
    } catch (err) {
      setLibraryMessage(
        err instanceof Error && /content type/i.test(err.message)
          ? 'That file type isn’t supported — use an MP3, M4A, WAV, or a video with the sound you want.'
          : 'The upload didn’t finish. Check your connection and try again.',
      );
    } finally {
      setUploadProgress(null);
    }
  };

  // ---- colour ---------------------------------------------------------------

  const setColor = (patch: Partial<ClipColorSettings>) => update({ ...patch, look: 'custom' });

  const handleTouchUp = async () => {
    setTouchUp({ busy: true, notes: [], error: null });
    try {
      const result = await suggestClipTouchUp(contentItemId);
      if ('error' in result && result.error) {
        setTouchUp({ busy: false, notes: [], error: result.error });
        return;
      }
      if ('color' in result && result.color) {
        update({ ...result.color, look: 'custom' });
        setTouchUp({ busy: false, notes: result.notes ?? [], error: null });
      }
    } catch {
      setTouchUp({ busy: false, notes: [], error: 'AI touch up didn’t answer. Check your connection and try again.' });
    }
  };

  // ---- cover ----------------------------------------------------------------

  const handleCoverUpload = async (file: File | undefined) => {
    if (!file || !coverUploadPrefix) return;
    if (file.size > MAX_COVER_UPLOAD_BYTES) {
      setCoverMessage('That picture is over 20 MB — please pick a smaller one.');
      return;
    }
    setCoverMessage(null);
    setCoverUploadProgress(0);
    try {
      const safeName = file.name.replace(/[^a-zA-Z0-9._-]+/g, '-').slice(-80) || 'cover.jpg';
      const blob = await upload(`${coverUploadPrefix}/${safeName}`, file, {
        access: 'public',
        handleUploadUrl: '/api/cover/upload',
        onUploadProgress: ({ percentage }) => setCoverUploadProgress(Math.round(percentage)),
      });
      update({ coverMode: 'upload', coverUploadUrl: blob.url });
    } catch (err) {
      setCoverMessage(
        err instanceof Error && /content type/i.test(err.message)
          ? 'Use a JPG, PNG or WebP picture.'
          : 'The upload didn’t finish. Check your connection and try again.',
      );
    } finally {
      setCoverUploadProgress(null);
    }
  };

  // ---- overlay (picture in picture) -------------------------------------------

  const handleOverlayUpload = async (file: File | undefined) => {
    if (!file || !overlayUploadPrefix) return;
    if (file.size > MAX_OVERLAY_UPLOAD_BYTES) {
      setOverlayMessage('That file is over 100 MB — please pick a smaller one.');
      return;
    }
    const kind: ClipOverlayKind = file.type.startsWith('image/') ? 'image' : 'video';
    const localUrl = URL.createObjectURL(file);
    setOverlayMessage(null);
    setOverlayDuration(0);
    setOverlayLocal({ url: localUrl, kind });
    setOverlayUploadProgress(0);
    try {
      const safeName = file.name.replace(/[^a-zA-Z0-9._-]+/g, '-').slice(-80) || (kind === 'image' ? 'overlay.jpg' : 'overlay.mp4');
      const blob = await upload(`${overlayUploadPrefix}/${safeName}`, file, {
        access: 'public',
        handleUploadUrl: '/api/overlay/upload',
        onUploadProgress: ({ percentage }) => setOverlayUploadProgress(Math.round(percentage)),
      });
      update({ overlayUrl: blob.url, overlayKind: kind });
    } catch (err) {
      setOverlayLocal(null);
      URL.revokeObjectURL(localUrl);
      setOverlayMessage(
        err instanceof Error && /content type/i.test(err.message)
          ? 'Use an MP4, MOV or WebM video, or a JPG, PNG or WebP photo.'
          : 'The upload didn’t finish. Check your connection and try again.',
      );
    } finally {
      setOverlayUploadProgress(null);
    }
  };

  const removeOverlay = () => {
    if (overlayLocal) URL.revokeObjectURL(overlayLocal.url);
    setOverlayLocal(null);
    setOverlayDuration(0);
    update({ overlayUrl: null, overlayKind: null, overlayStart: 0, overlayEnd: null });
  };

  const handleDeleteTrack = async (track: MusicTrackView) => {
    if (!window.confirm(`Remove “${track.name}” from your music library? Videos already saved with it keep their music.`)) return;
    if (previewingTrackId === track.id) stopTrackPreview();
    const result = await deleteMusicTrack(track.id);
    if (result.error) {
      setLibraryMessage(result.error);
      return;
    }
    setTracks((previous) => previous.filter((item) => item.id !== track.id));
    if (editRef.current.musicTrackId === track.id) selectTrack(null);
  };

  // ---- save -----------------------------------------------------------------

  /**
   * The reply to Save can go missing even when the save worked — a long
   * render, a phone that locked, a dropped connection. Before telling the
   * person it failed, keep asking the server whether this exact edit landed.
   */
  const confirmSaveLanded = async (sent: ClipEdit): Promise<boolean> => {
    setConfirmingSave(true);
    stopConfirmingRef.current = false;
    const until = Date.now() + SAVE_CHECK_MS;
    while (Date.now() < until && !stopConfirmingRef.current) {
      try {
        if ((await checkClipEditLanded(contentItemId, sent)).landed) return true;
      } catch {
        // Still offline — try again shortly.
      }
      // Wait before asking again, a second at a time so "Stop waiting" answers quickly.
      for (let waited = 0; waited < SAVE_CHECK_EVERY_MS && !stopConfirmingRef.current; waited += 1000) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
    return false;
  };

  const handleSave = async () => {
    pause();
    stopTrackPreview();
    setSaving(true);
    setConfirmingSave(false);
    setSaveError(null);
    const sent: ClipEdit = {
      ...edit,
      trimEnd: duration > 0 && effectiveEnd >= duration - 0.05 ? null : roundTenth(effectiveEnd),
      musicTrackName: selectedTrack?.name ?? null,
    };
    try {
      const result = await saveClipEdit(contentItemId, sent);
      if (result.error) {
        setSaveError(result.error);
        setSaving(false);
        return;
      }
      // Full reload so the approval card shows the newly rendered file, not a cached preview.
      window.location.reload();
    } catch {
      if (await confirmSaveLanded(sent)) {
        window.location.reload();
        return;
      }
      setConfirmingSave(false);
      setSaveError(
        stopConfirmingRef.current
          ? 'Stopped waiting. If the video was still being made, it may still appear — reload the page to check, or press Save again.'
          : 'Saving didn’t finish — your changes are still here. Check your connection and press Save again.',
      );
      setSaving(false);
    }
  };

  // ---- layout numbers -------------------------------------------------------

  // The frame is the finished video's shape — the clip's own, or the chosen
  // fixed shape — and the video sits inside it at the chosen zoom/position.
  const frameAspect = edit.frame === 'original' ? videoSize.width / videoSize.height : FRAME_ASPECT[edit.frame];
  const frame = fitInside({ width: frameAspect, height: 1 }, stageSize);
  const box = videoBoxInFrame(videoSize, frame, edit);
  const covers = frame.width > 0 && videoCoversFrame(box, frame);
  const colorCss = colorCssFilter(edit);
  const warmthTint = (() => {
    if (Math.abs(edit.warmth) < 0.005) return null;
    const [r, g, b] = warmthMultipliers(edit.warmth);
    return `rgb(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)})`;
  })();
  const showBackground = !covers && edit.background === 'blur';
  const backgroundSize = { width: 64, height: Math.max(8, Math.round(64 / frameAspect)) };

  drawBackgroundRef.current = () => {
    const canvas = backgroundRef.current;
    const video = videoRef.current;
    if (!canvas || !video || video.readyState < 2 || !video.videoWidth) return;
    const context = canvas.getContext('2d');
    if (!context) return;
    // Cover the small canvas; CSS blurs and stretches it to the frame.
    const scale = Math.max(canvas.width / video.videoWidth, canvas.height / video.videoHeight);
    const width = video.videoWidth * scale;
    const height = video.videoHeight * scale;
    try {
      context.drawImage(video, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
    } catch {
      // Some browsers refuse to draw a frame that isn't decoded yet — it stays dark until the next one.
    }
  };

  /** Keeps the video at least partly in view: its centre can't go further than half its own size past the frame edge. */
  const clampOffsets = (zoom: number, offsetX: number, offsetY: number) => {
    const drawn = videoBoxInFrame(videoSize, frame, { zoom, offsetX: 0, offsetY: 0 });
    const limitX = Math.min(MAX_OFFSET, frame.width > 0 ? 0.5 + drawn.width / (2 * frame.width) - 0.1 : 0);
    const limitY = Math.min(MAX_OFFSET, frame.height > 0 ? 0.5 + drawn.height / (2 * frame.height) - 0.1 : 0);
    return {
      offsetX: Math.min(limitX, Math.max(-limitX, offsetX)),
      offsetY: Math.min(limitY, Math.max(-limitY, offsetY)),
    };
  };

  const setFraming = (zoom: number, offsetX: number, offsetY: number, snap = false) => {
    const nextZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
    let { offsetX: x, offsetY: y } = clampOffsets(nextZoom, offsetX, offsetY);
    const snapX = snap && Math.abs(x) < SNAP_FRACTION;
    const snapY = snap && Math.abs(y) < SNAP_FRACTION;
    if (snapX) x = 0;
    if (snapY) y = 0;
    if (snap) setGuides({ x: snapX, y: snapY });
    update({ zoom: Math.round(nextZoom * 1000) / 1000, offsetX: Math.round(x * 10000) / 10000, offsetY: Math.round(y * 10000) / 10000 });
  };

  const fitVideo = () => setFraming(1, 0, 0);
  const fillVideo = () => setFraming(frame.width > 0 ? fillZoom(videoSize, frame) : 1, 0, 0);

  const pointerInFrame = (event: { clientX: number; clientY: number }) => {
    const rect = frameRef.current?.getBoundingClientRect();
    return rect ? { x: event.clientX - rect.left, y: event.clientY - rect.top } : { x: event.clientX, y: event.clientY };
  };

  const startGesture = () => {
    const points = [...pointersRef.current.values()];
    const mid = points.length >= 2 ? { x: (points[0].x + points[1].x) / 2, y: (points[0].y + points[1].y) / 2 } : points[0];
    const distance = points.length >= 2 ? Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y) : 0;
    gestureRef.current = {
      moved: gestureRef.current?.moved ?? false,
      startZoom: editRef.current.zoom,
      startOffsetX: editRef.current.offsetX,
      startOffsetY: editRef.current.offsetY,
      startMid: mid,
      startDistance: distance,
    };
  };

  const onFramePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (duration <= 0 || frame.width <= 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    pointersRef.current.set(event.pointerId, pointerInFrame(event));
    if (pointersRef.current.size > 2) return;
    if (pointersRef.current.size === 2 && gestureRef.current) gestureRef.current.moved = true;
    startGesture();
  };

  const onFramePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || !pointersRef.current.has(event.pointerId)) return;
    pointersRef.current.set(event.pointerId, pointerInFrame(event));
    const points = [...pointersRef.current.values()].slice(0, 2);
    const mid = points.length === 2 ? { x: (points[0].x + points[1].x) / 2, y: (points[0].y + points[1].y) / 2 } : points[0];
    if (!gesture.moved && Math.hypot(mid.x - gesture.startMid.x, mid.y - gesture.startMid.y) < DRAG_THRESHOLD_PX) return;
    if (!gesture.moved) {
      gesture.moved = true;
      pause();
    }
    let zoom = gesture.startZoom;
    if (points.length === 2 && gesture.startDistance > 0) {
      zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, gesture.startZoom * (Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y) / gesture.startDistance)));
    }
    // Keep the spot that was under the fingers under the fingers: the video's
    // centre moves with the fingers and scales away from them.
    const ratio = zoom / gesture.startZoom;
    const startCentreX = frame.width / 2 + gesture.startOffsetX * frame.width;
    const startCentreY = frame.height / 2 + gesture.startOffsetY * frame.height;
    const centreX = mid.x - (gesture.startMid.x - startCentreX) * ratio;
    const centreY = mid.y - (gesture.startMid.y - startCentreY) * ratio;
    setFraming(zoom, (centreX - frame.width / 2) / frame.width, (centreY - frame.height / 2) / frame.height, true);
  };

  const onFramePointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!pointersRef.current.has(event.pointerId)) return;
    pointersRef.current.delete(event.pointerId);
    const gesture = gestureRef.current;
    if (pointersRef.current.size > 0) {
      // One finger lifted from a pinch: carry on moving with the other.
      startGesture();
      return;
    }
    gestureRef.current = null;
    setGuides(null);
    // A tap that didn't move anything plays / pauses, as before.
    if (gesture && !gesture.moved && event.type === 'pointerup') {
      if (playing) pause();
      else play();
    }
  };

  const onFrameWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    if (duration <= 0 || frame.width <= 0) return;
    const point = pointerInFrame(event);
    const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, edit.zoom * Math.exp(-event.deltaY * 0.0015)));
    const ratio = zoom / edit.zoom;
    const centreX = point.x - (point.x - (frame.width / 2 + edit.offsetX * frame.width)) * ratio;
    const centreY = point.y - (point.y - (frame.height / 2 + edit.offsetY * frame.height)) * ratio;
    setFraming(zoom, (centreX - frame.width / 2) / frame.width, (centreY - frame.height / 2) / frame.height);
  };
  const sizing = TEXT_SIZING[edit.textSize];
  const fontPx = Math.min(frame.width, frame.height) * sizing.fraction;
  const textLines = edit.text ? wrapTextLines(edit.text, sizing.wrapColumns) : [];
  const textEnd = edit.textWholeClip ? effectiveEnd : Math.min(edit.trimStart + TEXT_INTRO_SECONDS, effectiveEnd);
  const textVisible = textLines.length > 0 && currentTime >= edit.trimStart - 0.05 && currentTime <= textEnd;
  const percent = (seconds: number) => (duration > 0 ? `${(Math.min(Math.max(seconds, 0), duration) / duration) * 100}%` : '0%');
  const widthPercent = (from: number, to: number) => (duration > 0 ? `${(Math.max(0, to - from) / duration) * 100}%` : '100%');
  const thumbnailTimes = useMemo(
    () => (duration > 0 ? Array.from({ length: THUMBNAIL_COUNT }, (_, index) => ((index + 0.5) / THUMBNAIL_COUNT) * duration) : []),
    [duration],
  );
  const muted = edit.originalVolume === 0;

  // ---- split / delete -------------------------------------------------------
  // Splits and deleted parts are kept in the clip's own seconds; the finished
  // video is what is left once the deleted parts are taken out.
  const finishedLength = finishedTime(effectiveEnd, edit.trimStart, edit.cuts);
  const finishedNow = finishedTime(Math.min(Math.max(currentTime, edit.trimStart), effectiveEnd), edit.trimStart, edit.cuts);
  const parts = useMemo(() => splitParts(edit.trimStart, effectiveEnd, edit.splits), [edit.trimStart, effectiveEnd, edit.splits]);
  const partDeleted = (part: ClipRange) => isCut((part.start + part.end) / 2, edit.cuts);
  const currentPartIndex = Math.max(0, parts.findIndex((part) => currentTime >= part.start - 0.001 && currentTime < part.end - 0.001));
  const currentPart = parts[currentPartIndex] ?? null;
  const keptPartCount = parts.filter((part) => !partDeleted(part)).length;
  const canSplitHere =
    duration > 0 &&
    edit.splits.length < MAX_SPLITS &&
    currentPart != null &&
    currentTime - currentPart.start >= MIN_PART_SECONDS &&
    currentPart.end - currentTime >= MIN_PART_SECONDS;

  const splitHere = () => {
    const at = roundTenth(videoRef.current?.currentTime ?? currentTime);
    pause();
    update({ splits: [...edit.splits, at].sort((a, b) => a - b) });
  };
  const toggleDeletePart = (part: ClipRange) => {
    pause();
    if (partDeleted(part)) update({ cuts: withoutRange(edit.cuts, part.start, part.end) });
    else update({ cuts: [...withoutRange(edit.cuts, part.start, part.end), { start: part.start, end: part.end }].sort((a, b) => a.start - b.start) });
  };

  // ---- overlay ----------------------------------------------------------------
  const overlaySrc = overlayLocal?.url ?? edit.overlayUrl;
  const overlayKind = overlayLocal?.kind ?? edit.overlayKind;
  const overlayUntil = edit.overlayEnd ?? finishedLength;
  const overlayInTime =
    finishedNow >= edit.overlayStart - 0.05 &&
    finishedNow <= overlayUntil + 0.05 &&
    (overlayKind !== 'video' || overlayDuration <= 0 || finishedNow - edit.overlayStart <= overlayDuration + 0.05);
  const overlayShown = Boolean(overlaySrc && overlayKind) && (overlayInTime || panel === 'overlay');

  // Keep the overlay video at the matching moment, playing along with the clip (always silent).
  useEffect(() => {
    const overlay = overlayVideoRef.current;
    if (!overlay) return;
    const target = finishedNow - edit.overlayStart;
    if (!overlayInTime || target < 0) {
      if (!overlay.paused) overlay.pause();
      if (target < 0 && overlay.currentTime !== 0) overlay.currentTime = 0;
      return;
    }
    if (Math.abs(overlay.currentTime - target) > (playing ? 0.3 : 0.04)) {
      try {
        overlay.currentTime = overlay.duration ? Math.min(target, overlay.duration - 0.05) : target;
      } catch {
        // Not ready yet.
      }
    }
    if (playing && overlay.paused) void overlay.play().catch(() => undefined);
    if (!playing && !overlay.paused) overlay.pause();
  }, [finishedNow, playing, overlayInTime, edit.overlayStart, overlaySrc]);

  const onOverlayPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    event.stopPropagation();
    if (frame.width <= 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    overlayDragRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, startX: edit.overlayX, startY: edit.overlayY };
    pause();
  };
  const onOverlayPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = overlayDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    event.stopPropagation();
    let x = drag.startX + (event.clientX - drag.x) / frame.width;
    let y = drag.startY + (event.clientY - drag.y) / frame.height;
    // Snap to the middle lines, like the main video.
    if (Math.abs(x - 0.5) < SNAP_FRACTION * 2) x = 0.5;
    if (Math.abs(y - 0.5) < SNAP_FRACTION * 2) y = 0.5;
    update({ overlayX: Math.round(Math.min(1, Math.max(0, x)) * 1000) / 1000, overlayY: Math.round(Math.min(1, Math.max(0, y)) * 1000) / 1000 });
  };
  const onOverlayPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = overlayDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    event.stopPropagation();
    overlayDragRef.current = null;
    if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < DRAG_THRESHOLD_PX) setPanel('overlay');
  };

  // Repaint the blurred background whenever the frame changes shape or size.
  useEffect(() => {
    if (showBackground) drawBackgroundRef.current();
  }, [showBackground, backgroundSize.width, backgroundSize.height, frame.width, frame.height]);

  // iPhone Safari zooms the whole page on a pinch unless its own gesture event is stopped.
  useEffect(() => {
    const element = frameRef.current;
    if (!element) return;
    const stop = (event: Event) => event.preventDefault();
    element.addEventListener('gesturestart', stop);
    element.addEventListener('gesturechange', stop);
    return () => {
      element.removeEventListener('gesturestart', stop);
      element.removeEventListener('gesturechange', stop);
    };
  }, [frame.width > 0]);

  // Timeline pictures: one hidden copy of the clip steps through the
  // thumbnail times and paints each frame onto its own little canvas.
  // (A row of separate <video> elements shows black on iPhone.)
  useEffect(() => {
    const source = thumbSourceRef.current;
    if (!source || thumbnailTimes.length === 0) return;
    let cancelled = false;
    let index = 0;
    const paint = () => {
      const canvas = thumbCanvasRefs.current[index];
      const context = canvas?.getContext('2d');
      if (canvas && context && source.videoWidth) {
        const scale = Math.max(canvas.width / source.videoWidth, canvas.height / source.videoHeight);
        const width = source.videoWidth * scale;
        const height = source.videoHeight * scale;
        try {
          context.drawImage(source, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
        } catch {
          // Leave this one dark.
        }
      }
    };
    const next = () => {
      if (cancelled || index >= thumbnailTimes.length) return;
      source.currentTime = thumbnailTimes[index];
    };
    const onSeeked = () => {
      if (cancelled) return;
      paint();
      index += 1;
      next();
    };
    const begin = () => {
      if (cancelled) return;
      source.removeEventListener('loadeddata', begin);
      next();
    };
    source.addEventListener('seeked', onSeeked);
    if (source.readyState >= 2) begin();
    else {
      source.addEventListener('loadeddata', begin);
      // iPhone only loads a video's pictures once it has been asked to play; muted, that's allowed.
      void source
        .play()
        .then(() => source.pause())
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
      source.removeEventListener('seeked', onSeeked);
      source.removeEventListener('loadeddata', begin);
    };
  }, [thumbnailTimes]);

  const frameActive = panel === 'frame' || guides !== null;

  return (
    <div className="ce-root" role="dialog" aria-modal="true" aria-label={`Edit video: ${topic}`}>
      <header className="ce-top">
        <button type="button" ref={closeButtonRef} className="ce-icon-btn" onClick={requestClose} aria-label="Close editor">
          ✕
        </button>
        <div className="ce-title">{topic}</div>
        <button type="button" className="ce-save" onClick={handleSave} disabled={saving || duration <= 0 || overlayUploadProgress != null}>
          Save
        </button>
      </header>

      {saveError && (
        <div className="ce-error" role="alert">
          {saveError}
        </div>
      )}

      <div className="ce-stage" ref={stageRef}>
        <div
          className={`ce-frame${frameActive ? ' is-active' : ''}`}
          ref={frameRef}
          style={{ width: frame.width, height: frame.height }}
          onPointerDown={onFramePointerDown}
          onPointerMove={onFramePointerMove}
          onPointerUp={onFramePointerUp}
          onPointerCancel={onFramePointerUp}
          onWheel={onFrameWheel}
          aria-label="Video preview. Tap to play or pause; drag to move it; pinch to zoom."
        >
          {showBackground && (
            <canvas
              ref={backgroundRef}
              className="ce-bg"
              style={colorCss ? { filter: `blur(14px) brightness(0.85) ${colorCss}` } : undefined}
              width={backgroundSize.width}
              height={backgroundSize.height}
              aria-hidden="true"
            />
          )}
          {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
          <video
            ref={videoRef}
            className="ce-video"
            src={rawAssetPath}
            playsInline
            preload="auto"
            style={{ left: box.left, top: box.top, width: box.width, height: box.height, filter: colorCss || undefined }}
            onSeeked={() => drawBackgroundRef.current()}
            onLoadedData={() => drawBackgroundRef.current()}
            onLoadedMetadata={(event) => {
              const video = event.currentTarget;
              setDuration(video.duration);
              if (video.videoWidth && video.videoHeight) setVideoSize({ width: video.videoWidth, height: video.videoHeight });
              video.muted = editRef.current.originalVolume === 0;
              video.volume = editRef.current.originalVolume;
              // Stored trim from an earlier save can't run past this file's real length.
              const start = Math.min(editRef.current.trimStart, Math.max(0, video.duration - MIN_CLIP_SECONDS));
              const end = editRef.current.trimEnd != null && editRef.current.trimEnd < video.duration ? editRef.current.trimEnd : null;
              if (start !== editRef.current.trimStart || end !== editRef.current.trimEnd) update({ trimStart: start, trimEnd: end });
              if (start > 0) video.currentTime = start;
            }}
            onPause={() => {
              // The system paused it (call, tab switch…) — keep the song and the button in step.
              if (!videoRef.current?.ended) {
                musicRef.current?.pause();
                setPlaying(false);
              }
            }}
          />
          {warmthTint && <div className="ce-warmth" style={{ background: warmthTint }} aria-hidden="true" />}
          {overlaySrc && overlayKind && (
            <div
              className={`ce-overlay${panel === 'overlay' ? ' is-active' : ''}${overlayInTime ? '' : ' is-off'}`}
              style={{
                left: edit.overlayX * frame.width,
                top: edit.overlayY * frame.height,
                width: edit.overlayWidth * frame.width,
                visibility: overlayShown ? 'visible' : 'hidden',
              }}
              onPointerDown={onOverlayPointerDown}
              onPointerMove={onOverlayPointerMove}
              onPointerUp={onOverlayPointerUp}
              onPointerCancel={onOverlayPointerUp}
              aria-label="Overlay. Drag it to move it."
            >
              {overlayKind === 'image' ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={overlaySrc} alt="" draggable={false} />
              ) : (
                // eslint-disable-next-line jsx-a11y/media-has-caption
                <video
                  ref={overlayVideoRef}
                  src={overlaySrc}
                  muted
                  playsInline
                  preload="auto"
                  onLoadedMetadata={(event) => setOverlayDuration(Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0)}
                />
              )}
            </div>
          )}
          {textVisible && (
            <div
              className={`ce-text ce-text-${edit.textPosition}`}
              style={{
                fontSize: fontPx,
                WebkitTextStroke: `${fontPx * 0.18}px #000`,
                ...(edit.textPosition === 'top' ? { top: `${TEXT_MARGIN_V.top * 100}%` } : {}),
                ...(edit.textPosition === 'bottom' ? { bottom: `${TEXT_MARGIN_V.bottom * 100}%` } : {}),
              }}
            >
              {textLines.map((line, index) => (
                <div key={index}>{line}</div>
              ))}
            </div>
          )}
          {guides?.x && <div className="ce-guide ce-guide-v" aria-hidden="true" />}
          {guides?.y && <div className="ce-guide ce-guide-h" aria-hidden="true" />}
          {frameActive && (
            <div
              className="ce-outline"
              aria-hidden="true"
              style={{ left: box.left, top: box.top, width: box.width, height: box.height }}
            />
          )}
          {duration <= 0 && <div className="ce-loading">Loading your clip…</div>}
        </div>
      </div>
      {/* Hidden copy used only to paint the timeline pictures. */}
      {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
      <video ref={thumbSourceRef} className="ce-thumb-source" src={rawAssetPath} muted playsInline preload="auto" tabIndex={-1} aria-hidden="true" />

      {selectedTrack && (
        // eslint-disable-next-line jsx-a11y/media-has-caption
        <audio
          ref={musicRef}
          src={selectedTrack.url}
          preload="auto"
          loop
          onLoadedMetadata={(event) => {
            setMusicDuration(Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0);
            event.currentTarget.volume = editRef.current.musicVolume;
          }}
        />
      )}

      <div className="ce-transport">
        <span className="ce-time">
          {formatTime(finishedNow)} <span className="ce-dim">/ {formatTime(finishedLength)}</span>
        </span>
        <button
          type="button"
          className="ce-play"
          onClick={() => (playing ? pause() : play())}
          disabled={duration <= 0}
          aria-label={playing ? 'Pause' : 'Play'}
        >
          {playing ? '❚❚' : '▶'}
        </button>
        <span className="ce-time ce-time-right ce-dim">
          {duration > MAX_CLIP_SECONDS ? `max ${MAX_CLIP_SECONDS}s` : ''}
        </span>
      </div>

      <div className="ce-timeline" hidden={panel !== null}>
        <div className="ce-row-head">
          <button
            type="button"
            className={`ce-chip${muted ? ' is-on' : ''}`}
            aria-pressed={muted}
            onClick={() => update({ originalVolume: muted ? 1 : 0 })}
          >
            {muted ? '🔇 Clip audio muted' : '🔊 Mute clip audio'}
          </button>
          <span className="ce-dim ce-small">
            {duration > 0 ? `${formatTenths(edit.trimStart)} – ${formatTenths(effectiveEnd)}` : ''}
          </span>
        </div>

        <div className="ce-lane">
          <div
            className="ce-strip"
            ref={stripRef}
            onClick={(event) => {
              if (draggingRef.current) return;
              seekTo(timeFromPointer(event.clientX));
            }}
          >
            <div className="ce-thumbs" aria-hidden="true">
              {thumbnailTimes.map((time, index) => (
                <canvas
                  key={time}
                  ref={(element) => {
                    thumbCanvasRefs.current[index] = element;
                  }}
                  width={96}
                  height={108}
                />
              ))}
            </div>
            <div className="ce-shade" style={{ left: 0, width: percent(edit.trimStart) }} />
            <div className="ce-shade" style={{ left: percent(effectiveEnd), right: 0 }} />
            <div className="ce-selection" style={{ left: percent(edit.trimStart), width: widthPercent(edit.trimStart, effectiveEnd) }}>
              <div
                className="ce-handle ce-handle-start"
                role="slider"
                tabIndex={0}
                aria-label="Trim start"
                aria-valuemin={0}
                aria-valuemax={Math.round(duration)}
                aria-valuenow={Math.round(edit.trimStart)}
                aria-valuetext={formatTenths(edit.trimStart)}
                onPointerDown={onHandleDown('start')}
                onPointerMove={onHandleMove}
                onPointerUp={onHandleUp}
                onPointerCancel={onHandleUp}
                onKeyDown={(event) => {
                  if (event.key === 'ArrowLeft') setTrim(edit.trimStart - 0.5, effectiveEnd);
                  if (event.key === 'ArrowRight') setTrim(edit.trimStart + 0.5, effectiveEnd);
                }}
              />
              <div
                className="ce-handle ce-handle-end"
                role="slider"
                tabIndex={0}
                aria-label="Trim end"
                aria-valuemin={0}
                aria-valuemax={Math.round(duration)}
                aria-valuenow={Math.round(effectiveEnd)}
                aria-valuetext={formatTenths(effectiveEnd)}
                onPointerDown={onHandleDown('end')}
                onPointerMove={onHandleMove}
                onPointerUp={onHandleUp}
                onPointerCancel={onHandleUp}
                onKeyDown={(event) => {
                  if (event.key === 'ArrowLeft') setTrim(edit.trimStart, effectiveEnd - 0.5);
                  if (event.key === 'ArrowRight') setTrim(edit.trimStart, effectiveEnd + 0.5);
                }}
              />
            </div>
            {edit.cuts.map((cut) => (
              <div key={`cut-${cut.start}`} className="ce-cut" style={{ left: percent(cut.start), width: widthPercent(cut.start, cut.end) }} aria-hidden="true" />
            ))}
            {edit.splits.map((time) => (
              <div key={`split-${time}`} className="ce-split-line" style={{ left: percent(time) }} aria-hidden="true" />
            ))}
            <div className="ce-playhead" style={{ left: percent(currentTime) }} />
          </div>
        </div>

        <div className="ce-lane">
          <div className="ce-track-row">
            {selectedTrack ? (
              <button
                type="button"
                className="ce-bar ce-bar-audio"
                style={{ left: percent(edit.trimStart), width: widthPercent(edit.trimStart, effectiveEnd) }}
                onClick={() => setPanel('audio')}
              >
                ♪ {selectedTrack.name}
              </button>
            ) : (
              <button type="button" className="ce-add" onClick={() => setPanel('audio')}>
                ＋ Add audio
              </button>
            )}
          </div>
        </div>

        <div className="ce-lane">
          <div className="ce-track-row">
            {edit.text ? (
              <button
                type="button"
                className="ce-bar ce-bar-text"
                style={{ left: percent(edit.trimStart), width: widthPercent(edit.trimStart, textEnd) }}
                onClick={() => setPanel('text')}
              >
                T {edit.text}
              </button>
            ) : (
              <button type="button" className="ce-add" onClick={() => setPanel('text')}>
                ＋ Add text
              </button>
            )}
          </div>
        </div>
      </div>

      <nav className="ce-toolbar" aria-label="Editing tools" hidden={panel !== null}>
        <button type="button" onClick={() => setPanel('frame')}>
          <span aria-hidden="true">⤢</span>
          Size
        </button>
        <button type="button" onClick={() => setPanel('trim')}>
          <span aria-hidden="true">✂</span>
          Trim
        </button>
        <button type="button" onClick={() => setPanel('split')}>
          <span aria-hidden="true">⫶</span>
          Split
        </button>
        <button type="button" onClick={() => setPanel('audio')}>
          <span aria-hidden="true">♪</span>
          Audio
        </button>
        <button type="button" onClick={() => setPanel('text')}>
          <span aria-hidden="true">T</span>
          Text
        </button>
        <button type="button" onClick={() => setPanel('color')}>
          <span aria-hidden="true">🎨</span>
          Colour
        </button>
        <button type="button" onClick={() => setPanel('overlay')}>
          <span aria-hidden="true">⧉</span>
          Overlay
        </button>
        <button type="button" onClick={() => setPanel('cover')}>
          <span aria-hidden="true">▣</span>
          Cover
        </button>
      </nav>

      {panel && (
        <section className="ce-sheet" aria-label={PANEL_TITLES[panel]}>
          <div className="ce-sheet-head">
            <strong>{PANEL_TITLES[panel]}</strong>
            <button
              type="button"
              className="ce-done"
              onClick={() => {
                stopTrackPreview();
                setPanel(null);
              }}
            >
              Done
            </button>
          </div>

          {panel === 'frame' && (
            <div className="ce-sheet-body">
              <Segmented<ClipFrameShape>
                label="Size"
                value={edit.frame}
                options={[
                  ['9:16', 'Story 9:16'],
                  ['4:5', 'Post 4:5'],
                  ['1:1', 'Square 1:1'],
                  ['original', 'As filmed'],
                ]}
                onChange={(value) => update({ frame: value, zoom: 1, offsetX: 0, offsetY: 0 })}
              />
              <div className="ce-button-row">
                <button type="button" className="ce-ghost" onClick={fitVideo}>
                  Fit
                </button>
                <button type="button" className="ce-ghost" onClick={fillVideo}>
                  Fill
                </button>
                <button type="button" className="ce-ghost" onClick={() => setFraming(edit.zoom, 0, 0)}>
                  Centre
                </button>
              </div>
              <div className="ce-field">
                <div className="ce-field-head">
                  <span>Zoom</span>
                  <span className="ce-dim">{Math.round(edit.zoom * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={Math.round(MIN_ZOOM * 100)}
                  max={Math.round(MAX_ZOOM * 100)}
                  step={5}
                  value={Math.round(edit.zoom * 100)}
                  aria-label="Zoom"
                  onChange={(event) => setFraming(Number(event.target.value) / 100, edit.offsetX, edit.offsetY)}
                />
              </div>
              <Segmented<ClipBackground>
                label={covers ? 'Background (hidden — the video fills the frame)' : 'Background'}
                value={edit.background}
                options={[
                  ['blur', 'Blurred'],
                  ['black', 'Black'],
                ]}
                onChange={(value) => update({ background: value })}
              />
              <div className="ce-note">
                Pinch the video above to zoom, drag it to move it. It snaps to the middle. Tap it to play or pause.
                9:16 is the tall shape for Shorts, Reels, TikTok and Stories.
              </div>
            </div>
          )}

          {panel === 'trim' && (
            <div className="ce-sheet-body">
              <div className="ce-field">
                <div className="ce-field-head">
                  <span>Length</span>
                  <span className="ce-dim">from the start point</span>
                </div>
                <div className="ce-segmented ce-wrap" role="group" aria-label="Video length">
                  {LENGTH_PICKS.map(([seconds, label]) => {
                    const fits = duration <= 0 || seconds <= duration + 0.05;
                    const active = Math.abs(selectedSeconds - Math.min(seconds, duration)) < 0.15 && fits;
                    return (
                      <button
                        key={seconds}
                        type="button"
                        className={active ? 'is-selected' : ''}
                        disabled={!fits}
                        title={fits ? undefined : 'Your clip is shorter than this'}
                        onClick={() => {
                          const start = Math.min(edit.trimStart, Math.max(0, duration - seconds));
                          setTrim(start, start + seconds);
                          seekTo(start);
                        }}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>
              <Stepper
                label="Start"
                value={formatTenths(edit.trimStart)}
                onMinus={() => {
                  setTrim(edit.trimStart - 0.5, effectiveEnd);
                  seekTo(Math.max(0, edit.trimStart - 0.5));
                }}
                onPlus={() => {
                  setTrim(edit.trimStart + 0.5, effectiveEnd);
                  seekTo(edit.trimStart + 0.5);
                }}
              />
              <Stepper
                label="End"
                value={formatTenths(effectiveEnd)}
                onMinus={() => setTrim(edit.trimStart, effectiveEnd - 0.5)}
                onPlus={() => setTrim(edit.trimStart, effectiveEnd + 0.5)}
              />
              <div className="ce-note">
                Video length: {formatTenths(selectedSeconds)}. You can also drag the white handles on the timeline.
                {duration > MAX_CLIP_SECONDS && ` Clips can be up to ${MAX_CLIP_SECONDS} seconds.`}
              </div>
              <button
                type="button"
                className="ce-ghost"
                onClick={() => {
                  update({ trimStart: 0, trimEnd: null });
                  seekTo(0);
                }}
              >
                Use the whole clip
              </button>
            </div>
          )}

          {panel === 'split' && (
            <div className="ce-sheet-body">
              <div className="ce-parts" role="group" aria-label="Parts of the clip">
                {parts.map((part, index) => (
                  <button
                    key={`${part.start}-${part.end}`}
                    type="button"
                    className={`ce-part${partDeleted(part) ? ' is-deleted' : ''}${index === currentPartIndex ? ' is-current' : ''}`}
                    style={{ flexGrow: Math.max(0.01, part.end - part.start) }}
                    onClick={() => seekTo(part.start + Math.min(0.05, (part.end - part.start) / 2))}
                    aria-label={`Part ${index + 1}, ${formatTenths(part.start)} to ${formatTenths(part.end)}${partDeleted(part) ? ', deleted' : ''}`}
                  >
                    {index + 1}
                  </button>
                ))}
                {effectiveEnd > edit.trimStart && (
                  <div
                    className="ce-parts-playhead"
                    style={{ left: `${(Math.min(Math.max(currentTime, edit.trimStart), effectiveEnd) - edit.trimStart) / (effectiveEnd - edit.trimStart) * 100}%` }}
                    aria-hidden="true"
                  />
                )}
              </div>
              <div className="ce-button-row">
                <button type="button" className="ce-ghost" onClick={() => { pause(); seekTo(Math.max(edit.trimStart, (videoRef.current?.currentTime ?? currentTime) - 0.1)); }}>
                  ◀ 0.1 s
                </button>
                <span className="ce-dim ce-small ce-center">at {formatTenths(currentTime)}</span>
                <button type="button" className="ce-ghost" onClick={() => { pause(); seekTo(Math.min(effectiveEnd - 0.05, (videoRef.current?.currentTime ?? currentTime) + 0.1)); }}>
                  0.1 s ▶
                </button>
              </div>
              <button type="button" className="ce-primary-soft" onClick={splitHere} disabled={!canSplitHere}>
                ⫶ Split here
              </button>
              {currentPart && parts.length > 1 && (
                <div className="ce-part-row">
                  <span>
                    Part {currentPartIndex + 1} of {parts.length}
                    <span className="ce-dim"> · {formatTenths(currentPart.start)} – {formatTenths(currentPart.end)}</span>
                  </span>
                  <button
                    type="button"
                    className={partDeleted(currentPart) ? 'ce-ghost' : 'ce-danger'}
                    onClick={() => toggleDeletePart(currentPart)}
                    disabled={!partDeleted(currentPart) && keptPartCount <= 1}
                  >
                    {partDeleted(currentPart) ? '↩ Bring this part back' : '🗑 Delete this part'}
                  </button>
                </div>
              )}
              <div className="ce-note">
                Play or tap a part to move to the spot, then press <strong>Split here</strong>. Pick a part and delete it — deleted
                parts are skipped when you play and left out when you save. Finished video: <strong>{formatTenths(finishedLength)}</strong>.
              </div>
              {(edit.splits.length > 0 || edit.cuts.length > 0) && (
                <button type="button" className="ce-ghost" onClick={() => update({ splits: [], cuts: [] })}>
                  Start again (remove all splits)
                </button>
              )}
            </div>
          )}

          {panel === 'audio' && (
            <div className="ce-sheet-body">
              <Slider
                label="Clip sound"
                value={edit.originalVolume}
                onChange={(value) => update({ originalVolume: value })}
              />

              <div className="ce-group-label">Music</div>
              <div className="ce-track-list" role="radiogroup" aria-label="Music">
                <div className={`ce-track${!selectedTrack ? ' is-selected' : ''}`}>
                  <button
                    type="button"
                    className="ce-track-main"
                    role="radio"
                    aria-checked={!selectedTrack}
                    onClick={() => selectTrack(null)}
                  >
                    <span className="ce-radio" aria-hidden="true" />
                    No music
                  </button>
                </div>
                {tracks.map((track) => (
                  <div key={track.id} className={`ce-track${selectedTrack?.id === track.id ? ' is-selected' : ''}`}>
                    <button
                      type="button"
                      className="ce-track-main"
                      role="radio"
                      aria-checked={selectedTrack?.id === track.id}
                      onClick={() => selectTrack(track)}
                    >
                      <span className="ce-radio" aria-hidden="true" />
                      <span className="ce-track-name">{track.name}</span>
                    </button>
                    <button
                      type="button"
                      className="ce-mini"
                      onClick={() => toggleTrackPreview(track)}
                      aria-label={previewingTrackId === track.id ? `Stop ${track.name}` : `Listen to ${track.name}`}
                    >
                      {previewingTrackId === track.id ? '❚❚' : '▶'}
                    </button>
                    <button type="button" className="ce-mini" onClick={() => handleDeleteTrack(track)} aria-label={`Remove ${track.name} from library`}>
                      🗑
                    </button>
                  </div>
                ))}
              </div>
              {selectedTrack && (
                <>
                  <Slider label="Music volume" value={edit.musicVolume} onChange={(value) => update({ musicVolume: value })} />
                  {musicDuration > 2 && (
                    <div className="ce-field">
                      <div className="ce-field-head">
                        <span>Start the song at</span>
                        <span className="ce-dim">{formatTime(edit.musicStart)}</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={Math.floor(musicDuration - 1)}
                        step={1}
                        value={Math.min(edit.musicStart, Math.floor(musicDuration - 1))}
                        aria-label="Start the song at"
                        onChange={(event) => update({ musicStart: Number(event.target.value) })}
                      />
                    </div>
                  )}
                  {volumeLocked && (
                    <div className="ce-note">
                      On this phone the preview always plays at full volume. The saved video uses the levels you set here.
                    </div>
                  )}
                </>
              )}
              {libraryState === 'loading' && <div className="ce-note">Loading your music…</div>}
              {libraryState === 'error' && <div className="ce-note ce-note-error">Your music library couldn’t be loaded. Close the editor and try again.</div>}
              {libraryState === 'ready' && tracks.length === 0 && (
                <div className="ce-note">Your music library is empty. Upload a song once and it stays here for every clip.</div>
              )}

              <label className={`ce-upload${uploadProgress != null || libraryState !== 'ready' ? ' is-busy' : ''}`}>
                <input
                  type="file"
                  accept="audio/*,video/mp4,video/quicktime,.mp3,.m4a,.wav,.aac,.ogg,.flac"
                  disabled={uploadProgress != null || libraryState !== 'ready'}
                  onChange={(event) => {
                    void handleUpload(event.target.files?.[0]);
                    event.target.value = '';
                  }}
                />
                {uploadProgress != null ? `Uploading… ${uploadProgress}%` : '⬆ Upload a song'}
              </label>
              {libraryMessage && (
                <div className="ce-note ce-note-error" role="alert">
                  {libraryMessage}
                </div>
              )}
              <div className="ce-note">
                MP3, M4A or WAV — or a video, to use just its sound. Only upload music you have the right to use:
                YouTube, Instagram and Facebook can mute or take down videos with copyrighted songs.
              </div>

            </div>
          )}

          {panel === 'text' && (
            <div className="ce-sheet-body">
              <div className="ce-field">
                <div className="ce-field-head">
                  <span>On-screen text</span>
                  <span className="ce-dim">
                    {edit.text.length}/{MAX_TEXT_LENGTH}
                  </span>
                </div>
                <input
                  type="text"
                  value={edit.text}
                  maxLength={MAX_TEXT_LENGTH}
                  placeholder="POV: …"
                  aria-label="On-screen text"
                  onChange={(event) => {
                    update({ text: event.target.value });
                    if (!playing) seekTo(edit.trimStart);
                  }}
                />
              </div>
              <Segmented<ClipTextPosition>
                label="Position"
                value={edit.textPosition}
                options={[
                  ['top', 'Top'],
                  ['middle', 'Middle'],
                  ['bottom', 'Bottom'],
                ]}
                onChange={(value) => update({ textPosition: value })}
              />
              <Segmented<ClipTextSize>
                label="Size"
                value={edit.textSize}
                options={[
                  ['s', 'Small'],
                  ['m', 'Medium'],
                  ['l', 'Large'],
                ]}
                onChange={(value) => update({ textSize: value })}
              />
              <Segmented<'intro' | 'all'>
                label="Show"
                value={edit.textWholeClip ? 'all' : 'intro'}
                options={[
                  ['intro', `First ${TEXT_INTRO_SECONDS} seconds`],
                  ['all', 'Whole video'],
                ]}
                onChange={(value) => update({ textWholeClip: value === 'all' })}
              />
              {edit.text && (
                <button type="button" className="ce-ghost" onClick={() => update({ text: '' })}>
                  Remove text
                </button>
              )}
            </div>
          )}

          {panel === 'color' && (
            <div className="ce-sheet-body">
              <div className="ce-looks" role="radiogroup" aria-label="Colour looks">
                {COLOR_LOOKS.map((look) => (
                  <button
                    key={look.id}
                    type="button"
                    role="radio"
                    aria-checked={edit.look === look.id}
                    className={`ce-look${edit.look === look.id ? ' is-selected' : ''}`}
                    onClick={() => update({ ...look.color, look: look.id })}
                  >
                    <span className="ce-look-swatch" style={{ filter: colorCssFilter(look.color) || undefined }} aria-hidden="true">
                      <span style={{ background: lookTint(look.color) }} />
                    </span>
                    {look.name}
                  </button>
                ))}
              </div>
              <button type="button" className="ce-primary-soft" onClick={handleTouchUp} disabled={touchUp.busy}>
                {touchUp.busy ? 'Looking at your clip…' : '✨ AI touch up'}
              </button>
              {touchUp.error && <div className="ce-note ce-warn">{touchUp.error}</div>}
              {touchUp.notes.length > 0 && <div className="ce-note">{touchUp.notes.join(' ')}</div>}
              <SignedSlider label="Brightness" value={edit.brightness} max={0.4} onChange={(value) => setColor({ brightness: value })} />
              <SignedSlider label="Contrast" value={edit.contrast} max={0.5} onChange={(value) => setColor({ contrast: value })} />
              <SignedSlider label="Saturation" value={edit.saturation} max={1} onChange={(value) => setColor({ saturation: value })} />
              <SignedSlider label="Warmth" value={edit.warmth} max={1} onChange={(value) => setColor({ warmth: value })} />
              <div className="ce-field">
                <div className="ce-field-head">
                  <span>Sharpness</span>
                  <span className="ce-dim">{Math.round(edit.sharpen * 100)}% · shows in the saved video</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={Math.round(edit.sharpen * 100)}
                  aria-label="Sharpness"
                  onChange={(event) => setColor({ sharpen: Number(event.target.value) / 100 })}
                />
              </div>
              <button type="button" className="ce-ghost" onClick={() => update({ ...COLOR_LOOKS[0].color, look: 'none' })}>
                Reset colour
              </button>
            </div>
          )}

          {panel === 'overlay' && (
            <div className="ce-sheet-body">
              {!overlaySrc ? (
                <div className="ce-note">
                  Put a second video or a photo on top of your clip — a logo, a close-up, a price card. You can move it, size it
                  and choose when it shows.
                </div>
              ) : (
                <>
                  <div className="ce-field">
                    <div className="ce-field-head">
                      <span>Size</span>
                      <span className="ce-dim">{Math.round(edit.overlayWidth * 100)}% of the width</span>
                    </div>
                    <input
                      type="range"
                      min={Math.round(MIN_OVERLAY_WIDTH * 100)}
                      max={100}
                      step={1}
                      value={Math.round(edit.overlayWidth * 100)}
                      aria-label="Overlay size"
                      onChange={(event) => update({ overlayWidth: Number(event.target.value) / 100 })}
                    />
                  </div>
                  <Stepper
                    label="Show from"
                    value={formatTenths(edit.overlayStart)}
                    onMinus={() => update({ overlayStart: roundTenth(Math.max(0, edit.overlayStart - 0.5)) })}
                    onPlus={() => update({ overlayStart: roundTenth(Math.min(Math.max(0, overlayUntil - 0.5), edit.overlayStart + 0.5)) })}
                  />
                  <Stepper
                    label="Until"
                    value={edit.overlayEnd == null ? 'the end' : formatTenths(edit.overlayEnd)}
                    onMinus={() => update({ overlayEnd: roundTenth(Math.max(edit.overlayStart + 0.5, overlayUntil - 0.5)) })}
                    onPlus={() => {
                      const next = roundTenth(overlayUntil + 0.5);
                      update({ overlayEnd: next >= finishedLength - 0.05 ? null : next });
                    }}
                  />
                  <div className="ce-button-row">
                    <button type="button" className="ce-ghost" onClick={() => update({ overlayStart: roundTenth(finishedNow) })}>
                      Start here
                    </button>
                    <button
                      type="button"
                      className="ce-ghost"
                      onClick={() => update({ overlayEnd: finishedNow >= finishedLength - 0.05 ? null : roundTenth(Math.max(edit.overlayStart + 0.5, finishedNow)) })}
                    >
                      End here
                    </button>
                    <button type="button" className="ce-ghost" onClick={() => update({ overlayX: 0.5, overlayY: 0.5 })}>
                      Centre
                    </button>
                  </div>
                  <div className="ce-note">
                    Drag it on the video to move it. Times are in the finished video.
                    {overlayKind === 'video' && ' Its own sound isn’t used.'}
                  </div>
                </>
              )}
              <label className={`ce-primary-soft ce-file${overlayUploadProgress != null || !overlayUploadPrefix ? ' is-disabled' : ''}`}>
                {overlayUploadProgress != null
                  ? `Uploading… ${overlayUploadProgress}%`
                  : overlaySrc
                    ? 'Choose a different video or photo'
                    : 'Add a video or photo'}
                <input
                  type="file"
                  accept="video/mp4,video/quicktime,video/webm,image/jpeg,image/png,image/webp"
                  disabled={overlayUploadProgress != null || !overlayUploadPrefix}
                  onChange={(event) => {
                    void handleOverlayUpload(event.target.files?.[0]);
                    event.target.value = '';
                  }}
                />
              </label>
              {overlaySrc && overlayUploadProgress == null && (
                <button type="button" className="ce-ghost" onClick={removeOverlay}>
                  Remove the overlay
                </button>
              )}
              {overlayMessage && <div className="ce-note ce-warn">{overlayMessage}</div>}
            </div>
          )}

          {panel === 'cover' && (
            <div className="ce-sheet-body">
              <Segmented<ClipCoverMode>
                label="Cover photo"
                value={edit.coverMode}
                options={[
                  ['none', 'Let each app pick'],
                  ['frame', 'A moment'],
                  ['upload', 'My picture'],
                ]}
                onChange={(value) => {
                  if (value === 'frame' && edit.coverMode !== 'frame')
                    update({ coverMode: 'frame', coverTime: roundTenth(videoRef.current?.currentTime ?? currentTime) });
                  else update({ coverMode: value });
                }}
              />
              {edit.coverMode === 'frame' && (
                <>
                  <div className="ce-note">
                    Cover from <strong>{formatTenths(edit.coverTime)}</strong> into the clip. Play or drag the timeline to the
                    moment you want, then press the button.
                  </div>
                  <button
                    type="button"
                    className="ce-primary-soft"
                    onClick={() => {
                      pause();
                      update({ coverTime: roundTenth(videoRef.current?.currentTime ?? currentTime) });
                    }}
                  >
                    Use this moment ({formatTenths(currentTime)})
                  </button>
                  <button type="button" className="ce-ghost" onClick={() => seekTo(edit.coverTime)}>
                    Show the cover moment
                  </button>
                </>
              )}
              {edit.coverMode === 'upload' && (
                <>
                  {edit.coverUploadUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img className="ce-cover-preview" src={edit.coverUploadUrl} alt="Your cover photo" />
                  ) : (
                    <div className="ce-note">Pick a photo from your phone — it is used as the cover, the video stays as it is.</div>
                  )}
                  <label className="ce-primary-soft ce-file">
                    {coverUploadProgress != null
                      ? `Uploading… ${coverUploadProgress}%`
                      : edit.coverUploadUrl
                        ? 'Choose a different picture'
                        : 'Choose a picture'}
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      disabled={coverUploadProgress != null || !coverUploadPrefix}
                      onChange={(event) => {
                        void handleCoverUpload(event.target.files?.[0]);
                        event.target.value = '';
                      }}
                    />
                  </label>
                  {coverMessage && <div className="ce-note ce-warn">{coverMessage}</div>}
                </>
              )}
              <div className="ce-note">
                The cover is what people see before they tap — on Instagram Reels, Facebook videos and YouTube. Stories
                don’t use a cover (they just start playing). It is made when you press Save.
              </div>
            </div>
          )}
        </section>
      )}

      {saving && (
        <div className="ce-busy" role="status" aria-live="polite">
          <div className="ce-spinner" aria-hidden="true" />
          {confirmingSave ? (
            <>
              <strong>Still finishing your video…</strong>
              <span>The connection dropped, so we’re checking whether it saved. This page reloads by itself when it has.</span>
              <button
                type="button"
                className="ce-ghost"
                onClick={() => {
                  stopConfirmingRef.current = true;
                }}
              >
                Stop waiting
              </button>
            </>
          ) : (
            <>
              <strong>Saving your video…</strong>
              <span>This can take a few minutes for a long or very sharp clip (up to about 6 minutes for 3 minutes of video). Keep this page open.</span>
            </>
          )}
        </div>
      )}
    </div>
  );
}

const PANEL_TITLES: Record<Exclude<Panel, null>, string> = {
  frame: 'Size & frame',
  trim: 'Trim',
  split: 'Split & delete',
  audio: 'Audio',
  text: 'Text',
  color: 'Colour',
  cover: 'Cover photo',
  overlay: 'Overlay',
};

/** The warm/cool tint a look adds, for its little swatch. */
function lookTint(color: ClipColorSettings): string {
  const [r, g, b] = warmthMultipliers(color.warmth);
  return `linear-gradient(135deg, rgb(${Math.round(r * 230)}, ${Math.round(g * 190)}, ${Math.round(b * 120)}), rgb(${Math.round(r * 90)}, ${Math.round(g * 120)}, ${Math.round(b * 170)}))`;
}

/** A slider that runs from −100 to +100 with 0 in the middle. */
function SignedSlider({ label, value, max, onChange }: { label: string; value: number; max: number; onChange: (value: number) => void }) {
  const shown = Math.round((value / max) * 100);
  return (
    <div className="ce-field">
      <div className="ce-field-head">
        <span>{label}</span>
        <span className="ce-dim">{shown > 0 ? `+${shown}` : shown}</span>
      </div>
      <input
        type="range"
        min={-100}
        max={100}
        step={5}
        value={shown}
        aria-label={label}
        onChange={(event) => onChange(Math.round((Number(event.target.value) / 100) * max * 100) / 100)}
        onDoubleClick={() => onChange(0)}
      />
    </div>
  );
}

function Slider({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
  return (
    <div className="ce-field">
      <div className="ce-field-head">
        <span>{label}</span>
        <span className="ce-dim">{value === 0 ? 'Muted' : `${Math.round(value * 100)}%`}</span>
      </div>
      <input
        type="range"
        min={0}
        max={100}
        step={5}
        value={Math.round(value * 100)}
        aria-label={label}
        onChange={(event) => onChange(Number(event.target.value) / 100)}
      />
    </div>
  );
}

function Stepper({ label, value, onMinus, onPlus }: { label: string; value: string; onMinus: () => void; onPlus: () => void }) {
  return (
    <div className="ce-stepper">
      <span>{label}</span>
      <div>
        <button type="button" className="ce-mini" onClick={onMinus} aria-label={`${label} half a second earlier`}>
          −
        </button>
        <span className="ce-stepper-value">{value}</span>
        <button type="button" className="ce-mini" onClick={onPlus} aria-label={`${label} half a second later`}>
          ＋
        </button>
      </div>
    </div>
  );
}

function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: [T, string][];
  onChange: (value: T) => void;
}) {
  return (
    <div className="ce-field">
      <div className="ce-field-head">
        <span>{label}</span>
      </div>
      <div className="ce-segmented" role="radiogroup" aria-label={label}>
        {options.map(([optionValue, optionLabel]) => (
          <button
            key={optionValue}
            type="button"
            role="radio"
            aria-checked={value === optionValue}
            className={value === optionValue ? 'is-selected' : ''}
            onClick={() => onChange(optionValue)}
          >
            {optionLabel}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Largest box with the video's aspect ratio that fits the stage. */
function fitInside(video: { width: number; height: number }, stage: { width: number; height: number }) {
  if (stage.width <= 0 || stage.height <= 0) return { width: 0, height: 0 };
  const scale = Math.min(stage.width / video.width, stage.height / video.height);
  return { width: Math.floor(video.width * scale), height: Math.floor(video.height * scale) };
}

function roundTenth(value: number): number {
  return Math.round(value * 10) / 10;
}

function formatTime(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

function formatTenths(seconds: number): string {
  const safe = Math.max(0, seconds);
  const minutes = Math.floor(safe / 60);
  return `${minutes}:${(safe - minutes * 60).toFixed(1).padStart(4, '0')}`;
}
