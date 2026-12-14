import { Prisma } from '@prisma/client';
import { prisma } from '../prisma/client.js';
import type { AdActor } from './access.js';

type Tx = Prisma.TransactionClient | typeof prisma;

/** Field names that must never reach the audit log, whatever a caller passes. */
const SECRET_KEYS = /token|secret|password|authorization|api[_-]?key|cookie/i;

function scrub(value: unknown, depth = 0): unknown {
  if (depth > 6 || value == null) return value ?? null;
  if (Array.isArray(value)) return value.map((v) => scrub(v, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      out[key] = SECRET_KEYS.test(key) ? '[removed]' : scrub(v, depth + 1);
    }
    return out;
  }
  return value;
}

/** Append-only record of a change. Written in the same transaction as the change when one is given. */
export async function audit(
  actor: AdActor,
  action: string,
  entity: { type: string; id?: string | null; brandId?: string | null },
  detail: Record<string, unknown> = {},
  tx: Tx = prisma,
): Promise<void> {
  await tx.adAuditLog.create({
    data: {
      accountId: actor.accountId,
      brandId: entity.brandId ?? null,
      actor: actor.id,
      actorType: actor.kind,
      action,
      entityType: entity.type,
      entityId: entity.id ?? null,
      detail: scrub(detail) as Prisma.InputJsonValue,
    },
  });
}
