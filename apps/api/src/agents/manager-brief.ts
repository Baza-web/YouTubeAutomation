import { prisma } from '../prisma/client.js';
import { askClaude, firstJsonObject, modelLadder } from '../common/ai/claude.js';
import { localParts } from '../schedule/time-zone.js';
import { parseBrandMemory } from './brand-memory.js';
import { openProblems } from './watchdog-agent.js';

/**
 * The manager agent ("CEO"): once a day per account, after 7 in the
 * morning on the account's main clock, it reads what every brand and every
 * agent did in the last 24 hours and writes one short brief: what went out,
 * what worked, what is stuck, the few decisions only the owner can make,
 * and today's plan. It reads and writes; it changes nothing on any platform.
 */

export interface ManagerBriefBody {
  headline: string;
  wins: string[];
  problems: string[];
  decisions: Array<{ brand: string; ask: string }>;
  plan: string[];
}

const BRIEF_AFTER_HOUR = 7;

function tidy(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

export function parseBrief(stored: unknown): ManagerBriefBody | null {
  const raw = (typeof stored === 'string' ? firstJsonObject(stored) : stored) as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object') return null;
  const strings = (value: unknown, max: number) => (Array.isArray(value) ? value.map((entry) => tidy(entry, 260)).filter(Boolean).slice(0, max) : []);
  const decisions = Array.isArray(raw.decisions)
    ? raw.decisions
        .map((entry) => (entry && typeof entry === 'object' ? { brand: tidy((entry as Record<string, unknown>).brand, 60), ask: tidy((entry as Record<string, unknown>).ask, 260) } : null))
        .filter((entry): entry is { brand: string; ask: string } => !!entry && !!entry.ask)
        .slice(0, 4)
    : [];
  const body: ManagerBriefBody = { headline: tidy(raw.headline, 200), wins: strings(raw.wins, 5), problems: strings(raw.problems, 5), decisions, plan: strings(raw.plan, 5) };
  return body.headline ? body : null;
}

/** Everything the manager reads about one account's last 24 hours. */
export async function gatherDay(accountId: string, now = new Date()) {
  const since = new Date(now.getTime() - 86_400_000);
  const next = new Date(now.getTime() + 86_400_000);
  const brands = await prisma.brand.findMany({
    where: { accountId },
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    select: { id: true, name: true, slug: true, contentMode: true, memory: true, trustLevel: true, earnedFreedom: true, autoEngage: true },
  });
  return Promise.all(
    brands.map(async (brand) => {
      const [published, failures, waiting, scheduled, commentsPosted, commentsWaiting, notes, openIssues] = await Promise.all([
        prisma.publishLog.findMany({ where: { contentItem: { brandId: brand.id }, publishedAt: { gte: since } }, select: { platform: true, url: true, contentItem: { select: { topic: true } } } }),
        prisma.activityLogEntry.findMany({
          where: { contentItem: { brandId: brand.id }, action: 'Publish failed', createdAt: { gte: since } },
          select: { detail: true },
          take: 5,
        }),
        prisma.contentItem.count({ where: { brandId: brand.id, status: 'PENDING_APPROVAL', copyOfId: null } }),
        prisma.contentItem.count({ where: { brandId: brand.id, status: 'APPROVED', scheduledFor: { gte: now, lt: next } } }),
        prisma.engagementTask.count({ where: { brandId: brand.id, status: 'POSTED', decidedAt: { gte: since } } }),
        prisma.engagementTask.count({ where: { brandId: brand.id, status: 'DRAFT' } }),
        prisma.agentRun.findMany({ where: { brandId: brand.id, ranAt: { gte: since } }, orderBy: { ranAt: 'desc' }, take: 12, select: { agent: true, summary: true } }),
        openProblems(brand.id),
      ]);
      const latest = new Map<string, string>();
      for (const note of notes) if (!latest.has(note.agent)) latest.set(note.agent, tidy(note.summary, 240));
      return {
        brand: brand.name,
        studio: brand.contentMode === 'DRIVE_LIBRARY' ? 'Human Studio' : brand.contentMode === 'DRIVE_AUTO_POST' ? 'Auto Post' : 'AI Studio',
        posted: published.map((row) => `${row.platform}: ${tidy(row.contentItem.topic, 80)}`).slice(0, 6),
        failedPosts: failures.map((row) => tidy(row.detail, 200)),
        waitingForApproval: waiting,
        goingOutNext24h: scheduled,
        commentsPosted,
        commentDraftsWaiting: commentsWaiting,
        reviewAgentOn: brand.autoEngage,
        earnedFreedom: brand.earnedFreedom ? brand.trustLevel : 'off',
        memory: parseBrandMemory(brand.memory)?.summary ?? null,
        watchdogFound: openIssues,
        agents: Object.fromEntries(latest),
      };
    }),
  );
}

const BRIEF_PROMPT = `You are the manager (the "CEO") of a small team of AI agents that run social media for one owner's brands. Every morning you write the owner a one-screen brief.

You get, per brand, the last 24 hours: what was posted, what failed, what is waiting for the owner, what goes out next, comments, what the watchdog agent found wrong and is still open (watchdogFound), and each agent's latest note.

Write like a sharp, calm chief of staff:
- Headline: the one thing that matters most today, in one sentence.
- Wins: real things that went well (posted videos, approved comments, a good reach number). Name the brand.
- Problems: things stuck or broken, and what is already being done about them. Name the brand. Skip anything that is fine.
- Decisions: only what truly needs the owner (approve waiting videos, connect an account, add clips to a folder, answer a question). Max 4. Each one short and specific.
- Plan: what the agents will do today, in plain words.
Never invent numbers, posts or results. No jargon, no hashtags. Short lines.

Reply with JSON only: {"headline":"...","wins":["..."],"problems":["..."],"decisions":[{"brand":"...","ask":"..."}],"plan":["..."]}`;

export async function writeBrief(day: Awaited<ReturnType<typeof gatherDay>>): Promise<ManagerBriefBody | null> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey || day.length === 0) return null;
  const answer = await askClaude({
    apiKey,
    models: modelLadder('MANAGER_AGENT_MODEL', 'claude-opus-5-5'),
    system: BRIEF_PROMPT,
    content: `The last 24 hours, per brand:\n${JSON.stringify(day, null, 1).slice(0, 40_000)}`,
    maxTokens: 3000,
    effort: 'medium',
    timeoutMs: 150_000,
    label: 'manager-brief',
  });
  return answer ? parseBrief(answer.text) : null;
}

