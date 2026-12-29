import { prisma } from '../prisma/client.js';
import { askClaude, firstJsonObject, modelLadder } from '../common/ai/claude.js';
import { asRecord, listAt, openAccountSession, type Session } from '../schedule/account-stats.js';
import { isYouTubeDailyLimit, nextYouTubeLimitReset } from '../pipeline/youtube-daily-limit.js';
import { driveFileIdFromAssetPath } from '../render/drive-source.js';
import { noteAgentRun } from './agent-run.js';
import { memoryBrief, parseBrandMemory } from './brand-memory.js';
import { accessFor, searchWordsFrom, youtubeOwnChannelId, youtubeSearchVideos } from './engagement-agent.js';

/**
 * The trend scout, Human Studio. Once a week per brand it finds short
 * YouTube videos in the niche that did far better than their own channel
 * usually does, names what they have in common, and says which of the
 * brand's OWN clips (waiting for review, or next in line from Drive) suit
 * each idea.
 *
 * It takes ideas, never footage or wording. It reads titles and numbers, not
 * the videos themselves, and the page says so. It changes nothing by itself:
 * the owner presses a button to bring a clip forward or rewrite a caption,
 * and every video still waits for approval.
 */

export interface TrendVideo {
  videoId: string;
  channelId: string;
  channel: string | null;
  title: string;
  views: number;
  /** How many times the channel's usual views per video. */
  beat: number;
  seconds: number;
}

export interface Candidate {
  /** "w1" waiting for review, "r1" ready to load. */
  ref: string;
  kind: 'WAITING' | 'READY';
  id: string;
  about: string;
}

export interface Trend {
  title: string;
  why: string;
  /** What to do with one of the brand's own clips. Handed to the caption writer. */
  how: string;
  videos: TrendVideo[];
  clips: Array<{ kind: Candidate['kind']; id: string; about: string; fit: string }>;
  /** What to film when no clip suits it. */
  film: string;
}

export interface TrendNotes {
  trends: Trend[];
  searched: string[];
  looked: number;
}

const DAY = 86_400_000;
const EVERY_MS = 6.5 * DAY;
const LOOK_BACK_DAYS = 45;
const MAX_SECONDS = 180;
const MIN_VIEWS = 1000;
/** Below this a video did about as well as its channel always does. */
const MIN_BEAT = 2;
const MAX_VIDEOS = 24;
const MAX_CANDIDATES = 60;

const tidy = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const num = (value: unknown) => {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(parsed) ? parsed : 0;
};

/** "PT1M5S" → 65. */
export function secondsOf(duration: unknown): number {
  const match = typeof duration === 'string' ? duration.match(/^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/) : null;
  return match ? num(match[1]) * 86_400 + num(match[2]) * 3600 + num(match[3]) * 60 + num(match[4]) : 0;
}

/**
 * The videos that beat their own channel, best first. Raw views would only
 * show whoever is already big; a small channel's video that did ten times
 * its usual says something about the idea. At most two from one channel.
 */
export function rankOutliers(details: unknown, channels: unknown): TrendVideo[] {
  const usual = new Map(
    listAt(channels, 'items').flatMap((channel) => {
      const statistics = asRecord(channel.statistics);
      const videos = num(statistics?.videoCount);
      return typeof channel.id === 'string' && videos >= 5 ? [[channel.id, num(statistics?.viewCount) / videos] as const] : [];
    }),
  );
  const ranked = listAt(details, 'items')
    .flatMap((video) => {
      const snippet = asRecord(video.snippet);
      const channelId = typeof snippet?.channelId === 'string' ? snippet.channelId : '';
      const views = num(asRecord(video.statistics)?.viewCount);
      const seconds = secondsOf(asRecord(video.contentDetails)?.duration);
      const average = usual.get(channelId);
      const title = tidy(snippet?.title, 160);
      if (typeof video.id !== 'string' || !title || average === undefined || views < MIN_VIEWS || seconds <= 0 || seconds > MAX_SECONDS) return [];
      const beat = Math.round((views / Math.max(average, 100)) * 10) / 10;
      return beat >= MIN_BEAT ? [{ videoId: video.id, channelId, channel: tidy(snippet?.channelTitle, 80) || null, title, views, beat, seconds }] : [];
    })
    .sort((a, b) => b.beat - a.beat);
  const perChannel = new Map<string, number>();
  return ranked
    .filter((video) => {
      const count = perChannel.get(video.channelId) ?? 0;
      perChannel.set(video.channelId, count + 1);
      return count < 2;
    })
    .slice(0, MAX_VIDEOS);
}

