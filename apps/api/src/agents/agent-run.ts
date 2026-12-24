import { prisma } from '../prisma/client.js';

export type AgentName = 'TIMING' | 'NICHE' | 'LEARNING' | 'REACH' | 'ENGAGE' | 'MANAGER' | 'WATCHDOG' | 'TRENDS';

const KEEP_DAYS = 14;

/**
 * Notes one working pass of a background agent on one brand. A pass that
 * says exactly what the last one said ("Nothing new in the folder.") moves
 * that note's time forward instead of adding another line, so the list on
 * the page reads as a short history of what changed. Never throws — a
 * missing note must not fail the work itself.
 */
export async function noteAgentRun(brandId: string, agent: AgentName, summary: string, now = new Date()): Promise<void> {
  try {
    const text = summary.slice(0, 400);
    const last = await prisma.agentRun.findFirst({ where: { brandId, agent }, orderBy: { ranAt: 'desc' } });
    if (last && last.summary === text) {
      await prisma.agentRun.update({ where: { id: last.id }, data: { ranAt: now } });
      return;
    }
    await prisma.agentRun.create({ data: { brandId, agent, ranAt: now, summary: text } });
    await prisma.agentRun.deleteMany({ where: { brandId, agent, ranAt: { lt: new Date(now.getTime() - KEEP_DAYS * 86_400_000) } } });
  } catch (err) {
    console.error('[agent-run] could not note run', agent, brandId, err);
  }
}

export interface AgentStatus {
  agent: AgentName;
  /** Null when the agent has not worked on this brand yet. */
  lastRanAt: Date | null;
  recent: Array<{ ranAt: Date; summary: string }>;
}

/** What the "on duty" strip on the brand page shows for one agent. */
export async function agentStatus(brandId: string, agent: AgentName): Promise<AgentStatus> {
  const recent = await prisma.agentRun.findMany({ where: { brandId, agent }, orderBy: { ranAt: 'desc' }, take: 5, select: { ranAt: true, summary: true } });
  return { agent, lastRanAt: recent[0]?.ranAt ?? null, recent };
}
