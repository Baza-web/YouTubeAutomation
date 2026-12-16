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
const DOWNLOAD_TIMEOUT_MS = 10_000;
const MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024;
/** Above this a "medium" (1280x720) file is skipped for the smaller rendition — several clips download per video now. */
const PREFERRED_MAX_BYTES = 12 * 1024 * 1024;
/** Different clips per video. More than this adds download time without looking any better in a 30-50 s short. */
export const MAX_CLIPS_PER_VIDEO = 6;

interface PixabayRendition {
  url: string;
  width: number;
  height: number;
  size: number;
}

interface PixabayHit {
  id?: number;
  duration?: number;
  videos: {
    medium?: PixabayRendition;
    small?: PixabayRendition;
    tiny?: PixabayRendition;
    large?: PixabayRendition;
  };
}

/** One downloaded stock clip. `seconds` is Pixabay's own stated length (0 when it gave none). */
export interface FootageClip {
  bytes: Buffer;
  seconds: number;
  query: string;
}

/** `clipForQuery[i]` is the index in `clips` to show while query i's part of the script is spoken. */
export interface FootageSet {
  clips: FootageClip[];
  clipForQuery: number[];
  queries: string[];
}

/** Natural-language topics ("Rainy Day Animal Parade: A New Twist on...") trimmed to a few plain keywords Pixabay's search handles well. */
function toSearchQuery(topic: string): string {
  const words = topic
    .replace(/[^a-zA-Z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  return words.slice(0, 5).join(' ') || 'nature';
}

// Words that say nothing about what a camera could film. Used only when a
// script has no FOOTAGE line (older scripts, hand-written ones).
const FILLER_WORDS = new Set(
  (
    'a an the and or but if then so of to in on at for from with by as is are was were be been being it its this that these those ' +
    'you your yours we our us me my he she they them their his her not no yes do does did have has had will would can could should ' +
    'may might just very really ever never always every all any some more most much many one two three first last new now here there ' +
    'what when where why how who which into out up down over under again once than too also only own same about after before while ' +
    'during like get got make made makes let lets know knew think thought see saw look looks want wants need needs come comes go goes ' +
    'going say says said tell follow subscribe comment share watch next time today day thing things way secret ready meet turn turns ' +
    'still even each both until because around through back away'
  ).split(' '),
);

/** Up to `max` plain words from a spoken line that could plausibly be filmed ("sapphires colour", "kitten yarn"). */
export function keywordsFrom(text: string, max = 2): string {
  const seen = new Set<string>();
  const words: string[] = [];
  for (const raw of text.toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/)) {
    if (raw.length < 4 || FILLER_WORDS.has(raw) || seen.has(raw)) continue;
    seen.add(raw);
    words.push(raw);
    if (words.length >= max) break;
  }
  return words.join(' ');
}

/**
 * The script writer's "FOOTAGE: a, b, c" line (see ai-script-writer.ts):
 * search phrases in the order the script mentions them. Never spoken or
 * shown — the renderer's beat parser ignores the line.
 */
export function parseFootageLine(scriptText: string): string[] {
  for (const rawLine of scriptText.split('\n')) {
    const match = /^FOOTAGE\s*(?:\([^)]*\))?\s*:\s*(.+)$/i.exec(rawLine.trim());
    if (!match) continue;
    return match[1]
      .split(/[,;|]/)
      .map((term) => term.replace(/[^a-zA-Z0-9\s-]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase())
      .filter((term) => term.length >= 3)
      .map((term) => term.split(' ').slice(0, 4).join(' '))
      .slice(0, 8);
  }
  return [];
}

/**
 * One search phrase per spoken card, so the background can change with
 * what is being said. Uses the script's FOOTAGE line when it has one,
 * spread across the cards in order; otherwise picks plain words out of
 * each card. A card with nothing filmable in it gets the topic.
 */
export function footageQueries(cards: Array<{ text: string; kind?: string }>, topic: string, scriptText: string): string[] {
  const topicQuery = toSearchQuery(topic);
  const terms = parseFootageLine(scriptText);
  if (terms.length > 0) {
    return cards.map((_, i) => terms[Math.min(terms.length - 1, Math.floor((i * terms.length) / cards.length))]);
  }
  return cards.map((card) => (card.kind === 'cta' ? topicQuery : keywordsFrom(card.text) || topicQuery));
}

/** Sharpest rendition that is still quick to download: 1280x720 if small enough, else the smaller ones. */
function pickBestFile(hit: PixabayHit): PixabayRendition | null {
  const { videos } = hit;
  const usable = (r?: PixabayRendition) => (r && r.url ? r : null);
  const medium = usable(videos.medium);
  if (medium && medium.size > 0 && medium.size <= PREFERRED_MAX_BYTES) return medium;
  return usable(videos.small) ?? usable(videos.tiny) ?? medium ?? usable(videos.large);
}

/** Owner-only diagnostics (render-check route): what Pixabay returns for a phrase — ids, tags, lengths. Nothing is downloaded. */
export async function peekStockSearch(query: string): Promise<Array<{ id: unknown; tags: string; seconds: number }> | null> {
  const apiKey = process.env.PIXABAY_API_KEY;
  if (!apiKey) return null;
  const hits = await searchPixabay(query, apiKey);
  return hits.map((h) => ({ id: h.id, tags: (h as { tags?: string }).tags ?? '', seconds: h.duration ?? 0 }));
}

async function searchPixabay(query: string, apiKey: string): Promise<PixabayHit[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SEARCH_TIMEOUT_MS);
  try {
    const res = await fetch(
      `https://pixabay.com/api/videos/?key=${encodeURIComponent(apiKey)}&q=${encodeURIComponent(query)}&safesearch=true&per_page=10`,
      { signal: controller.signal },
    );
    if (!res.ok) return [];
    const body = (await res.json()) as { hits?: PixabayHit[] };
    return body.hits ?? [];
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

async function downloadClip(url: string): Promise<Buffer | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok || !res.body) return null;
    const contentLength = Number(res.headers.get('content-length') ?? '0');
    if (contentLength > MAX_DOWNLOAD_BYTES) return null;
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_DOWNLOAD_BYTES) return null;
    return bytes;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Several different stock clips for one video, one per search phrase, so
 * the picture changes as the script moves on (the idea comes from
 * MoneyPrinterTurbo, MIT — written fresh here, no code copied). Still
 * free: Pixabay's API costs nothing.
 *
 * Best-effort like the single-clip version was: no key, no results or a
 * slow network gives fewer clips or null, never a failed render. A
 * phrase that finds nothing borrows a clip found for the video's topic,
 * and the same clip is never picked twice. Searches run together and so
 * do downloads, so the whole step stays around 15 s at worst.
 */
