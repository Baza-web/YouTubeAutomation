import { Prisma } from '@prisma/client';
import { prisma } from '../../prisma/client.js';
import { askClaude, firstJsonObject, modelLadder, type ClaudeAnswer } from '../../common/ai/claude.js';
import { AdAccessError, AdRuleError, assertCan, brandFor, visibleBrands, type AdActor } from '../access.js';
import { audit } from '../audit.js';
import { asObject } from '../util.js';
import { brandFacts } from './brand-facts.js';
import { AD_AGENTS, AD_AGENT_INFO, buildRequest, gapsAsInsights, parseAnswer, type AdAgent, type AgentRequest, type InsightDraft, type PriorInsight, type Source } from './agent-specs.js';

/**
 * Runs the advertisement agents and keeps what they find.
 *
 * Guard rails, all enforced here rather than trusted to the model:
 * - The agents act as an AI actor, which holds no approve, launch or budget
 *   rights (access.ts). What they write is AdInsight advice; nothing else.
 * - Each business has a daily limit on runs (AD_AGENT_DAILY_RUNS, default
 *   16), scheduled and manual together, so a stuck schedule or repeated
 *   clicks cannot run up the bill.
 * - One run per brand and agent at a time.
 * - A brand whose owner switched the agents off is skipped by the schedule.
 */

export type { AdAgent } from './agent-specs.js';
export { AD_AGENTS, AD_AGENT_INFO } from './agent-specs.js';

/** How the agents reach Claude. Tests swap in a fake. */
export type AgentBrain = (req: AgentRequest, label: string) => Promise<ClaudeAnswer | null>;

const defaultBrain: AgentBrain = async (req, label) => {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return null;
  return askClaude({
    apiKey,
    models: modelLadder('AD_AGENT_MODEL', 'claude-opus-5-5'),
    system: req.system,
    content: req.user,
    maxTokens: req.maxTokens,
    effort: req.effort,
    tools: req.tools,
    timeoutMs: req.tools ? 120_000 : 60_000,
    label,
  });
};

let brain: AgentBrain = defaultBrain;
export function setAgentBrain(next: AgentBrain | null): void {
  brain = next ?? defaultBrain;
}

const DAY = 86_400_000;
const RUN_STALE_MS = 10 * 60_000;
const INTERVAL_DAYS = () => Math.max(1, Number(process.env.AD_AGENT_INTERVAL_DAYS) || 7);
/** The coach follows the numbers, so it looks more often (default every 2 days). */
const PERF_INTERVAL_DAYS = () => Math.max(1, Number(process.env.AD_PERF_INTERVAL_DAYS) || 2);
const intervalFor = (agent: AdAgent) => (agent === 'PERFORMANCE' ? PERF_INTERVAL_DAYS() : INTERVAL_DAYS()) * DAY;

/** Brands with numbers synced from an ad platform in the last 14 days. */
async function brandsWithSyncedNumbers(brandIds: string[]): Promise<Set<string>> {
  if (brandIds.length === 0) return new Set();
  const rows = await prisma.adRemoteDaily.groupBy({ by: ['brandId'], where: { brandId: { in: brandIds }, day: { gte: new Date(Date.now() - 14 * DAY) } } });
  return new Set(rows.map((r) => r.brandId));
}
export const dailyRunLimit = () => Math.max(0, Number(process.env.AD_AGENT_DAILY_RUNS ?? 16) || 0);

/** List prices in US dollars per million tokens; a web search is one cent. An estimate, not the bill. */
function estimateCents(model: string | null, a: { inputTokens: number; outputTokens: number; webSearches: number }): number {
  const price = /haiku/.test(model ?? '') ? [0.1, 0.5] : /sonnet/.test(model ?? '') ? [2, 10] : /fable|mythos/.test(model ?? '') ? [8, 40] : [4, 20];
  const dollars = (a.inputTokens * price[0] + a.outputTokens * price[1]) / 1e6 + a.webSearches * 0.01;
  return Math.ceil(dollars * 100);
}

function aiActor(accountId: string): AdActor {
  return { accountId, id: 'ai:ad-agents', kind: 'AI', role: 'ADVERTISING_ADMIN', brandIds: 'ALL' };
}

async function runsToday(accountId: string): Promise<number> {
  return prisma.adAgentRun.count({ where: { accountId, startedAt: { gte: new Date(Date.now() - DAY) } } });
}

/** Research items the brainstormer builds on: the newest kept best practices and competitor notes. */
async function priorResearch(brandId: string): Promise<PriorInsight[]> {
  const rows = await prisma.adInsight.findMany({
    where: { brandId, agent: { in: ['PERFORMANCE', 'BEST_PRACTICES', 'COMPETITORS'] }, status: { in: ['NEW', 'SAVED'] } },
    orderBy: [{ status: 'desc' }, { createdAt: 'desc' }],
    take: 12,
  });
  return rows.map((r, i) => ({ id: `I${i + 1}`, kind: r.kind, title: r.title, body: r.body, sources: (r.sources as unknown as Source[]) ?? [] }));
}

