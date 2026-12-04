/**
 * Real stock video for the reel's background, instead of the animated
 * color gradient — the actual lever for "looks like a real YouTube video."
 * Free (Pexels' API has no cost), and deliberately best-effort: any
 * failure (no key, no results, slow network, oversized file) returns
 * null rather than throwing, so a brand with no key configured — or a
 * slow Pexels response — still gets the gradient fallback instead of a
 * failed render. The whole attempt is wall-clock-bounded well under the
 * renderer's ffmpeg timeout, since this runs inside the same serverless
 * function's time budget.
 */

const SEARCH_TIMEOUT_MS = 5_000;
const DOWNLOAD_TIMEOUT_MS = 8_000;
const MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024;

interface PexelsVideoFile {
  link: string;
  width: number;
  height: number;
  file_type: string;
}

interface PexelsVideo {
  video_files: PexelsVideoFile[];
}

/** Natural-language topics ("Rainy Day Animal Parade: A New Twist on...") trimmed to a few plain keywords Pexels' search handles well. */
function toSearchQuery(topic: string): string {
  const words = topic
    .replace(/[^a-zA-Z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  return words.slice(0, 5).join(' ') || 'nature';
}

/** Prefers a portrait (9:16-ish) file close to 720p — smaller files download faster and need no extra scaling work. */
function pickBestFile(files: PexelsVideoFile[]): PexelsVideoFile | null {
  const portrait = files.filter((f) => f.file_type === 'video/mp4' && f.height > f.width);
  const pool = portrait.length > 0 ? portrait : files.filter((f) => f.file_type === 'video/mp4');
  if (pool.length === 0) return null;
  return pool.reduce((best, f) => (Math.abs(f.width - 720) < Math.abs(best.width - 720) ? f : best), pool[0]);
}

export async function fetchStockFootage(topic: string): Promise<Buffer | null> {
  const apiKey = process.env.PEXELS_API_KEY;
  if (!apiKey) return null;

  try {
    const query = toSearchQuery(topic);
    const searchController = new AbortController();
    const searchTimer = setTimeout(() => searchController.abort(), SEARCH_TIMEOUT_MS);
    let file: PexelsVideoFile | null = null;
    try {
      const res = await fetch(
        `https://api.pexels.com/videos/search?query=${encodeURIComponent(query)}&orientation=portrait&per_page=5`,
        { headers: { Authorization: apiKey }, signal: searchController.signal },
      );
      if (!res.ok) return null;
      const body = (await res.json()) as { videos?: PexelsVideo[] };
      for (const video of body.videos ?? []) {
        file = pickBestFile(video.video_files ?? []);
        if (file) break;
      }
    } finally {
      clearTimeout(searchTimer);
    }
    if (!file) return null;

    const downloadController = new AbortController();
    const downloadTimer = setTimeout(() => downloadController.abort(), DOWNLOAD_TIMEOUT_MS);
    try {
      const res = await fetch(file.link, { signal: downloadController.signal });
      if (!res.ok || !res.body) return null;
      const contentLength = Number(res.headers.get('content-length') ?? '0');
      if (contentLength > MAX_DOWNLOAD_BYTES) return null;
      const bytes = Buffer.from(await res.arrayBuffer());
      if (bytes.byteLength > MAX_DOWNLOAD_BYTES) return null;
      return bytes;
    } finally {
      clearTimeout(downloadTimer);
    }
  } catch {
    // Network error, timeout, malformed response — fall back to the gradient, never fail the render over stock footage.
    return null;
  }
}
