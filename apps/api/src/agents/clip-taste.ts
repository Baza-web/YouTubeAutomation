import { prisma } from '../prisma/client.js';
import { askClaude, firstJsonObject, modelLadder } from '../common/ai/claude.js';
import { driveFileIdFromAssetPath } from '../render/drive-source.js';

/**
 * What the niche agent learns from the owner's own decisions.
 *
 * The niche text says what a brand is about; the owner's approvals and
 * rejects say what the brand really uses. Every approve and every reject on
 * a Human Studio or AI Studio brand is kept (it already is — the video's own row), and
 * two things are made from them for the agent:
 *
 *  1. the latest decisions themselves — a short list of what was approved
 *     and what was rejected, shown to the agent with every clip it judges;
 *  2. a "taste note": two or three plain sentences — what this brand uses,
 *     what it turns down — rewritten every few decisions, so the lesson
 *     outlives the short list.
 *
 * Both are per brand and never cross to another brand. A reshuffle teaches
 * nothing: a video swapped out was never decided on.
 */

export interface OwnerDecision {
  /** What the clip is — what the agent saw in it, or the title written from its frames. */
  shows: string;
  /** The owner's own words on a reject, when there are any. */
  note: string | null;
}

export interface OwnerDecisions {
  approved: OwnerDecision[];
  rejected: OwnerDecision[];
  /** Totals since the niche last changed — not just the ones listed. */
  approvedCount: number;
  rejectedCount: number;
}

export interface ClipTaste {
  /** What kind of clip this brand uses. */
  uses: string;
  /** What kind it turns down — empty when the rejects show no pattern yet. */
  avoids: string;
}

/** Decisions shown to the niche agent with each clip. */
const DECISIONS_FOR_JUDGE = 10;
/** Decisions the taste note is written from. */
const DECISIONS_FOR_NOTE = 40;
/** The note is first written, and then rewritten, after this many new decisions. */
export const TASTE_REFRESH_EVERY = 5;

const APPROVED_STATUSES = ['APPROVED', 'PUBLISHED', 'FAILED'];

const tidy = (value: string | null | undefined, max: number) => (value ?? '').trim().replace(/\s+/g, ' ').slice(0, max);

export function parseClipTaste(stored: string | null | undefined): ClipTaste | null {
  if (!stored) return null;
  const raw = firstJsonObject(stored) as { uses?: unknown; avoids?: unknown } | null;
  if (!raw || typeof raw.uses !== 'string') return null;
  const uses = tidy(raw.uses, 400);
  if (!uses) return null;
  return { uses, avoids: typeof raw.avoids === 'string' ? tidy(raw.avoids, 400) : '' };
}

/**
 * The owner's decisions on this brand's own Drive clips, newest first. One
 * line per video: a video sent to several socials is one decision, not
 * three (copies are left out).
 */
