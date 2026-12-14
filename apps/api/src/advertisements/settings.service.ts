import { Prisma } from '@prisma/client';
import { prisma } from '../prisma/client.js';
import { AdAccessError, AdRuleError, assertCan, type AdActor } from './access.js';
import { audit } from './audit.js';
import { asStringArray } from './util.js';

export interface AdSettingsView {
  allowSelfApproval: boolean;
  alertThresholds: number[];
  leadAssignees: string[];
  metaTokenConfigured: boolean;
  enabled: boolean;
}

/** Whether the Advertisements module is switched on for this deployment. Server-side only. */
export function advertisementsEnabled(): boolean {
  return process.env.ADVERTISEMENTS_ENABLED === '1' || process.env.ADVERTISEMENTS_ENABLED === 'true';
}

export async function getAdSettings(actor: AdActor): Promise<AdSettingsView> {
  assertCan(actor, 'view');
  const row = await prisma.adSettings.findUnique({ where: { accountId: actor.accountId } });
  const thresholds = Array.isArray(row?.alertThresholds) ? (row!.alertThresholds as unknown[]).map(Number).filter((n) => Number.isFinite(n)) : [50, 75, 90, 100];
  return {
    allowSelfApproval: row?.allowSelfApproval ?? false,
    alertThresholds: thresholds,
    leadAssignees: asStringArray(row?.leadAssignees),
    // Only whether it is set: the value itself never leaves the server.
    metaTokenConfigured: !!process.env.META_ADS_ACCESS_TOKEN,
    enabled: advertisementsEnabled(),
  };
}

export async function updateAdSettings(actor: AdActor, patch: { allowSelfApproval?: boolean; alertThresholds?: number[]; leadAssignees?: string[] }) {
  assertCan(actor, 'settings.manage');
  if (actor.kind !== 'USER') throw new AdAccessError('Only a person can change advertising settings.');
  if (patch.alertThresholds) {
    if (patch.alertThresholds.length > 8 || patch.alertThresholds.some((n) => !Number.isFinite(n) || n <= 0 || n > 200)) throw new AdRuleError('Alert levels are percentages between 1 and 200.');
  }
  const assignees = patch.leadAssignees?.map((s) => s.trim()).filter(Boolean).slice(0, 50);
  const before = await getAdSettings(actor);
  const data = {
    ...(patch.allowSelfApproval !== undefined ? { allowSelfApproval: patch.allowSelfApproval } : {}),
    ...(patch.alertThresholds ? { alertThresholds: [...new Set(patch.alertThresholds)].sort((a, b) => a - b) as Prisma.InputJsonValue } : {}),
    ...(assignees ? { leadAssignees: assignees as Prisma.InputJsonValue, leadAssignCursor: 0 } : {}),
  };
  await prisma.adSettings.upsert({ where: { accountId: actor.accountId }, create: { accountId: actor.accountId, ...data }, update: data });
  await audit(actor, 'settings.updated', { type: 'AdSettings', id: actor.accountId }, {
    allowSelfApproval: patch.allowSelfApproval !== undefined ? { from: before.allowSelfApproval, to: patch.allowSelfApproval } : undefined,
    alertThresholds: patch.alertThresholds,
    leadAssignees: assignees?.length,
  });
  return getAdSettings(actor);
}

export async function listAuditLog(actor: AdActor, opts: { brandId?: string; take?: number } = {}) {
  assertCan(actor, 'settings.manage');
  return prisma.adAuditLog.findMany({
    where: { accountId: actor.accountId, ...(opts.brandId ? { brandId: opts.brandId } : {}) },
    orderBy: { createdAt: 'desc' },
    take: Math.min(opts.take ?? 100, 500),
  });
}
