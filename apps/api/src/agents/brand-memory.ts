import { createHash } from 'node:crypto';
import { prisma } from '../prisma/client.js';
import { askClaude, firstJsonObject, modelLadder } from '../common/ai/claude.js';
import { parseClipTaste } from './clip-taste.js';
import { parsePerformanceNotes } from './performance-learning.js';
import { noteAgentRun } from './agent-run.js';
import { parseOwnerVoice, refreshOwnerVoice, type OwnerVoice } from './owner-voice.js';
import { loadExperimentBrief } from './experiments.js';
import { payoffRows, payoffScore, summarisePayoff } from './comment-lessons.js';

/**
 * The brand memory: one short page per brand that every agent reads before
 * it works. Each agent already learns something on its own (the niche agent
 * from approvals and rejects, the learning agent from posted results, the
 * reach agent from non-follower reach, the timing agent from the account's
 * hours, the engagement agents from what was posted or put aside). The
 * memory keeper gathers all of it, plus the brand's own recent numbers, and
 * writes one consistent page: what works, what to avoid, the voice, the
 * timing, and what to watch next. It is rewritten only when the evidence
 * changed, at most once a day.
 */

export interface BrandMemory {
  summary: string;
  works: string[];
  avoid: string[];
  voice: string;
  timing: string;
  watch: string[];
}

const REWRITE_EVERY_MS = 20 * 3_600_000;
const DAYS = 30;