/** The brand's own clips a trend could use: what waits for review, then what is next in line. */
export async function loadCandidates(brandId: string): Promise<Candidate[]> {
  const [waiting, ready] = await Promise.all([
    prisma.contentItem.findMany({
      where: { brandId, status: 'PENDING_APPROVAL', copyOfId: null },
      orderBy: { createdAt: 'asc' },
      take: MAX_CANDIDATES / 2,
      select: { id: true, topic: true, caption: true },
    }),
    prisma.driveSourceClip.findMany({
      where: { brandId, status: 'QUEUED', nicheVerdict: 'MATCH', nicheSees: { not: null }, forceInclude: false },
      orderBy: { nicheCheckedAt: 'asc' },
      take: MAX_CANDIDATES / 2,
      select: { id: true, nicheSees: true, folderName: true },
    }),
  ]);
  return [
    ...waiting.map((item, index) => ({ ref: `w${index + 1}`, kind: 'WAITING' as const, id: item.id, about: tidy(`${item.topic}. ${item.caption ?? ''}`, 260) })),
    ...ready.map((clip, index) => ({ ref: `r${index + 1}`, kind: 'READY' as const, id: clip.id, about: tidy(`${clip.nicheSees}${clip.folderName ? ` (folder: ${clip.folderName})` : ''}`, 260) })),
  ];
}

/** Keeps only what can be backed up: real videos from two different channels, real clips, each clip used once. */
export function parseTrends(raw: unknown, videos: TrendVideo[], candidates: Candidate[]): Trend[] {
  const list = asRecord(raw)?.trends;
  if (!Array.isArray(list)) return [];
  const used = new Set<string>();
  return list
    .flatMap((entry) => {
      const row = asRecord(entry);
      const ids = Array.isArray(row?.videos) ? [...new Set(row.videos)] : [];
      const seen = ids.flatMap((id) => videos.find((video) => video.videoId === id) ?? []).slice(0, 4);
      const title = tidy(row?.title, 90);
      const how = tidy(row?.how, 300);
      if (!row || !title || !how || new Set(seen.map((video) => video.channelId)).size < 2) return [];
      const clips = (Array.isArray(row.clips) ? row.clips : [])
        .flatMap((clip) => {
          const match = candidates.find((candidate) => candidate.ref === asRecord(clip)?.id);
          if (!match || used.has(match.id)) return [];
          used.add(match.id);
          return [{ kind: match.kind, id: match.id, about: match.about.slice(0, 160), fit: tidy(asRecord(clip)?.fit, 160) }];
        })
        .slice(0, 3);
      return [{ title, why: tidy(row.why, 300), how, videos: seen, clips, film: clips.length ? '' : tidy(row.film, 240) }];
    })
    .slice(0, 4);
}

