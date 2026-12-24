import { prisma } from '../prisma/client.js';
import { loadOwnerDecisions, parseClipTaste, type ClipTaste } from './clip-taste.js';
import { loadVoiceBrief } from './owner-voice.js';
import { memoryBrief, parseBrandMemory } from './brand-memory.js';
import { parsePerformanceNotes, performanceBrief, type PerformanceNotes } from './performance-learning.js';

/**
 * What an AI Studio brand's idea generator remembers.
 *
 * Without this the generator starts from nothing every time: it could hand
 * back an idea the owner rejected last week, or one that is already
 * waiting. With it, every new batch is written knowing
 *  - what has already been made for this brand (never repeat it),
 *  - what the owner rejected (never again — with the owner's own note),
 *  - what the owner swapped out with Reshuffle (not wanted now),
 *  - what the owner approved (more in this direction), and
 *  - the short note on the brand's taste (clip-taste.ts).
 *
 * Per brand only; nothing here crosses to another brand.
 */
export interface IdeaMemory {
  /** Titles already made for this brand and not rejected: waiting, scheduled, posted, or still an idea. */
  made: string[];
  /** Titles the owner approved, newest first. */
  approved: string[];
  /** Titles the owner rejected, newest first, with the owner's note when there is one. */
  rejected: Array<{ topic: string; note: string | null }>;
  /** Titles swapped out with Reshuffle, newest first. */
  skipped: string[];
  taste: ClipTaste | null;
  /** What this brand's posted videos showed (performance-learning.ts); null until two have been measured. */
  performance?: PerformanceNotes | null;
  /** The brand's shared memory (brand-memory.ts), as brief lines. */
  brand?: string[];
  /** How the owner words titles and captions (owner-voice.ts), as brief lines. */
  voice?: string[];
}

const MADE_TO_SHOW = 60;
const DECISIONS_TO_SHOW = 20;
const SKIPPED_TO_SHOW = 40;
/** How many swapped-out titles a brand keeps. */
export const SKIPPED_TOPICS_KEPT = 120;

const tidy = (value: string | null | undefined) => (value ?? '').trim().replace(/\s+/g, ' ').slice(0, 140);

export function parseSkippedTopics(stored: string | null | undefined): string[] {
  if (!stored) return [];
  try {
    const raw: unknown = JSON.parse(stored);
    return Array.isArray(raw) ? raw.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0) : [];
  } catch {
    return [];
  }
}

/** The stored list with more titles added: newest last, no repeats, capped. */
export function addSkippedTopics(stored: string | null | undefined, topics: string[]): string {
  const added = topics.map(tidy).filter(Boolean);
  const dropped = new Set(added.map((topic) => topic.toLowerCase()));
  const kept = parseSkippedTopics(stored).filter((topic) => !dropped.has(topic.toLowerCase()));
  return JSON.stringify([...kept, ...added].slice(-SKIPPED_TOPICS_KEPT));
}

export async function loadIdeaMemory(brandId: string): Promise<IdeaMemory> {
  const [brand, made, decisions, voice] = await Promise.all([
    prisma.brand.findUnique({ where: { id: brandId }, select: { clipTaste: true, skippedTopics: true, performanceNotes: true, memory: true } }),
    prisma.contentItem.findMany({
      where: { brandId, copyOfId: null, status: { not: 'REJECTED' } },
      orderBy: { createdAt: 'desc' },
      take: MADE_TO_SHOW,
      select: { topic: true },
    }),
    loadOwnerDecisions(brandId, DECISIONS_TO_SHOW),
    loadVoiceBrief(brandId).catch(() => [] as string[]),
  ]);
  return {
    made: made.map((item) => tidy(item.topic)).filter(Boolean),
    approved: decisions.approved.map((entry) => entry.shows),
    rejected: decisions.rejected.map((entry) => ({ topic: entry.shows, note: entry.note })),
    skipped: parseSkippedTopics(brand?.skippedTopics).slice(-SKIPPED_TO_SHOW).reverse(),
    taste: parseClipTaste(brand?.clipTaste),
    performance: parsePerformanceNotes(brand?.performanceNotes),
    brand: memoryBrief(parseBrandMemory(brand?.memory)),
    voice,
  };
}

/** The lines added to the idea generator's brief. Empty when there is nothing to remember yet. */
export function ideaMemoryBrief(memory: IdeaMemory | null | undefined): string[] {
  if (!memory) return [];
  const list = (entries: string[]) => entries.map((entry) => `- ${entry}`).join('\n');
  return [
    ...(memory.brand ?? []),
    ...(memory.voice ?? []),
    ...performanceBrief(memory.performance),
    memory.taste?.uses ? `What you have learned about this brand from the owner's decisions so far — it uses: ${memory.taste.uses}` : null,
    memory.taste?.avoids ? `…and it turns down: ${memory.taste.avoids}` : null,
    memory.approved.length ? `Ideas the owner APPROVED (more in this direction, but never the same idea again):\n${list(memory.approved)}` : null,
    memory.rejected.length
      ? `Ideas the owner REJECTED (never offer these, or a reworded version of them, again):\n${list(
          memory.rejected.map((entry) => `${entry.topic}${entry.note ? ` — owner's note: ${entry.note}` : ''}`),
        )}`
      : null,
    memory.skipped.length ? `Ideas the owner swapped out without deciding (do not offer these again for now):\n${list(memory.skipped)}` : null,
    memory.made.length ? `Already made for this brand (do not repeat or closely rephrase any of these):\n${list(memory.made)}` : null,
  ].filter((line): line is string => line !== null);
}

const key = (topic: string) => topic.trim().toLowerCase().replace(/\s+/g, ' ');

/** Every title the generator must not hand back, for a plain equality check on its answer. */
export function topicsToAvoid(memory: IdeaMemory | null | undefined): Set<string> {
  if (!memory) return new Set();
  return new Set([...memory.made, ...memory.skipped, ...memory.rejected.map((entry) => entry.topic), ...memory.approved].map(key));
}

export const sameTopic = (a: string, b: string) => key(a) === key(b);