function tidy(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

function list(value: unknown, max: number, each: number): string[] {
  return Array.isArray(value) ? value.map((entry) => tidy(entry, each)).filter(Boolean).slice(0, max) : [];
}

export function parseBrandMemory(stored: string | null | undefined): BrandMemory | null {
  if (!stored) return null;
  const raw = firstJsonObject(stored) as Record<string, unknown> | null;
  if (!raw) return null;
  const memory: BrandMemory = {
    summary: tidy(raw.summary, 400),
    works: list(raw.works, 6, 220),
    avoid: list(raw.avoid, 6, 220),
    voice: tidy(raw.voice, 300),
    timing: tidy(raw.timing, 300),
    watch: list(raw.watch, 4, 220),
  };
  return memory.summary || memory.works.length || memory.avoid.length ? memory : null;
}

/** The lines every agent adds to its brief. Empty when nothing is known yet. */
export function memoryBrief(memory: BrandMemory | null | undefined): string[] {
  if (!memory) return [];
  const bullets = (entries: string[]) => entries.map((entry) => `- ${entry}`).join('\n');
  return [
    `BRAND MEMORY (what this business has learned so far; follow it unless it clearly does not apply):`,
    memory.summary || null,
    memory.works.length ? `What works:\n${bullets(memory.works)}` : null,
    memory.avoid.length ? `Avoid:\n${bullets(memory.avoid)}` : null,
    memory.voice ? `Voice: ${memory.voice}` : null,
  ].filter((line): line is string => !!line);
}

export async function loadMemoryBrief(brandId: string): Promise<string[]> {
  const brand = await prisma.brand.findUnique({ where: { id: brandId }, select: { memory: true } }).catch(() => null);
  return memoryBrief(parseBrandMemory(brand?.memory));
}

// ---------------------------------------------------------------- evidence

export interface MemoryEvidence {
  brand: { name: string; niche: string; audience: string; studio: string; timeZone: string; tone: string | null };
  ownerApproved: string[];
  ownerRejected: string[];
  /** How the owner writes, from their own edits. Left out until it is known. */
  ownerWriting?: OwnerVoice;
  /** What caption tests proved. Left out until one has. */
  provenByTests?: string[];
  clipTaste: { uses: string; avoids: string } | null;
  performance: { summary: string; working: string[]; notWorking: string[] } | null;
  reach: { nonFollowerShare: number | null; notes: unknown };
  timing: Array<{ platform: string; verdict: string; confidence: string }>;
  published30d: Record<string, number>;
  bestPosts: Array<{ platform: string; views: number; likes: number; reach: number | null; title: string | null }>;
  weakPosts: Array<{ platform: string; views: number; likes: number; reach: number | null; title: string | null }>;
  comments: { posted: number; postedByAgent: number; putAside: string[]; postedExamples: string[]; measured: number; answered: number; removed: number; bestReceived: string[] };
}

export async function gatherEvidence(brandId: string, now = new Date()): Promise<MemoryEvidence | null> {
  const since = new Date(now.getTime() - DAYS * 86_400_000);
  const brand = await prisma.brand.findUnique({
    where: { id: brandId },
    select: {
      name: true,
      niche: true,
      audience: true,
      contentMode: true,
      audienceTimeZone: true,
      clipTaste: true,
      ownerVoice: true,
      performanceNotes: true,
      reachNotes: true,
      nonFollowerShare: true,
      moodboard: { select: { toneNotes: true } },
    },
  });
  if (!brand) return null;
  const [proven, payoff, decisions, profiles, published, measurements, posted, putAside] = await Promise.all([
    loadExperimentBrief(brandId),
    payoffRows(brandId, now),
    prisma.approvalDecision.findMany({
      where: { contentItem: { brandId }, decidedAt: { gte: since } },
      orderBy: { decidedAt: 'desc' },
      take: 40,
      select: { decision: true, note: true, contentItem: { select: { topic: true, caption: true } } },
    }),
    prisma.bestTimeProfile.findMany({ where: { brandId }, select: { platform: true, verdict: true, summary: true, confidence: true } }),
    prisma.publishLog.findMany({ where: { contentItem: { brandId }, publishedAt: { gte: since } }, select: { platform: true } }),
    prisma.postMeasurement.findMany({ where: { brandId, publishedAt: { gte: since } }, orderBy: { views: 'desc' }, take: 60 }),
    prisma.engagementTask.findMany({ where: { brandId, status: 'POSTED', decidedAt: { gte: since } }, orderBy: { decidedAt: 'desc' }, take: 30, select: { draft: true, postedBy: true } }),
    prisma.engagementTask.findMany({
      where: { brandId, status: 'SKIPPED', reviewNote: { not: null }, decidedAt: { gte: since } },
      orderBy: { decidedAt: 'desc' },
      take: 8,
      select: { reviewNote: true },
    }),
  ]);

  // Titles for measured posts, from their publish log.
  const ids = measurements.map((row) => row.externalId);
  const logs = ids.length
    ? await prisma.publishLog.findMany({ where: { externalId: { in: ids } }, select: { externalId: true, contentItem: { select: { topic: true } } } })
    : [];
  const titleOf = new Map(logs.map((log) => [log.externalId, log.contentItem.topic]));
  const shape = (row: (typeof measurements)[number]) => ({ platform: row.platform, views: row.views, likes: row.likes, reach: row.reach, title: titleOf.get(row.externalId)?.slice(0, 120) ?? null });
  const usable = measurements.filter((row) => row.ageHours >= 24);
  const sorted = [...usable].sort((a, b) => (b.reach ?? b.views) - (a.reach ?? a.views));

  const payoffSummary = summarisePayoff(payoff, now);
  const published30d: Record<string, number> = {};
  for (const row of published) published30d[row.platform] = (published30d[row.platform] ?? 0) + 1;
  const describe = (item: { topic: string; caption: string | null }) => tidy(item.topic, 120) || tidy(item.caption, 120);
  const performance = parsePerformanceNotes(brand.performanceNotes);
  let reachNotes: unknown = null;
  try {
    reachNotes = brand.reachNotes ? JSON.parse(brand.reachNotes) : null;
  } catch {
    reachNotes = null;
  }

  return {
    brand: {
      name: brand.name,
      niche: brand.niche,
      audience: brand.audience,
      studio: brand.contentMode === 'DRIVE_LIBRARY' ? 'Human Studio (real clips from the owner\'s Drive)' : brand.contentMode === 'DRIVE_AUTO_POST' ? 'Auto Post' : 'AI Studio (made by AI)',
      timeZone: brand.audienceTimeZone,
      tone: brand.moodboard?.toneNotes?.slice(0, 500) ?? null,
    },
    ownerApproved: decisions.filter((row) => row.decision === 'APPROVED').map((row) => describe(row.contentItem)).filter(Boolean).slice(0, 12),
    ownerRejected: decisions
      .filter((row) => row.decision === 'REJECTED')
      .map((row) => `${describe(row.contentItem)}${row.note ? ` (owner: ${tidy(row.note, 120)})` : ''}`)
      .filter(Boolean)
      .slice(0, 12),
    ownerWriting: parseOwnerVoice(brand.ownerVoice) ?? undefined,
    provenByTests: proven.length ? proven : undefined,
    clipTaste: parseClipTaste(brand.clipTaste),
    performance: performance ? { summary: performance.summary, working: performance.working, notWorking: performance.notWorking } : null,
    reach: { nonFollowerShare: brand.nonFollowerShare, notes: reachNotes },
    timing: profiles.map((row) => ({ platform: row.platform, verdict: tidy(row.verdict || row.summary, 300), confidence: row.confidence })),
    published30d,
    bestPosts: sorted.slice(0, 4).map(shape),
    weakPosts: sorted.length > 6 ? sorted.slice(-3).map(shape) : [],
    comments: {
      posted: posted.length,
      postedByAgent: posted.filter((row) => row.postedBy === 'AGENT').length,
      putAside: putAside.map((row) => tidy(row.reviewNote, 120)).filter(Boolean),
      postedExamples: posted.slice(0, 4).map((row) => tidy(row.draft, 200)),
      measured: payoffSummary.checked,
      answered: payoffSummary.answered,
      removed: payoffSummary.gone,
      bestReceived: payoff.filter((row) => payoffScore(row) > 0).sort((a, b) => payoffScore(b) - payoffScore(a)).slice(0, 3).map((row) => tidy(row.draft, 200)),
    },
  };
}

/** A fingerprint of the evidence, so the memory is only rewritten when something changed. */
export function evidenceKey(evidence: MemoryEvidence): string {
  return createHash('sha256').update(JSON.stringify(evidence)).digest('hex').slice(0, 32);
}

const MEMORY_PROMPT = `You keep the memory of one small business's social media: a short page that every AI agent working for it reads before it acts (the agents that pick clips, write ideas and captions, check reach, time posts, and write comments).

You get the evidence: the owner's own approvals and rejects, what each agent has learned, and recent numbers. Write what a sharp social media manager would want a new colleague to know on day one.

Rules:
- Only what the evidence supports. Never invent numbers, products, prices or facts. When the evidence is thin, say so in "watch" and keep the rest short.
- The owner's decisions outrank everything else. Numbers outrank general advice.
- Concrete and short: "Close-ups of engraved pet pendants get approved; men's chunky rings get rejected" beats "Post engaging content".
- Plain words. No hashtags. Same language as the evidence (English unless the evidence is in another language).

Reply with JSON only:
{"summary":"two sentences: who this brand is for and what it is learning","works":["up to 6"],"avoid":["up to 6"],"voice":"how it should sound","timing":"one line on when to post","watch":["up to 4 open questions or things to test next"]}`;

export async function writeMemory(evidence: MemoryEvidence): Promise<BrandMemory | null> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return null;
  const answer = await askClaude({
    apiKey,
    models: modelLadder('BRAND_MEMORY_MODEL', 'claude-opus-5-5'),
    system: MEMORY_PROMPT,
    content: `Evidence:\n${JSON.stringify(evidence, null, 1).slice(0, 24_000)}`,
    maxTokens: 2500,
    effort: 'medium',
    timeoutMs: 120_000,
    label: 'brand-memory',
  });
  return answer ? parseBrandMemory(answer.text) : null;
}