export function parseTrendNotes(stored: string | null | undefined): TrendNotes | null {
  if (!stored) return null;
  try {
    const raw = JSON.parse(stored) as TrendNotes;
    return Array.isArray(raw.trends) ? raw : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- the AI's two jobs

export interface ScoutBrain {
  /** Up to three things to search YouTube for. */
  words(brand: string, clips: string[]): Promise<string[]>;
  /** The raw answer, checked by parseTrends. Null when there was none. */
  trends(brand: string, videos: TrendVideo[], candidates: Candidate[]): Promise<unknown>;
}

const WORDS_PROMPT = `You choose what to search for on YouTube, to find popular short videos in a small business's niche. You get the business and what its own clips show.
Give 3 different searches of 2 to 4 plain words each, the kind a viewer types, that match both the niche and the clips. No brand names, no hashtags.
Reply with JSON only: {"searches":["...","...","..."]}`;

const TRENDS_PROMPT = `You are the trend scout for a small business's social media. You get short YouTube videos in its niche that did much better than their own channel usually does ("beat" is how many times the channel's usual views), and a list of the business's own clips.

Find up to 4 ideas that several of these videos share and that this business can use with its own clips: a subject, a way of presenting it, a question or promise in the title. Then pick the clips that suit each idea.

Rules:
- You see titles and numbers, not the videos. Only claim what those show; say "the titles" when that is what you mean. Never guess at music, editing or what happens on screen.
- Each idea needs at least 2 videos from different channels. Fewer good ideas beat many weak ones. An empty list is fine.
- Ignore videos that are not about the niche, or that worked because of a celebrity, news, a scandal, a tragedy or a false claim.
- "how": one or two sentences telling the caption writer what to do with a clip. An approach only. Never state facts about a product (weight, treatment, origin, price, value, rarity), never copy anyone's title or wording, no clickbait the clip does not deliver.
- "clips": up to 3 clip ids that truly suit it, each with "fit" (a few plain words). Use each clip once. If none suits, leave it empty and say in "film" what simple clip to film.
- Plain, short words. English.

Reply with JSON only: {"trends":[{"title":"the idea in a few words","why":"what in the videos shows it works","how":"...","videos":["<videoId>"],"clips":[{"id":"w1","fit":"..."}],"film":""}]}`;

const claudeBrain = (apiKey: string): ScoutBrain => {
  const ask = (system: string, content: string, maxTokens: number, effort: 'low' | 'medium') =>
    askClaude({ apiKey, models: modelLadder('TREND_SCOUT_MODEL', 'claude-opus-5-5'), system, content, maxTokens, effort, timeoutMs: 100_000, label: 'trend-scout' });
  return {
    async words(brand, clips) {
      const answer = await ask(WORDS_PROMPT, `${brand}\nWhat its clips show:\n${clips.map((clip) => `- ${clip}`).join('\n')}`, 1500, 'low');
      const list = asRecord(answer ? firstJsonObject(answer.text) : null)?.searches;
      return Array.isArray(list) ? list.map((entry) => tidy(entry, 60)).filter(Boolean).slice(0, 3) : [];
    },
    async trends(brand, videos, candidates) {
      const answer = await ask(
        TRENDS_PROMPT,
        [
          brand,
          `Videos:\n${JSON.stringify(videos.map(({ videoId, channel, title, views, beat, seconds }) => ({ videoId, channel, title, views, beat, seconds })))}`,
          `The business's own clips (w = waiting for review, r = ready to load):\n${candidates.map((candidate) => `${candidate.ref}: ${candidate.about}`).join('\n') || 'none'}`,
        ].join('\n\n'),
        5000,
        'medium',
      );
      return answer ? firstJsonObject(answer.text) : null;
    },
  };
};

// ---------------------------------------------------------------- one brand's round

export interface TrendTools {
  /** YouTube through the brand's own connection. Null when it is not connected. */
  open?: (brand: { id: string; slug: string }) => Promise<Session | null>;
  brain?: ScoutBrain;
}

const openYoutube = async (brand: { id: string; slug: string }) => {
  const access = await accessFor(brand, 'YOUTUBE');
  return access ? openAccountSession('YOUTUBE', access) : null;
};

export type TrendRound = { brand: string; result: 'found' | 'nothing' | 'not-connected' | 'failed'; trends: number };

type Answer = { data?: unknown; error?: unknown };

/** One question to YouTube. A refusal is kept in `refused`, so the round can say why it found nothing. */
async function askYoutube(refused: string[], ask: () => Promise<Answer>): Promise<Answer | null> {
  try {
    const answer = await ask();
    if (answer.error) refused.push(typeof answer.error === 'string' ? answer.error : JSON.stringify(answer.error));
    return answer;
  } catch (err) {
    // The connection service puts YouTube's own words in different places on the error.
    refused.push([err instanceof Error ? err.message : String(err), safeJson(err)].join(' '));
    return null;
  }
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value, value && typeof value === 'object' ? [...Object.getOwnPropertyNames(value), 'error', 'errors', 'reason', 'message', 'data', 'cause'] : undefined) ?? '';
  } catch {
    return '';
  }
}

/** Asks about 50 videos or channels at a time, so one refused part does not lose the rest. */
async function byFifty(ids: string[], refused: string[], ask: (part: string[]) => Promise<Answer>): Promise<{ items: unknown[] }> {
  const parts = Array.from({ length: Math.ceil(ids.length / 50) }, (_, index) => ids.slice(index * 50, index * 50 + 50));
  const answers = await Promise.all(parts.map((part) => askYoutube(refused, () => ask(part))));
  return { items: answers.flatMap((answer) => listAt(answer?.data, 'items')) };
}