export async function fetchStockFootageSet(queries: string[], topic: string): Promise<FootageSet | null> {
  const apiKey = process.env.PIXABAY_API_KEY;
  if (!apiKey || queries.length === 0) return null;

  try {
    const topicQuery = toSearchQuery(topic);
    const unique: string[] = [];
    for (const q of queries) {
      const clean = q.trim();
      if (clean && !unique.includes(clean) && unique.length < MAX_CLIPS_PER_VIDEO) unique.push(clean);
    }
    if (unique.length === 0) unique.push(topicQuery);

    const [topicHits, ...perQuery] = await Promise.all([searchPixabay(topicQuery, apiKey), ...unique.map((q) => searchPixabay(q, apiKey))]);

    const usedIds = new Set<number | string>();
    const pick = (hits: PixabayHit[]): { file: PixabayRendition; seconds: number } | null => {
      for (const hit of hits) {
        const file = pickBestFile(hit);
        const id = hit.id ?? file?.url;
        if (!file || id === undefined || usedIds.has(id)) continue;
        usedIds.add(id);
        return { file, seconds: typeof hit.duration === 'number' && hit.duration > 0 ? hit.duration : 0 };
      }
      return null;
    };
    const chosen = unique.map((_, i) => pick(perQuery[i]) ?? pick(topicHits));

    const downloaded = await Promise.all(chosen.map((c) => (c ? downloadClip(c.file.url) : Promise.resolve(null))));

    const clips: FootageClip[] = [];
    const clipOfUnique: number[] = [];
    unique.forEach((query, i) => {
      const bytes = downloaded[i];
      if (bytes && chosen[i]) {
        clipOfUnique[i] = clips.length;
        clips.push({ bytes, seconds: chosen[i]!.seconds, query });
      } else {
        clipOfUnique[i] = -1;
      }
    });
    if (clips.length === 0) return null;

    // A phrase whose clip is missing shows the nearest earlier clip (or
    // the first one there is), so every part of the video has a picture.
    let last = clipOfUnique.find((c) => c >= 0) ?? 0;
    const filled = clipOfUnique.map((c) => {
      if (c >= 0) last = c;
      return last;
    });
    const clipForQuery = queries.map((q) => {
      const at = unique.indexOf(q.trim());
      return at >= 0 ? filled[at] : filled[filled.length - 1];
    });
    return { clips, clipForQuery, queries };
  } catch {
    // Network error, timeout, malformed response — fall back to the gradient, never fail the render over stock footage.
    return null;
  }
}

/** One clip for a topic — kept for callers that only want a single background. */
export async function fetchStockFootage(topic: string): Promise<Buffer | null> {
  const set = await fetchStockFootageSet([toSearchQuery(topic)], topic);
  return set?.clips[0]?.bytes ?? null;
}
