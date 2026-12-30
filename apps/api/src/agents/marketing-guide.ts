import { prisma } from '../prisma/client.js';
import { firstJsonObject } from '../common/ai/claude.js';

/**
 * The marketing guide: one short page per Human Studio brand that says what
 * the brand sells, who for, what may be claimed and which words to leave
 * out. Brand memory (brand-memory.ts) is what the agents learned; this is
 * what the business itself has agreed to, so nothing reads it until a person
 * has saved it.
 *
 * The structure and rules (graded claims, the real alternative, open
 * questions, the word list) are adapted from Vercel's marketing team
 * template, MIT — see .claude/skills/LICENSE-marketing-team-eve-template.
 */
export interface MarketingGuide {
  /** What the brand sells, in plain words. */
  what: string;
  /** Who buys, and who it is not for. */
  who: string;
  /** What a customer would do instead, and why this brand is better. */
  instead: string;
  /** The one line people should remember. */
  core: string;
  /** Checked facts a writer may state as they are. */
  facts: string[];
  /** Believed but not proven: never stated as fact. */
  unproven: string[];
  /** Words and phrases left out of every caption. */
  avoidWords: string[];
  /** What to film or photograph next. For the team, not for the writers. */
  film: string[];
  /** What is not settled yet. For the owner, not for the writers. */
  questions: string[];
}

export const GUIDE_LISTS = ['facts', 'unproven', 'avoidWords', 'film', 'questions'] as const;
export const GUIDE_TEXTS = ['what', 'who', 'instead', 'core'] as const;

/** Stock phrases that make a caption read like an advert or like a machine. A starting point the owner can edit. */
export const STOCK_WORDS = [
  'game-changer',
  'revolutionary',
  'seamless',
  'cutting-edge',
  'next-level',
  'best-in-class',
  'elevate',
  'unlock',
  'delve',
  'excited to announce',
  'thrilled to announce',
  'let that sink in',
  'smash that follow',
  'follow me for more',
  'going viral',
];

const text = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');

function lines(value: unknown, max: number, each: number): string[] {
  const entries = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/\r?\n/) : [];
  const seen = new Set<string>();
  return entries
    .map((entry) => text(entry, each).replace(/^[-•*]\s*/, ''))
    .filter((entry) => {
      const key = entry.toLowerCase();
      if (!entry || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, max);
}

/** Tidies a guide from the form (lists as lines of text) or from an AI answer (lists as arrays). Null when it says nothing. */
export function toGuide(raw: Record<string, unknown> | null | undefined): MarketingGuide | null {
  if (!raw) return null;
  const guide: MarketingGuide = {
    what: text(raw.what, 500),
    who: text(raw.who, 400),
    instead: text(raw.instead, 400),
    core: text(raw.core, 200),
    facts: lines(raw.facts, 12, 220),
    unproven: lines(raw.unproven, 12, 220),
    avoidWords: lines(raw.avoidWords, 60, 60),
    film: lines(raw.film, 8, 220),
    questions: lines(raw.questions, 8, 220),
  };
  return guide.what || guide.facts.length ? guide : null;
}

export function parseGuide(stored: string | null | undefined): MarketingGuide | null {
  return stored ? toGuide(firstJsonObject(stored) as Record<string, unknown> | null) : null;
}

/** The lines a writer adds to its brief. Empty until a person has saved a guide. */
export function guideBrief(guide: MarketingGuide | null | undefined): string[] {
  if (!guide) return [];
  const bullets = (entries: string[]) => entries.map((entry) => `- ${entry}`).join('\n');
  return [
    'MARKETING GUIDE (agreed by the business; it wins over anything learned or guessed about what this brand is or claims. It describes the brand, not the piece in this video):',
    guide.what ? `What it is: ${guide.what}` : null,
    guide.who ? `Who it is for: ${guide.who}` : null,
    guide.instead ? `What people would do instead: ${guide.instead}` : null,
    guide.core ? `The one thing to remember: ${guide.core}` : null,
    guide.facts.length ? `Facts you may state, only where they fit:\n${bullets(guide.facts)}` : null,
    guide.unproven.length ? `Not proven. Never state or hint at these:\n${bullets(guide.unproven)}` : null,
    guide.avoidWords.length ? `Never use these words: ${guide.avoidWords.join('; ')}` : null,
  ].filter((line): line is string => !!line);
}

/** Which of the words to avoid appear in a text. Whole words, any case, in any alphabet. */
export function wordsToAvoid(content: string, words: readonly string[]): string[] {
  return words.filter((word) => {
    const literal = word.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    return !!literal && new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${literal}(?![\\p{L}\\p{M}\\p{N}])`, 'iu').test(content);
  });
}

/** The saved guide of a Human Studio brand. Other studios, and unsaved suggestions, give null. */
export async function loadGuide(brandId: string): Promise<MarketingGuide | null> {
  const brand = await prisma.brand.findUnique({ where: { id: brandId }, select: { contentMode: true, marketingGuide: true } });
  return brand?.contentMode === 'DRIVE_LIBRARY' ? parseGuide(brand.marketingGuide) : null;
}

/** Never throws: a missing guide must not stop a caption being written. */
export async function loadGuideBrief(brandId: string): Promise<string[]> {
  return guideBrief(await loadGuide(brandId).catch(() => null));
}

/** For the brand page. */
export async function guideView(brandId: string) {
  const brand = await prisma.brand.findUniqueOrThrow({
    where: { id: brandId },
    select: { marketingGuide: true, marketingGuideAt: true, marketingDraft: true, marketingDraftAt: true },
  });
  const guide = parseGuide(brand.marketingGuide);
  const waiting = guide?.avoidWords.length
    ? await prisma.contentItem.findMany({
        where: { brandId, status: { in: ['PENDING_APPROVAL', 'APPROVED'] }, copyOfId: null },
        orderBy: { createdAt: 'desc' },
        take: 100,
        select: { id: true, topic: true, caption: true },
      })
    : [];
  return {
    guide,
    at: brand.marketingGuideAt,
    draft: parseGuide(brand.marketingDraft),
    flagged: waiting
      .map((item) => ({ id: item.id, topic: item.topic, words: wordsToAvoid(`${item.topic}\n${item.caption ?? ''}`, guide?.avoidWords ?? []) }))
      .filter((item) => item.words.length > 0),
  };
}

/** A person saved the guide: from now on the writers read it. */
export async function saveGuide(brandId: string, guide: MarketingGuide, now = new Date()): Promise<void> {
  await prisma.brand.update({ where: { id: brandId }, data: { marketingGuide: JSON.stringify(guide), marketingGuideAt: now, marketingDraft: null } });
}