export async function scoutBrand(brandId: string, now = new Date(), tools: TrendTools = {}): Promise<TrendRound> {
  const brand = await prisma.brand.findUniqueOrThrow({ where: { id: brandId }, select: { id: true, slug: true, name: true, niche: true, memory: true } });
  // First, so a round that breaks is not tried again every hour: searching uses up YouTube's daily limit.
  await prisma.brand.update({ where: { id: brand.id }, data: { trendsTriedAt: now } });
  const finish = async (result: TrendRound['result'], note: string, trends = 0): Promise<TrendRound> => {
    await noteAgentRun(brand.id, 'TRENDS', note, now);
    return { brand: brand.slug, result, trends };
  };
  const again = 'It tries again tomorrow.';
  const refused: string[] = [];
  const failed = (note: string) => {
    if (refused.length) console.error('[trend-scout] YouTube refused', brand.slug, refused[0]!.slice(0, 500));
    return finish('failed', refused.some(isYouTubeDailyLimit) ? "YouTube's daily limit was already used up. It tries again right after the limit resets." : `${note} ${again}`);
  };
  try {
    const session = await (tools.open ?? openYoutube)(brand);
    if (!session) return await finish('not-connected', 'YouTube is not connected for this brand, so it cannot look for trends. Connect it under Setup.');
    const key = process.env.ANTHROPIC_API_KEY;
    const brain = tools.brain ?? (key ? claudeBrain(key) : null);
    if (!brain) return await finish('failed', `The AI could not be reached. ${again}`);

    const candidates = await loadCandidates(brand.id);
    const about = [`Business: ${brand.name}`, `Niche: ${brand.niche}`, ...memoryBrief(parseBrandMemory(brand.memory))].join('\n');
    const asked = await brain.words(about, candidates.slice(0, 20).map((candidate) => candidate.about.slice(0, 140)));
    const searched = asked.length ? asked : [searchWordsFrom(brand.niche)].filter(Boolean);
    const ownChannel = await youtubeOwnChannelId(session);
    const answers = await Promise.all(
      searched.map((q) =>
        askYoutube(refused, () =>
          session.execute('YOUTUBE_SEARCH_YOU_TUBE', {
            q,
            type: 'video',
            part: 'snippet',
            order: 'viewCount',
            videoDuration: 'short',
            maxResults: 50,
            publishedAfter: new Date(now.getTime() - LOOK_BACK_DAYS * DAY).toISOString(),
          }),
        ),
      ),
    );
    const found = new Map(answers.flatMap((answer) => youtubeSearchVideos(answer?.data, ownChannel)).map((video) => [video.videoId, video.channelId]));
    if (found.size === 0) return await failed('YouTube gave no answer to the search.');
    const [details, channels] = await Promise.all([
      byFifty([...found.keys()], refused, (ids) => session.execute('YOUTUBE_GET_VIDEO_DETAILS_BATCH', { id: ids, parts: ['snippet', 'statistics', 'contentDetails'] })),
      byFifty([...new Set(found.values())], refused, (ids) => session.execute('YOUTUBE_GET_CHANNEL_STATISTICS', { id: ids.join(','), part: 'statistics' })),
    ]);
    if (details.items.length === 0 || channels.items.length === 0) return await failed('YouTube did not give the numbers it needs.');

    const videos = rankOutliers(details, channels);
    let trends: Trend[] = [];
    if (videos.length >= 2) {
      const raw = await brain.trends(about, videos, candidates);
      if (!Array.isArray(asRecord(raw)?.trends)) return await finish('failed', `The AI gave no usable answer. ${again}`);
      trends = parseTrends(raw, videos, candidates);
    }
    const notes: TrendNotes = { trends, searched, looked: found.size };
    await prisma.brand.update({ where: { id: brand.id }, data: { trendNotes: JSON.stringify(notes), trendsAt: now } });
    const clips = trends.reduce((sum, trend) => sum + trend.clips.length, 0);
    return await finish(
      trends.length ? 'found' : 'nothing',
      trends.length
        ? `Looked at ${found.size} short videos and found ${trends.length} idea${trends.length === 1 ? '' : 's'} that work now: ${trends.map((trend) => trend.title).join('; ')}. ${clips} of your own clips suit them.`
        : `Looked at ${found.size} short videos. Nothing stood out enough to copy the idea this week.`,
      trends.length,
    );
  } catch (err) {
    console.error('[trend-scout]', brand.slug, err);
    return finish('failed', `This round hit a problem. ${again}`);
  }
}