/** The account's clock: the time zone most of its brands use (the owner's own, in practice). */
async function accountClock(accountId: string): Promise<string> {
  const zones = await prisma.brand.groupBy({ by: ['audienceTimeZone'], where: { accountId }, _count: { _all: true } });
  const top = zones.sort((a, b) => b._count._all - a._count._all)[0];
  return top?.audienceTimeZone || 'Asia/Colombo';
}

export function localDay(now: Date, timeZone: string): { day: string; hour: number } {
  const parts = localParts(now, timeZone);
  return { day: `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`, hour: parts.hour };
}

/** Writes today's brief for one account if it is time and there is none yet. `force` writes it now. */
export async function briefForAccount(accountId: string, now = new Date(), force = false): Promise<{ day: string; written: boolean }> {
  const { day, hour } = localDay(now, await accountClock(accountId));
  if (!force && hour < BRIEF_AFTER_HOUR) return { day, written: false };
  const existing = await prisma.managerBrief.findUnique({ where: { accountId_day: { accountId, day } } });
  if (existing && !force) return { day, written: false };
  const body = await writeBrief(await gatherDay(accountId, now));
  if (!body) return { day, written: false };
  await prisma.managerBrief.upsert({
    where: { accountId_day: { accountId, day } },
    create: { accountId, day, brief: JSON.stringify(body) },
    update: { brief: JSON.stringify(body), createdAt: now },
  });
  await prisma.managerBrief.deleteMany({ where: { accountId, createdAt: { lt: new Date(now.getTime() - 60 * 86_400_000) } } });
  return { day, written: true };
}

export async function runManagerPass(budgetMs: number, now = new Date()) {
  const started = Date.now();
  const accounts = await prisma.account.findMany({ where: { brands: { some: {} } }, select: { id: true } });
  const out: Array<{ accountId: string; day: string; written: boolean }> = [];
  for (const account of accounts) {
    if (Date.now() - started > budgetMs) break;
    const result = await briefForAccount(account.id, now).catch((err) => {
      console.error('[manager-brief]', account.id, err);
      return { day: '', written: false };
    });
    out.push({ accountId: account.id, ...result });
  }
  return out;
}

export async function latestBrief(accountId: string): Promise<{ day: string; createdAt: Date; body: ManagerBriefBody } | null> {
  const row = await prisma.managerBrief.findFirst({ where: { accountId }, orderBy: { createdAt: 'desc' } });
  const body = row ? parseBrief(row.brief) : null;
  return row && body ? { day: row.day, createdAt: row.createdAt, body } : null;
}