export interface AgentRunResult {
  runId: string;
  status: 'DONE' | 'FAILED';
  saved: number;
  note: string;
}

/**
 * One agent, one brand. `requestedBy` is who asked: a person's id for
 * "Run now", 'schedule' for the background pass.
 */
async function runOne(brandId: string, agent: AdAgent, trigger: 'SCHEDULE' | 'MANUAL', requestedBy: string): Promise<AgentRunResult> {
  const brand = await prisma.brand.findUniqueOrThrow({ where: { id: brandId }, select: { id: true, accountId: true, name: true } });
  const limit = dailyRunLimit();
  if ((await runsToday(brand.accountId)) >= limit) {
    throw new AdRuleError(`The agents have reached today's limit of ${limit} runs for this business. They pick up again tomorrow.`);
  }
  // A run left RUNNING by a crashed function is closed so it does not block forever.
  await prisma.adAgentRun.updateMany({
    where: { brandId, agent, status: 'RUNNING', startedAt: { lt: new Date(Date.now() - RUN_STALE_MS) } },
    data: { status: 'FAILED', note: 'Stopped before it finished.', finishedAt: new Date() },
  });
  const busy = await prisma.adAgentRun.findFirst({ where: { brandId, agent, status: 'RUNNING' } });
  if (busy) throw new AdRuleError(`${AD_AGENT_INFO[agent].label} is already working on ${brand.name}. Give it a few minutes.`);
  if (agent === 'PERFORMANCE' && !(await brandsWithSyncedNumbers([brandId])).has(brandId)) {
    throw new AdRuleError(`There are no numbers from Meta for ${brand.name} yet. Connect Facebook for this brand, link its ad account and sync; the coach starts once numbers arrive.`);
  }

  const run = await prisma.adAgentRun.create({ data: { accountId: brand.accountId, brandId, agent, trigger, requestedBy } });
  const finish = async (status: 'DONE' | 'FAILED', note: string, answer: ClaudeAnswer | null, drafts: InsightDraft[]): Promise<AgentRunResult> => {
    const usage = answer?.usage ?? { inputTokens: 0, outputTokens: 0, webSearches: 0, webFetches: 0 };
    await prisma.$transaction(async (tx) => {
      if (drafts.length) {
        // The newest pass replaces the last one's unread items; saved and used ones stay.
        await tx.adInsight.updateMany({ where: { brandId, agent, status: 'NEW' }, data: { status: 'REPLACED' } });
        await tx.adInsight.createMany({
          data: drafts.map((d) => ({
            accountId: brand.accountId,
            brandId,
            runId: run.id,
            agent,
            kind: AD_AGENT_INFO[agent].kind,
            title: d.title,
            body: d.body,
            priority: d.priority,
            details: d.details as Prisma.InputJsonValue,
            sources: d.sources as unknown as Prisma.InputJsonValue,
          })),
        });
      }
      await tx.adAgentRun.update({
        where: { id: run.id },
        data: {
          status,
          note,
          model: answer?.model ?? null,
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          webSearches: usage.webSearches,
          webFetches: usage.webFetches,
          costCents: answer ? estimateCents(answer.model, usage) : 0,
          finishedAt: new Date(),
        },
      });
    });
    await audit(aiActor(brand.accountId), `agent.${agent.toLowerCase()}.${status.toLowerCase()}`, { type: 'AdAgentRun', id: run.id, brandId }, { saved: drafts.length, trigger, requestedBy });
    return { runId: run.id, status, saved: drafts.length, note };
  };

  try {
    const facts = await brandFacts(brandId);
    const prior = agent === 'CAMPAIGN_IDEAS' ? await priorResearch(brandId) : [];
    const answer = await brain(buildRequest(agent, facts, prior), `ad-agent ${agent} ${brandId}`);
    if (!answer) {
      if (agent === 'ACCOUNT_REVIEW' || agent === 'PERFORMANCE') {
        const gaps = gapsAsInsights(facts, agent === 'PERFORMANCE' ? 'PERFORMANCE' : 'SETUP');
        return finish('DONE', `No AI was available, so this lists what the app's own checks found (${gaps.length}).`, null, gaps);
      }
      return finish('FAILED', 'No AI was available to do this. Nothing was changed.', null, []);
    }
    const drafts = parseAnswer(agent, firstJsonObject(answer.text), { facts, toolEvidence: answer.toolEvidence, prior });
    if (drafts.length === 0) {
      return finish('DONE', 'The answer had nothing that passed the checks (every item needs real sources), so the earlier items were kept.', answer, []);
    }
    return finish('DONE', `${drafts.length} item${drafts.length === 1 ? '' : 's'} saved.`, answer, drafts);
  } catch (err) {
    console.error(`[ad-agents] ${agent} for ${brandId} failed:`, err instanceof Error ? err.message : err);
    return finish('FAILED', 'Something went wrong while it was working. Nothing was changed.', null, []);
  }
}