/**
 * Hourly: the brands whose week is up, a few at a time. Each is tried once per
 * YouTube day, starting just after the daily limit resets (about 08:15 UTC):
 * all channels share one limit, and by the afternoon it is often used up.
 */
export async function runTrendPass(maxBrands = 2, now = new Date(), tools: TrendTools = {}): Promise<TrendRound[]> {
  const lastReset = new Date(nextYouTubeLimitReset(now).getTime() - DAY);
  const due = await prisma.brand.findMany({
    where: {
      contentMode: 'DRIVE_LIBRARY',
      audience: { not: 'MADE_FOR_KIDS' },
      AND: [
        { OR: [{ trendsAt: null }, { trendsAt: { lt: new Date(now.getTime() - EVERY_MS) } }] },
        { OR: [{ trendsTriedAt: null }, { trendsTriedAt: { lt: lastReset } }] },
      ],
    },
    orderBy: { trendsTriedAt: { sort: 'asc', nulls: 'first' } },
    take: maxBrands,
    select: { id: true },
  });
  return Promise.all(due.map((brand) => scoutBrand(brand.id, now, tools)));
}

// ---------------------------------------------------------------- the owner's side

/**
 * "Load this one next": the clip goes to the front of the line, and its
 * caption is written along the trend's idea. Null when it is no longer in line.
 */
export async function pickTrendClip(brandId: string, clipId: string): Promise<{ about: string } | null> {
  const brand = await prisma.brand.findUnique({ where: { id: brandId }, select: { trendNotes: true } });
  const trend = parseTrendNotes(brand?.trendNotes)?.trends.find((entry) => entry.clips.some((clip) => clip.kind === 'READY' && clip.id === clipId));
  if (!trend) return null;
  const updated = await prisma.driveSourceClip.updateMany({ where: { id: clipId, brandId, status: 'QUEUED' }, data: { forceInclude: true, trendAngle: trend.how } });
  return updated.count === 1 ? { about: trend.clips.find((clip) => clip.id === clipId)!.about } : null;
}

export interface TrendClipView {
  id: string;
  about: string;
  fit: string;
  /** WAITING: in the review list as `itemId`. READY: can be brought forward. NEXT: already was. */
  state: 'WAITING' | 'READY' | 'NEXT';
  itemId: string | null;
}

/** For the brand page: the ideas, with each clip where it is now. Clips already posted, rejected or set aside drop out. */
export async function trendsView(brandId: string) {
  const brand = await prisma.brand.findUnique({ where: { id: brandId }, select: { trendNotes: true, trendsAt: true } });
  const notes = parseTrendNotes(brand?.trendNotes);
  const picked = notes?.trends.flatMap((trend) => trend.clips) ?? [];
  const [waiting, queued] = picked.length
    ? await Promise.all([
        prisma.contentItem.findMany({ where: { brandId, status: 'PENDING_APPROVAL', copyOfId: null }, select: { id: true, topic: true, rawAssetPath: true } }),
        prisma.driveSourceClip.findMany({ where: { brandId, id: { in: picked.map((clip) => clip.id) } }, select: { id: true, status: true, forceInclude: true, driveFileId: true } }),
      ])
    : [[], []];
  const place = (clip: Trend['clips'][number]): TrendClipView[] => {
    const row = queued.find((entry) => entry.id === clip.id);
    const item = waiting.find((entry) => (clip.kind === 'WAITING' ? entry.id === clip.id : !!row && driveFileIdFromAssetPath(entry.rawAssetPath) === row.driveFileId));
    if (item) return [{ id: clip.id, about: item.topic, fit: clip.fit, state: 'WAITING', itemId: item.id }];
    if (row?.status === 'QUEUED') return [{ id: clip.id, about: clip.about, fit: clip.fit, state: row.forceInclude ? 'NEXT' : 'READY', itemId: null }];
    return [];
  };
  return {
    at: brand?.trendsAt ?? null,
    looked: notes?.looked ?? 0,
    searched: notes?.searched ?? [],
    trends: (notes?.trends ?? []).map((trend) => ({ ...trend, clips: trend.clips.flatMap(place) })),
  };
}
