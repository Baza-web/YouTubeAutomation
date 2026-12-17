import { prisma } from '../prisma/client.js';

/** The song an automatic render used, plus its bytes for polishDriveClip's options.music. */
export interface LibraryMusicPick {
  trackId: string;
  trackName: string;
  bytes: Buffer;
  extension: string;
}

/** Same level the clip editor starts its music slider at (clip-edit-types.ts DEFAULT_CLIP_EDIT.musicVolume). */
export const AUTO_MUSIC_VOLUME = 0.8;

const BLOB_HOST_SUFFIX = '.public.blob.vercel-storage.com';

/** True only for an https file inside this account's own music/<accountId>/ folder in the app's Blob store. */
export function isAccountMusicUrl(rawUrl: string, accountId: string): boolean {
  try {
    const url = new URL(rawUrl);
    return (
      url.protocol === 'https:' &&
      url.hostname.endsWith(BLOB_HOST_SUFFIX) &&
      decodeURIComponent(url.pathname).startsWith(`/music/${accountId}/`)
    );
  } catch {
    return false;
  }
}

/**
 * Owner's rule: every automatically made video gets a song from the
 * business's own music library (the songs uploaded in the clip editor).
 * One song is picked at random, so with a single song in the library every
 * video uses it, and once more are added they take turns by chance.
 *
 * Only ever reads the brand's own account's library. Returns null (the
 * video is then made without added music) when the library is empty or the
 * song cannot be loaded — never blocks the video.
 */
export async function pickLibraryMusic(brandId: string, random: () => number = Math.random): Promise<LibraryMusicPick | null> {
  try {
    const brand = await prisma.brand.findUnique({ where: { id: brandId }, select: { accountId: true } });
    if (!brand?.accountId) return null;
    const accountId = brand.accountId;
    const tracks = (
      await prisma.musicTrack.findMany({ where: { accountId }, orderBy: { createdAt: 'asc' }, select: { id: true, name: true, url: true } })
    ).filter((track) => isAccountMusicUrl(track.url, accountId));
    if (tracks.length === 0) return null;

    const track = tracks[Math.min(tracks.length - 1, Math.floor(random() * tracks.length))];
    const response = await fetch(track.url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return {
      trackId: track.id,
      trackName: track.name,
      bytes: Buffer.from(await response.arrayBuffer()),
      extension: new URL(track.url).pathname.split('.').pop() || 'mp3',
    };
  } catch (err) {
    console.error('[library-music] could not load a song from the library; making the video without added music', err);
    return null;
  }
}

/**
 * The clip-editor state (apps/web/app/clip-edit-types.ts ClipEdit) for a
 * video made automatically with this song and no on-screen text, so opening
 * the editor shows exactly what was rendered. Fields left out fall back to
 * the editor's own defaults.
 */
export function automaticEditorState(music: LibraryMusicPick | null, originalVolume = 1): string {
  return JSON.stringify({
    text: '',
    musicTrackId: music?.trackId ?? null,
    musicTrackName: music?.trackName ?? null,
    musicVolume: AUTO_MUSIC_VOLUME,
    musicStart: 0,
    originalVolume,
  });
}