export async function loadOwnerDecisions(brandId: string, take = DECISIONS_FOR_JUDGE): Promise<OwnerDecisions> {
  const brand = await prisma.brand.findUnique({ where: { id: brandId }, select: { clipTasteSince: true, contentMode: true } });
  const since = brand?.clipTasteSince ? { updatedAt: { gte: brand.clipTasteSince } } : {};
  // An AI Studio brand's videos are made from ideas, not picked from Drive:
  // every one of its videos counts, and its title is what it is about.
  const ideas = brand?.contentMode === 'AUTOMATED';
  const base = ideas ? { brandId, copyOfId: null, ...since } : { brandId, copyOfId: null, rawAssetPath: { not: null }, ...since };
  const select = { id: true, topic: true, rawAssetPath: true } as const;
  const [approved, rejected, approvedCount, rejectedCount] = await Promise.all([
    prisma.contentItem.findMany({ where: { ...base, status: { in: APPROVED_STATUSES } }, orderBy: { updatedAt: 'desc' }, take, select }),
    prisma.contentItem.findMany({ where: { ...base, status: 'REJECTED' }, orderBy: { updatedAt: 'desc' }, take, select }),
    prisma.contentItem.count({ where: { ...base, status: { in: APPROVED_STATUSES } } }),
    prisma.contentItem.count({ where: { ...base, status: 'REJECTED' } }),
  ]);

  // A card rejected to drop one social while the same video stays live or
  // scheduled on another is not a "no" to the video.
  const liveCopies = rejected.length
    ? await prisma.contentItem.findMany({
        where: { brandId, copyOfId: { in: rejected.map((item) => item.id) }, status: { not: 'REJECTED' } },
        select: { copyOfId: true },
      })
    : [];
  const stillUsed = new Set(liveCopies.map((copy) => copy.copyOfId));
  const turnedDown = rejected.filter((item) => !stillUsed.has(item.id));

  const items = [...approved, ...turnedDown];
  const fileIds = items.map((item) => driveFileIdFromAssetPath(item.rawAssetPath)).filter((value): value is string => !!value);
  const [clips, notes] = await Promise.all([
    fileIds.length
      ? prisma.driveSourceClip.findMany({ where: { brandId, driveFileId: { in: fileIds } }, select: { driveFileId: true, nicheSees: true } })
      : Promise.resolve([]),
    turnedDown.length
      ? prisma.approvalDecision.findMany({
          where: { contentItemId: { in: turnedDown.map((item) => item.id) }, decision: 'REJECTED', note: { not: null } },
          orderBy: { decidedAt: 'desc' },
          select: { contentItemId: true, note: true },
        })
      : Promise.resolve([]),
  ]);
  const sees = new Map(clips.map((clip) => [clip.driveFileId, clip.nicheSees]));
  const noteFor = new Map<string, string>();
  for (const entry of notes) if (entry.note && !noteFor.has(entry.contentItemId)) noteFor.set(entry.contentItemId, entry.note);

  const describe = (item: (typeof items)[number]): OwnerDecision => {
    if (ideas) return { shows: tidy(item.topic, 140), note: tidy(noteFor.get(item.id), 160) || null };
    const fileId = driveFileIdFromAssetPath(item.rawAssetPath);
    const seen = tidy(fileId ? sees.get(fileId) : null, 200);
    const title = tidy(item.topic, 120);
    return {
      // What the agent saw is the plainest description; the title (written
      // from the clip's real frames) stands in for clips judged before the
      // agent kept notes.
      shows: seen && title ? `${seen} (titled "${title}")` : seen || title,
      note: tidy(noteFor.get(item.id), 160) || null,
    };
  };
  return {
    approved: approved.map(describe).filter((entry) => entry.shows),
    rejected: turnedDown.map(describe).filter((entry) => entry.shows),
    approvedCount,
    rejectedCount,
  };
}

export interface TasteWriterInput {
  brandName: string;
  niche: string;
  approved: OwnerDecision[];
  rejected: OwnerDecision[];
  /** An AI Studio brand: the lines are video ideas (titles), not clips from a folder. */
  ideas?: boolean;
}

export interface TasteWriter {
  write(input: TasteWriterInput): Promise<ClipTaste | null>;
}

const TASTE_SYSTEM = `You help a clip-screening agent understand one brand's taste in videos.
You are given the brand's niche and two lists from the brand owner's own
review decisions: clips the owner APPROVED for posting, and clips the owner
REJECTED. Each line says what the clip shows.

Write a short note for the screening agent:
- "uses": one or two plain sentences naming the kinds of clip this brand
  really posts — subjects, settings, styles that come up again and again in
  the approved list.
- "avoids": one or two plain sentences naming kinds of clip the owner keeps
  turning down — only kinds that appear several times in the rejected list
  and are NOT also in the approved list. If the rejected clips look like
  the approved ones (the owner may have rejected them for quality, or had
  enough of them), or there are too few rejects to see a pattern, write an
  empty string.

Describe what is on screen, not wording or titles. Do not invent anything
that is not in the lists. No jargon.

Respond with ONLY a JSON object, no code fence:
{"uses":"…","avoids":"…"}`;

const TASTE_SYSTEM_IDEAS = `You help an idea-writing agent understand one brand's taste in short videos.
You are given the brand's niche and two lists from the brand owner's own
review decisions: video ideas the owner APPROVED for posting, and ideas the
owner REJECTED. Each line is the title of one video.

Write a short note for the idea-writing agent:
- "uses": one or two plain sentences naming the kinds of idea this brand
  really posts — subjects, angles and formats that come up again and again
  in the approved list.
- "avoids": one or two plain sentences naming kinds of idea the owner keeps
  turning down — only kinds that appear several times in the rejected list
  and are NOT also in the approved list. If the rejected ideas look like
  the approved ones, or there are too few rejects to see a pattern, write
  an empty string.

Do not invent anything that is not in the lists. No jargon.

Respond with ONLY a JSON object, no code fence:
{"uses":"…","avoids":"…"}`;

