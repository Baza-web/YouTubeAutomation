'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { upload } from '@vercel/blob/client';
import { deleteMusicTrack, listMusicTracks, registerMusicTrack, saveClipEdit } from './actions';
import {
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

type Panel = 'trim' | 'audio' | 'text' | null;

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
        🎬 Edit video — music, text, trim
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
  const [libraryState, setLibraryState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [libraryMessage, setLibraryMessage] = useState<string | null>(null);
  const [musicDuration, setMusicDuration] = useState(0);
  const [previewingTrackId, setPreviewingTrackId] = useState<string | null>(null);
  const [volumeLocked, setVolumeLocked] = useState(false);

  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement>(null);
  const musicRef = useRef<HTMLAudioElement>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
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

  // ---- playback -----------------------------------------------------------

  /** Puts the song at the position matching the video's playhead (song start offset + time into the trimmed clip), wrapping if the song is shorter — the same loop the render step does. */
  const syncMusic = useCallback(() => {
    const video = videoRef.current;
    const music = musicRef.current;
    if (!video || !music || !editRef.current.musicTrackId) return;
    let position = editRef.current.musicStart + Math.max(0, video.currentTime - editRef.current.trimStart);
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
          video.currentTime = editRef.current.trimStart;
          syncMusic();
          if (video.paused) void video.play().catch(() => undefined);
        }
        setCurrentTime(video.currentTime);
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

  const handleSave = async () => {
    pause();
    stopTrackPreview();
    setSaving(true);
    setSaveError(null);
    try {
      const result = await saveClipEdit(contentItemId, {
        ...edit,
        trimEnd: duration > 0 && effectiveEnd >= duration - 0.05 ? null : roundTenth(effectiveEnd),
        musicTrackName: selectedTrack?.name ?? null,
      });
      if (result.error) {
        setSaveError(result.error);
        setSaving(false);
        return;
      }
      // Full reload so the approval card shows the newly rendered file, not a cached preview.
      window.location.reload();
    } catch {
      setSaveError('Saving didn’t finish — your changes are still here. Check your connection and press Save again.');
      setSaving(false);
    }
  };

  // ---- layout numbers -------------------------------------------------------

  const frame = fitInside(videoSize, stageSize);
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

  return (
    <div className="ce-root" role="dialog" aria-modal="true" aria-label={`Edit video: ${topic}`}>
      <header className="ce-top">
        <button type="button" ref={closeButtonRef} className="ce-icon-btn" onClick={requestClose} aria-label="Close editor">
          ✕
        </button>
        <div className="ce-title">{topic}</div>
        <button type="button" className="ce-save" onClick={handleSave} disabled={saving || duration <= 0}>
          Save
        </button>
      </header>

      {saveError && (
        <div className="ce-error" role="alert">
          {saveError}
        </div>
      )}

      <div className="ce-stage" ref={stageRef}>
        <div className="ce-frame" style={{ width: frame.width, height: frame.height }}>
          {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
          <video
            ref={videoRef}
            src={rawAssetPath}
            playsInline
            preload="auto"
            onClick={() => (playing ? pause() : play())}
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
          {duration <= 0 && <div className="ce-loading">Loading your clip…</div>}
        </div>
      </div>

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
          {formatTime(Math.max(0, currentTime - edit.trimStart))} <span className="ce-dim">/ {formatTime(selectedSeconds)}</span>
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
              {thumbnailTimes.map((time) => (
                <video
                  key={time}
                  src={`${rawAssetPath}#t=${time.toFixed(2)}`}
                  preload="metadata"
                  muted
                  playsInline
                  tabIndex={-1}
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
        <button type="button" onClick={() => setPanel('trim')}>
          <span aria-hidden="true">✂</span>
          Trim
        </button>
        <button type="button" onClick={() => setPanel('audio')}>
          <span aria-hidden="true">♪</span>
          Audio
        </button>
        <button type="button" onClick={() => setPanel('text')}>
          <span aria-hidden="true">T</span>
          Text
        </button>
      </nav>

      {panel && (
        <section className="ce-sheet" aria-label={panel === 'trim' ? 'Trim' : panel === 'audio' ? 'Audio' : 'Text'}>
          <div className="ce-sheet-head">
            <strong>{panel === 'trim' ? 'Trim' : panel === 'audio' ? 'Audio' : 'Text'}</strong>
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

          {panel === 'trim' && (
            <div className="ce-sheet-body">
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
        </section>
      )}

      {saving && (
        <div className="ce-busy" role="status" aria-live="polite">
          <div className="ce-spinner" aria-hidden="true" />
          <strong>Saving your video…</strong>
          <span>This can take up to a minute. Keep this page open.</span>
        </div>
      )}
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
