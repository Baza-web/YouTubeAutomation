import type { Platform } from '@baza/shared';
import { prisma } from '../prisma/client.js';
import { askClaude, firstJsonObject, modelLadder } from '../common/ai/claude.js';
import { SocialConnectionService } from '../integration/social-connection.service.js';
import type { AccountAccess } from '../schedule/account-stats.js';
import { measureDuePosts } from '../schedule/result-tracker.js';
import { formatLocal, isValidTimeZone } from '../schedule/time-zone.js';
import { noteAgentRun } from './agent-run.js';

/**
 * The learning agent, for AI Studio brands.
 *
 * Every video this app posts to YouTube is read once, about a day after it
 * went out (schedule/result-tracker.ts), so every video is compared at the
 * same age. Once a brand has at least two such readings, this agent lays
 * them side by side, with each video's title, caption, script, length of
 * script and posting time, and asks Claude why the stronger ones did
 * better than the weaker ones. The answer is a short note, kept on the
 * brand:
 *   - what is working and what is not, each with the evidence,
 *   - what to do differently in the next video, and
 *   - one line per video saying why it landed where it did.
 * The idea generator and the script writer read the note before they
 * write the next video (idea-memory.ts, pipeline.service.ts), and the
 * brand page shows it.
 *
 * Per brand only: one brand's numbers never shape another brand's videos.
 * Read-only on every platform. Never throws.
 */

export interface PostVerdict {
  /** The video's id on the platform (PostMeasurement.externalId). */
  id: string;
  title: string;
  /** How it did against this brand's own other videos. */
  result: 'ABOVE' | 'AVERAGE' | 'BELOW';
  why: string;
}

export interface PerformanceNotes {
  summary: string;
  working: string[];
  notWorking: string[];
  nextTime: string[];
  confidence: 'LOW' | 'MEDIUM' | 'HIGH';
  posts: PostVerdict[];
}

/** Fewer than this many measured videos and there is nothing to compare yet. */
export const MIN_POSTS_TO_LEARN = 2;
/** Newest measured videos looked at in one note. */
const POSTS_TO_READ = 30;
const SCRIPT_CHARS = 700;

const socialConnectionService = new SocialConnectionService(process.env.COMPOSIO_API_KEY);

const SYSTEM_PROMPT = `You are the learning agent of a short-video studio. You look at how one
channel's own videos did a day after they were posted, and work out WHY the
stronger ones did better than the weaker ones, so the next video is better.

You are given, for each video: its title, caption, script, the local day and
time it went out, and its views, likes and comments about one day after
posting. Every video was read at the same age, so the numbers are fair to
compare. "score" is views + 5 x likes + 10 x comments, scaled to exactly
24 hours; "vsMedian" is that score divided by the channel's median score.

How to reason:
- Compare videos with each other on THIS channel only. Look for what the
  stronger videos share that the weaker ones lack: the topic, the first line
  (the hook), how fast the script gets to the point, the title wording, the
  caption, the length of the script, the day and hour it went out.
- Only claim a pattern the numbers support. With fewer than 5 videos, say the
  evidence is thin and set confidence LOW; one strong video is a hint, not a
  rule. Never invent numbers, comments or audience reactions you were not
  given. You cannot see retention or watch time, so do not claim to.
- A brand-new channel gets few views at first for reasons that have nothing
  to do with the video. If every number is tiny, say so and keep the
  advice modest.
- For a made-for-kids channel, comments are switched off by YouTube and
  likes are few, so judge mostly by views.
- Advice must be concrete and something the next video can actually do
  ("open with the question in the first second", "name the animal in the
  title"), never generic ("make better content").
- Stay inside the channel's niche and its safety rules.

Answer with ONE JSON object and nothing else:
{
  "summary": "two or three plain sentences on what the numbers say so far",
  "working": ["up to 4 things that are working, each with the evidence in a few words"],
  "notWorking": ["up to 4 things that are not working, each with the evidence"],
  "nextTime": ["up to 5 concrete things to do in the next video"],
  "confidence": "LOW" | "MEDIUM" | "HIGH",
  "posts": [{ "id": "the video's id exactly as given", "result": "ABOVE" | "AVERAGE" | "BELOW", "why": "one short sentence" }]
}
Write in plain, simple English that a busy owner reads in ten seconds.`;

interface MeasuredPost {
  id: string;
  title: string;
  caption: string | null;
  script: string | null;
  postedLocal: string;
  views: number;
  likes: number;
  comments: number;
  ageHours: number;
  score: number;
}

const tidyLines = (value: unknown, max: number): string[] =>
  Array.isArray(value)
    ? value
        .filter((line): line is string => typeof line === 'string' && line.trim().length > 0)
        .map((line) => line.trim().replace(/\s+/g, ' ').slice(0, 240))
        .slice(0, max)
    : [];

/** The stored note, or null when there is none or it cannot be read. */
export function parsePerformanceNotes(stored: string | null | undefined): PerformanceNotes | null {
  if (!stored) return null;
  try {
    const raw = JSON.parse(stored) as Record<string, unknown>;
    return cleanLessonNotes(raw, null);
  } catch {
    return null;
  }
}