/** "Run now" from the page. The person must be allowed to ask for AI advice on this brand. */
export async function runAdAgentNow(actor: AdActor, brandId: string, agent: string): Promise<AgentRunResult> {
  if (!(AD_AGENTS as readonly string[]).includes(agent)) throw new AdRuleError('Unknown agent.');
  if (actor.kind !== 'USER') throw new AdAccessError();
  await brandFor(actor, brandId, 'ai.recommend');
  return runOne(brandId, agent as AdAgent, 'MANUAL', actor.id);
}

/**
 * The background pass (cron). Picks the brand/agent pairs that have gone
 * longest without a run, research before brainstorming, and runs them one
 * after another until the time budget is nearly used.
 */
export async function runAdAgentPass(budgetMs: number, maxRuns = 2): Promise<Array<{ brandId: string; agent: AdAgent; result: AgentRunResult | string }>> {
  const started = Date.now();
  const [brands, switches, lastRuns] = await Promise.all([
    prisma.brand.findMany({ select: { id: true, accountId: true }, orderBy: { createdAt: 'asc' } }),
    prisma.adAgentBrand.findMany({ where: { enabled: false }, select: { brandId: true } }),
    prisma.adAgentRun.groupBy({ by: ['brandId', 'agent'], _max: { startedAt: true } }),
  ]);
  const off = new Set(switches.map((s) => s.brandId));
  const withNumbers = await brandsWithSyncedNumbers(brands.map((b) => b.id));
  const last = new Map(lastRuns.map((r) => [`${r.brandId}:${r.agent}`, r._max.startedAt?.getTime() ?? 0]));
  const due: Array<{ brandId: string; accountId: string; agent: AdAgent; at: number; order: number }> = [];
  for (const b of brands) {
    if (off.has(b.id)) continue;
    AD_AGENTS.forEach((agent, order) => {
      // The coach only runs where there are synced numbers to read.
      if (agent === 'PERFORMANCE' && !withNumbers.has(b.id)) return;
      const at = last.get(`${b.id}:${agent}`) ?? 0;
      if (started - at >= intervalFor(agent)) due.push({ brandId: b.id, accountId: b.accountId, agent, at, order });
    });
  }
  due.sort((a, b) => a.at - b.at || a.order - b.order);

  const results: Array<{ brandId: string; agent: AdAgent; result: AgentRunResult | string }> = [];
  const limit = dailyRunLimit();
  for (const d of due) {
    if (results.length >= maxRuns) break;
    // A web-searching run can take two minutes; do not start one we cannot finish.
    if (Date.now() - started > budgetMs - 150_000) break;
    if ((await runsToday(d.accountId)) >= limit) continue;
    try {
      results.push({ brandId: d.brandId, agent: d.agent, result: await runOne(d.brandId, d.agent, 'SCHEDULE', 'schedule') });
    } catch (err) {
      results.push({ brandId: d.brandId, agent: d.agent, result: err instanceof Error ? err.message : 'failed' });
    }
  }
  return results;
}

// ── Reading and deciding ─────────────────────────────────────────────────

export async function agentBrandSettings(actor: AdActor, brandId: string) {
  await brandFor(actor, brandId);
  const row = await prisma.adAgentBrand.findUnique({ where: { brandId } });
  return { enabled: row?.enabled ?? true, focus: row?.focus ?? '' };
}

export async function setAgentBrandSettings(actor: AdActor, brandId: string, input: { enabled: boolean; focus: string }) {
  const brand = await brandFor(actor, brandId, 'settings.manage');
  const focus = input.focus.trim().slice(0, 1000) || null;
  await prisma.adAgentBrand.upsert({
    where: { brandId },
    create: { brandId, accountId: brand.accountId, enabled: input.enabled, focus, updatedBy: actor.id },
    update: { enabled: input.enabled, focus, updatedBy: actor.id },
  });
  await audit(actor, 'agent.settings', { type: 'AdAgentBrand', id: brandId, brandId }, { enabled: input.enabled, focus: !!focus });
}