export interface MemoryPass {
  brand: string;
  rewritten: boolean;
  note: string;
}

/** Rewrites one brand's memory when its evidence changed (and the last rewrite is old enough, unless forced). */
export async function refreshBrandMemory(brandId: string, now = new Date(), force = false): Promise<MemoryPass> {
  const brand = await prisma.brand.findUniqueOrThrow({ where: { id: brandId }, select: { slug: true, memoryAt: true, memoryKey: true } });
  if (!force && brand.memoryAt && now.getTime() - brand.memoryAt.getTime() < REWRITE_EVERY_MS) return { brand: brand.slug, rewritten: false, note: 'recent' };
  const evidence = await gatherEvidence(brandId, now);
  if (!evidence) return { brand: brand.slug, rewritten: false, note: 'no brand' };
  const key = evidenceKey(evidence);
  if (!force && key === brand.memoryKey) {
    await prisma.brand.update({ where: { id: brandId }, data: { memoryAt: now } });
    return { brand: brand.slug, rewritten: false, note: 'nothing new' };
  }
  const memory = await writeMemory(evidence);
  if (!memory) return { brand: brand.slug, rewritten: false, note: 'could not write' };
  await prisma.brand.update({ where: { id: brandId }, data: { memory: JSON.stringify(memory), memoryAt: now, memoryKey: key } });
  await noteAgentRun(brandId, 'MANAGER', `Brand memory updated: ${memory.summary.slice(0, 300)}`, now);
  return { brand: brand.slug, rewritten: true, note: memory.summary };
}

/** Hourly: the brands whose memory is oldest first, within the time budget. */
export async function runMemoryPass(budgetMs: number, now = new Date()): Promise<MemoryPass[]> {
  const started = Date.now();
  const brands = await prisma.brand.findMany({ orderBy: { memoryAt: { sort: 'asc', nulls: 'first' } }, select: { id: true } });
  const out: MemoryPass[] = [];
  for (let index = 0; index < brands.length; index += 3) {
    if (Date.now() - started > budgetMs) break;
    out.push(
      ...(await Promise.all(
        brands.slice(index, index + 3).map(async (brand) => {
          // First, so a new note on the owner's wording is part of the evidence.
          await refreshOwnerVoice(brand.id, undefined, now);
          return refreshBrandMemory(brand.id, now).catch((err) => {
            console.error('[brand-memory]', brand.id, err);
            return { brand: brand.id, rewritten: false, note: 'error' };
          });
        }),
      )),
    );
  }
  return out;
}
