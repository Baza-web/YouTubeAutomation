import { prisma } from '../prisma/client.js';

/**
 * The "org chart" the user asked for, scoped to a visible trail rather than
 * autonomous role-based decisions: every existing pipeline step already
 * does exactly what it did before — this just also records which labeled
 * role did it, so brand-engine.tsx can show a plain "who did what, in
 * order" list per content item instead of a black box.
 */
export type ActivityRole = 'Content Creator' | 'Manager' | 'Video Editor' | 'CFO' | 'CEO' | 'Publishing' | 'Timing Agent' | 'Niche Agent' | 'Double-post Watch' | 'Storage';

export async function logActivity(
  contentItemId: string,
  role: ActivityRole,
  action: string,
  detail?: string | null,
): Promise<void> {
  await prisma.activityLogEntry.create({
    data: { contentItemId, role, action, detail: detail ?? null },
  });
}
