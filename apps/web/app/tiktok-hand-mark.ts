/**
 * "Post on TikTok by hand": the site cannot post to TikTok yet, so a person
 * posts an approved video in the TikTok app and ticks it off here. The tick
 * is two plain lines in the video's "Who did what" trail — one when it is
 * set, one when it is taken back — and the newest of the two wins.
 */
export const TIKTOK_HAND_POSTED = 'Posted on TikTok by hand';
export const TIKTOK_HAND_UNDONE = 'TikTok by-hand mark removed';

/** Only a video that passed approval can be ticked off (a failed one was approved, then did not go out). */
export const TIKTOK_HAND_STATUSES = ['APPROVED', 'PUBLISHED', 'FAILED'];

/** When the video was ticked off as posted on TikTok, or null if it is not (or the tick was taken back). */
export function tiktokHandPostedAt(entries: Array<{ action: string; createdAt: Date }>): Date | null {
  let latest: { action: string; createdAt: Date } | null = null;
  for (const entry of entries) {
    if (entry.action !== TIKTOK_HAND_POSTED && entry.action !== TIKTOK_HAND_UNDONE) continue;
    if (!latest || entry.createdAt >= latest.createdAt) latest = entry;
  }
  return latest && latest.action === TIKTOK_HAND_POSTED ? latest.createdAt : null;
}

/** A tidy file name for the phone's gallery, from the video's topic. */
export function tiktokFileName(topic: string): string {
  const base = topic
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');
  return `${base || 'video'}.mp4`;
}

/**
 * The address that saves the video instead of playing it. Our videos sit on
 * Vercel Blob, which sends the file as a download when asked with
 * "?download=1"; any other host is left exactly as it is.
 */
export function tiktokDownloadUrl(videoUrl: string): { url: string; forced: boolean } {
  try {
    const parsed = new URL(videoUrl);
    if (parsed.hostname.endsWith('.public.blob.vercel-storage.com')) {
      parsed.searchParams.set('download', '1');
      return { url: parsed.toString(), forced: true };
    }
  } catch {
    // Not an address we can read — hand it back untouched.
  }
  return { url: videoUrl, forced: false };
}