/** Tidies a lesson note from Claude (also used by the reach agent). `known` maps the video ids it was shown to their titles. */
export function cleanLessonNotes(raw: Record<string, unknown>, known: Map<string, string> | null): PerformanceNotes | null {
  const summary = typeof raw.summary === 'string' ? raw.summary.trim().slice(0, 600) : '';
  if (!summary) return null;
  const confidence = raw.confidence === 'HIGH' || raw.confidence === 'MEDIUM' ? raw.confidence : 'LOW';
  const posts: PostVerdict[] = [];
  for (const entry of Array.isArray(raw.posts) ? raw.posts : []) {
    if (!entry || typeof entry !== 'object') continue;
    const post = entry as Record<string, unknown>;
    const id = typeof post.id === 'string' ? post.id : '';
    // A verdict on a video the agent was not shown is dropped.
    if (!id || (known && !known.has(id))) continue;
    const result = post.result === 'ABOVE' || post.result === 'BELOW' ? post.result : 'AVERAGE';
    const why = typeof post.why === 'string' ? post.why.trim().slice(0, 240) : '';
    const title = known?.get(id) ?? (typeof post.title === 'string' ? post.title : '');
    posts.push({ id, title, result, why });
  }
  return {
    summary,
    working: tidyLines(raw.working, 4),
    notWorking: tidyLines(raw.notWorking, 4),
    nextTime: tidyLines(raw.nextTime, 5),
    confidence,
    posts,
  };
}

/** The lines the idea generator and script writer are given. Empty when nothing has been learned yet. */
export function performanceBrief(notes: PerformanceNotes | null | undefined): string[] {
  if (!notes) return [];
  const list = (entries: string[]) => entries.map((entry) => `- ${entry}`).join('\n');
  const weight = notes.confidence === 'LOW' ? ' (early evidence — treat as a hint, not a rule)' : '';
  return [
    `What this channel's posted videos have shown so far${weight}: ${notes.summary}`,
    notes.working.length ? `Working on this channel — do more of this:\n${list(notes.working)}` : null,
    notes.notWorking.length ? `Not working on this channel — avoid this:\n${list(notes.notWorking)}` : null,
    notes.nextTime.length ? `For the next video:\n${list(notes.nextTime)}` : null,
  ].filter((line): line is string => line !== null);
}

