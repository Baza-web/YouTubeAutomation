/**
 * Real stock video for the reel's background, instead of the animated
 * color gradient — the actual lever for "looks like a real YouTube video."
 * Pexels was the first choice here, but its API is currently closed to new
 * key issuance ("New API key issuance is currently paused and cannot be
 * requested" — confirmed directly on pexels.com/api, 2026-12-04), so this
 * uses Pixabay's video API instead (https://pixabay.com/api/docs/,
 * confirmed live): free, instant key on signup, no cost.
 *
 * Deliberately best-effort: any failure (no key, no results, slow network,
 * oversized file) returns null rather than throwing, so a brand with no
 * key configured — or a slow Pixabay response — still gets the gradient
 * fallback instead of a failed render. The whole attempt is wall-clock-
 * bounded well under the renderer's ffmpeg timeout, since this runs inside
 * the same serverless function's time budget.
 *
 * Note: Pixabay's video search has no orientation filter (confirmed in its
 * docs' parameter table) — its clips are landscape. The renderer crops to
 * fill the vertical 9:16 frame rather than letterboxing.
 */

const SEARCH_TIMEOUT_MS = 5_000;
const DOWNLOAD_TIMEOUT_MS = 8_000;
const MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024;

interface PixabayRendition {
  url: string;
  width: number;
  height: number;
  size: number;
}

interface PixabayHit {
  videos: {
    medium?: PixabayRendition;
    small?: PixabayRendition;
    tiny?: PixabayRendition;
    large?: PixabayRendition;
  };
}

/** Natural-language topics ("Rainy Day Animal Parade: A New Twist on...") trimmed to a few plain keywords Pixabay's search handles well. */
function toSearchQuery(topic: string): string {
  const words = topic
    .replace(/[^a-zA-Z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  return words.slice(0, 5).join(' ') || 'nature';
}

/** Prefers "small"/"tiny" renditions — small files download fast and are already close to the 720x1280 the renderer scales/crops to. */
function pickBestFile(hit: PixabayHit): PixabayRendition | null {
  const { videos } = hit;
  return videos.small ?? videos.tiny ?? videos.medium ?? videos.large ?? null;
}

export async function fetchStockFootage(topic: string): Promise<Buffer | null> {
  const apiKey = process.env.PIXABAY_API_KEY;
  if (!apiKey) return null;

  try {
    const query = toSearchQuery(topic);
    const searchController = new AbortController();
    const searchTimer = setTimeout(() => searchController.abort(), SEARCH_TIMEOUT_MS);
    let file: PixabayRendition | null = null;
    try {
      const res = await fetch(
        `https://pixabay.com/api/videos/?key=${encodeURIComponent(apiKey)}&q=${encodeURIComponent(query)}&safesearch=true&per_page=5`,
        { signal: searchController.signal },
      );
      if (!res.ok) return null;
      const body = (await res.json()) as { hits?: PixabayHit[] };
      for (const hit of body.hits ?? []) {
        file = pickBestFile(hit);
        if (file && file.url) break;
        file = null;
      }
    } finally {
      clearTimeout(searchTimer);
    }
    if (!file) return null;

    const downloadController = new AbortController();
    const downloadTimer = setTimeout(() => downloadController.abort(), DOWNLOAD_TIMEOUT_MS);
    try {
      const res = await fetch(file.url, { signal: downloadController.signal });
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