const lines = (entries: OwnerDecision[]) =>
  entries.map((entry) => `- ${entry.shows}${entry.note ? ` — owner's note: ${entry.note}` : ''}`).join('\n');

export class AITasteWriter implements TasteWriter {
  constructor(private readonly apiKey: string) {}

  async write(input: TasteWriterInput): Promise<ClipTaste | null> {
    const content = [
      `Brand: ${input.brandName}`,
      `Niche: ${input.niche}`,
      `APPROVED (${input.approved.length}):\n${lines(input.approved) || '- none yet'}`,
      `REJECTED (${input.rejected.length}):\n${lines(input.rejected) || '- none yet'}`,
    ].join('\n\n');
    const answer = await askClaude({
      apiKey: this.apiKey,
      models: modelLadder('NICHE_AGENT_MODEL', 'claude-opus-5-5'),
      system: input.ideas ? TASTE_SYSTEM_IDEAS : TASTE_SYSTEM,
      content,
      maxTokens: 2000,
      effort: 'low',
      timeoutMs: 40_000,
      label: `clip taste ${input.brandName}`,
    });
    return answer ? parseClipTaste(answer.text) : null;
  }
}

/** No ANTHROPIC_API_KEY: a plain count-based note, so the whole flow can be exercised locally. */
export class MockTasteWriter implements TasteWriter {
  async write(input: TasteWriterInput): Promise<ClipTaste | null> {
    const first = (entries: OwnerDecision[]) => entries.slice(0, 2).map((entry) => entry.shows).join('; ');
    return {
      uses: input.approved.length ? `[stand-in] ${input.ideas ? 'Ideas' : 'Clips'} like: ${first(input.approved)}.` : `[stand-in] Nothing approved yet for ${input.niche}.`,
      avoids: input.rejected.length >= 3 ? `[stand-in] ${input.ideas ? 'Ideas' : 'Clips'} like: ${first(input.rejected)}.` : '',
    };
  }
}

export function buildTasteWriter(): TasteWriter {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  return apiKey ? new AITasteWriter(apiKey) : new MockTasteWriter();
}

/**
 * Rewrites the brand's taste note when enough new decisions have come in
 * since it was last written. Cheap to call often: most calls are two
 * counts and nothing else. Never throws — learning must never get in the
 * way of a reject, an approval or an agent round. Returns whether the note
 * was rewritten.
 */
export async function refreshClipTaste(brandId: string, writer: TasteWriter = buildTasteWriter(), now = new Date()): Promise<boolean> {
  try {
    const brand = await prisma.brand.findUnique({
      where: { id: brandId },
      select: { name: true, niche: true, contentMode: true, clipTasteDecisions: true },
    });
    if (!brand || (brand.contentMode !== 'DRIVE_LIBRARY' && brand.contentMode !== 'AUTOMATED')) return false;
    const decisions = await loadOwnerDecisions(brandId, DECISIONS_FOR_NOTE);
    const total = decisions.approvedCount + decisions.rejectedCount;
    if (total < TASTE_REFRESH_EVERY || total - brand.clipTasteDecisions < TASTE_REFRESH_EVERY) return false;
    const taste = await writer.write({
      brandName: brand.name,
      niche: brand.niche,
      approved: decisions.approved,
      rejected: decisions.rejected,
      ideas: brand.contentMode === 'AUTOMATED',
    });
    if (!taste) return false;
    // The niche may have been changed while the note was being written —
    // a note about the old niche must not be stored against the new one.
    const stored = await prisma.brand.updateMany({
      where: { id: brandId, niche: brand.niche },
      data: { clipTaste: JSON.stringify(taste), clipTasteAt: now, clipTasteDecisions: total },
    });
    return stored.count === 1;
  } catch (err) {
    console.error('[clip-taste] refreshClipTaste threw', brandId, err);
    return false;
  }
}