/** For each visible brand: the newest run of each agent and how many unread items it has. */
export async function agentOverview(actor: AdActor) {
  assertCan(actor, 'view');
  const brands = await visibleBrands(actor);
  const ids = brands.map((b) => b.id);
  const [runs, counts, switches, monthCost, today] = await Promise.all([
    prisma.adAgentRun.findMany({ where: { brandId: { in: ids } }, orderBy: { startedAt: 'desc' }, take: 400 }),
    prisma.adInsight.groupBy({ by: ['brandId', 'agent'], where: { brandId: { in: ids }, status: 'NEW' }, _count: true }),
    prisma.adAgentBrand.findMany({ where: { brandId: { in: ids } } }),
    prisma.adAgentRun.aggregate({ where: { accountId: actor.accountId, startedAt: { gte: new Date(Date.now() - 30 * DAY) } }, _sum: { costCents: true }, _count: true }),
    runsToday(actor.accountId),
  ]);
  return {
    brands: brands.map((b) => ({
      id: b.id,
      name: b.name,
      enabled: switches.find((s) => s.brandId === b.id)?.enabled ?? true,
      agents: AD_AGENTS.map((agent) => ({
        agent,
        last: runs.find((r) => r.brandId === b.id && r.agent === agent) ?? null,
        unread: counts.find((c) => c.brandId === b.id && c.agent === agent)?._count ?? 0,
      })),
    })),
    cost30dCents: monthCost._sum.costCents ?? 0,
    runs30d: monthCost._count,
    runsToday: today,
    dailyLimit: dailyRunLimit(),
    intervalDays: INTERVAL_DAYS(),
    perfIntervalDays: PERF_INTERVAL_DAYS(),
    aiAvailable: !!process.env.ANTHROPIC_API_KEY,
  };
}

export async function brandAgentBoard(actor: AdActor, brandId: string) {
  await brandFor(actor, brandId);
  const [runs, insights] = await Promise.all([
    prisma.adAgentRun.findMany({ where: { brandId }, orderBy: { startedAt: 'desc' }, take: 40 }),
    prisma.adInsight.findMany({ where: { brandId, status: { in: ['NEW', 'SAVED', 'USED'] } }, orderBy: [{ createdAt: 'desc' }], take: 120 }),
  ]);
  const rank = { HIGH: 0, MEDIUM: 1, LOW: 2 } as Record<string, number>;
  return AD_AGENTS.map((agent) => ({
    agent,
    info: AD_AGENT_INFO[agent],
    runs: runs.filter((r) => r.agent === agent).slice(0, 5),
    insights: insights
      .filter((i) => i.agent === agent)
      .sort((a, b) => (a.status === 'SAVED' ? -1 : 0) - (b.status === 'SAVED' ? -1 : 0) || (rank[a.priority] ?? 1) - (rank[b.priority] ?? 1)),
  }));
}

async function insightFor(actor: AdActor, id: string) {
  const row = await prisma.adInsight.findUnique({ where: { id } });
  if (!row) throw new AdAccessError();
  await brandFor(actor, row.brandId);
  return row;
}

export async function decideInsight(actor: AdActor, id: string, decision: 'SAVED' | 'DISMISSED' | 'NEW') {
  if (!['SAVED', 'DISMISSED', 'NEW'].includes(decision)) throw new AdRuleError('Unknown choice.');
  if (actor.kind !== 'USER') throw new AdAccessError();
  const row = await insightFor(actor, id);
  await prisma.adInsight.update({ where: { id }, data: { status: decision, decidedBy: actor.id } });
  await audit(actor, `insight.${decision.toLowerCase()}`, { type: 'AdInsight', id, brandId: row.brandId });
}

/** A campaign idea, for prefilling the new-campaign form. Only ideas the actor's brand owns. */
export async function campaignIdea(actor: AdActor, id: string) {
  const row = await insightFor(actor, id);
  if (row.kind !== 'CAMPAIGN_IDEA') throw new AdAccessError();
  return { id: row.id, brandId: row.brandId, title: row.title, body: row.body, details: asObject(row.details) };
}

export async function markIdeaUsed(actor: AdActor, id: string, campaignId: string) {
  const row = await insightFor(actor, id);
  if (row.kind !== 'CAMPAIGN_IDEA') return;
  const details = { ...asObject(row.details), campaignId };
  await prisma.adInsight.update({ where: { id }, data: { status: 'USED', decidedBy: actor.id, details: details as Prisma.InputJsonValue } });
  await audit(actor, 'insight.used', { type: 'AdInsight', id, brandId: row.brandId }, { campaignId });
}

/** For the brand page's "Ad agents" link: how many new notes wait. Null when the actor cannot see the brand. */
export async function brandAgentBadge(actor: AdActor, brandId: string): Promise<{ newCount: number } | null> {
  try {
    await brandFor(actor, brandId);
  } catch {
    return null;
  }
  const newCount = await prisma.adInsight.count({ where: { brandId, status: 'NEW' } });
  return { newCount };
}