export async function loadPerformanceNotes(brandId: string): Promise<PerformanceNotes | null> {
  const brand = await prisma.brand.findUnique({ where: { id: brandId }, select: { performanceNotes: true } });
  return parsePerformanceNotes(brand?.performanceNotes);
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

async function accessFor(brand: { id: string; slug: string }, platform: Platform): Promise<AccountAccess | null> {
  const apiKey = process.env.COMPOSIO_API_KEY;
  if (!apiKey || !socialConnectionService.isConfigured) return null;
  const connected = await socialConnectionService.getConnectedAccount(brand.id, platform).catch(() => null);
  if (!connected) return null;
  return { apiKey, userId: connected.userId ?? brand.slug, connectedAccountId: connected.composioConnectedAccountId, pageId: connected.pageId };
}

/** This brand's measured videos, newest first, each joined to the video it was made from. */
export async function loadMeasuredPosts(brandId: string, timeZone: string): Promise<MeasuredPost[]> {
  const rows = await prisma.postMeasurement.findMany({
    where: { brandId, platform: 'YOUTUBE' },
    orderBy: { publishedAt: 'desc' },
    take: POSTS_TO_READ,
  });
  if (rows.length === 0) return [];
  const logs = await prisma.publishLog.findMany({
    where: { platform: 'YOUTUBE', externalId: { in: rows.map((row) => row.externalId) }, contentItem: { brandId } },
    select: { externalId: true, contentItem: { select: { topic: true, caption: true, scriptText: true } } },
  });
  const byId = new Map(logs.map((log) => [log.externalId, log.contentItem]));
  const zone = isValidTimeZone(timeZone) ? timeZone : 'UTC';
  return rows.flatMap((row) => {
    const item = byId.get(row.externalId);
    if (!item) return [];
    return [
      {
        id: row.externalId,
        title: item.topic,
        caption: item.caption ? item.caption.slice(0, 400) : null,
        script: item.scriptText ? item.scriptText.slice(0, SCRIPT_CHARS) : null,
        postedLocal: formatLocal(row.publishedAt, zone),
        views: row.views,
        likes: row.likes,
        comments: row.comments,
        ageHours: Math.round(row.ageHours),
        score: (row.views + 5 * row.likes + 10 * row.comments) / Math.sqrt(Math.max(1, row.ageHours / 24)),
      },
    ];
  });
}

export interface LearningPass {
  brand: string;
  measured: number;
  learned: boolean;
  posts: number;
  error?: string;
}

/**
 * One pass on one brand: take the day-after reading of anything posted a
 * day ago, and when there is a reading the note has not seen yet, write the
 * note again from every reading.
 */
export async function learnFromPosts(brandId: string, now = new Date(), options: { force?: boolean } = {}): Promise<LearningPass> {
  const brand = await prisma.brand.findUnique({
    where: { id: brandId },
    select: {
      id: true,
      slug: true,
      name: true,
      niche: true,
      audience: true,
      contentMode: true,
      enabledPlatforms: true,
      audienceTimeZone: true,
      performanceNotesPosts: true,
    },
  });
  const pass: LearningPass = { brand: brand?.slug ?? brandId, measured: 0, learned: false, posts: 0 };
  if (!brand || brand.contentMode !== 'AUTOMATED') return pass;
  const said: string[] = [];
  try {
    const platforms = JSON.parse(brand.enabledPlatforms) as Platform[];
    if (Array.isArray(platforms) && platforms.includes('YOUTUBE')) {
      const access = await accessFor(brand, 'YOUTUBE');
      // Same reading the timing agent takes; whichever agent gets there first saves it once.
      if (access) pass.measured = await measureDuePosts(brand.id, access, now).catch(() => 0);
    }
    const posts = await loadMeasuredPosts(brand.id, brand.audienceTimeZone);
    pass.posts = posts.length;
    if (posts.length < MIN_POSTS_TO_LEARN) {
      const posted = await prisma.publishLog.count({ where: { platform: 'YOUTUBE', contentItem: { brandId: brand.id } } });
      said.push(
        posted === 0
          ? 'Waiting for the first video to go out.'
          : `Waiting: ${posts.length} of ${MIN_POSTS_TO_LEARN} videos measured. Each video is measured a day after it goes out, and the first lessons come once two can be compared.`,
      );
      return pass;
    }
    if (!options.force && posts.length === brand.performanceNotesPosts) {
      said.push(`Nothing new to learn from — the note already covers all ${posts.length} measured videos.`);
      return pass;
    }
    const notes = await writeNotes(brand, posts);
    if (!notes) {
      said.push('Could not write the lessons this time; it tries again within the hour.');
      return pass;
    }
    await prisma.brand.update({
      where: { id: brand.id },
      data: { performanceNotes: JSON.stringify(notes), performanceNotesAt: now, performanceNotesPosts: posts.length },
    });
    pass.learned = true;
    said.push(`Compared ${posts.length} posted videos and updated the lessons. ${notes.nextTime[0] ? `Next time: ${notes.nextTime[0]}` : ''}`.trim());
  } catch (err) {
    pass.error = err instanceof Error ? err.message : String(err);
    said.push('This pass hit a problem and will be tried again on the next one.');
    console.error('[learning] pass failed', brand.slug, err);
  } finally {
    if (pass.measured) said.unshift(`Measured ${pass.measured} video${pass.measured === 1 ? '' : 's'} a day after posting.`);
    await noteAgentRun(brand.id, 'LEARNING', said.join(' '), now);
  }
  return pass;
}

async function writeNotes(
  brand: { name: string; niche: string; audience: string },
  posts: MeasuredPost[],
): Promise<PerformanceNotes | null> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return null;
  const middle = median(posts.map((post) => post.score)) || 1;
  const shown = posts.map((post) => ({
    id: post.id,
    title: post.title,
    postedLocal: post.postedLocal,
    views: post.views,
    likes: post.likes,
    comments: post.comments,
    readAfterHours: post.ageHours,
    score: Math.round(post.score * 10) / 10,
    vsMedian: Math.round((post.score / middle) * 100) / 100,
    caption: post.caption,
    script: post.script,
  }));
  const answer = await askClaude({
    apiKey,
    models: modelLadder('LEARNING_AGENT_MODEL', 'claude-opus-5-5'),
    system: SYSTEM_PROMPT,
    content: [
      `Channel: ${brand.name}`,
      `Niche: ${brand.niche}`,
      `Audience: ${brand.audience === 'MADE_FOR_KIDS' ? 'made for kids (YouTube switches comments off)' : 'general'}`,
      `Videos, newest first, each read about one day after posting:`,
      JSON.stringify(shown, null, 1),
    ].join('\n'),
    maxTokens: 4000,
    effort: 'medium',
    timeoutMs: 120_000,
    label: 'learning-agent',
  });
  if (!answer) return null;
  const raw = firstJsonObject(answer.text);
  if (!raw || typeof raw !== 'object') return null;
  return cleanLessonNotes(raw as Record<string, unknown>, new Map(posts.map((post) => [post.id, post.title])));
}

/** The hourly pass over every AI Studio brand, within a time budget. */
export async function runLearningPass(budgetMs: number, now = new Date()): Promise<LearningPass[]> {
  const deadline = Date.now() + budgetMs;
  const brands = await prisma.brand.findMany({
    where: { contentMode: 'AUTOMATED' },
    orderBy: { performanceNotesAt: { sort: 'asc', nulls: 'first' } },
    select: { id: true },
  });
  const results: LearningPass[] = [];
  for (let index = 0; index < brands.length; index += 3) {
    if (Date.now() > deadline) break;
    results.push(...(await Promise.all(brands.slice(index, index + 3).map((brand) => learnFromPosts(brand.id, now)))));
  }
  return results;
}
