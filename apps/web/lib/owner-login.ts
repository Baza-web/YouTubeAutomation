import { createHash } from 'node:crypto';
import { prisma } from '@baza/api';

/**
 * The owner's password lives in the OwnerLogin row once it has been reset
 * from the one-time reset page (/admin/reset); until then the
 * ADMIN_PASSWORD_HASH env var is used, as before. Either way only a bcrypt
 * hash is stored — never the password itself.
 */
const OWNER_ROW_ID = 'owner';

export async function ownerPasswordHash(): Promise<string | null> {
  try {
    const row = await prisma.ownerLogin.findUnique({ where: { id: OWNER_ROW_ID } });
    if (row?.passwordHash) return row.passwordHash;
  } catch (err) {
    // A database hiccup must not lock the owner out: fall back to the env hash.
    console.error('[owner-login] could not read the owner sign-in row; using ADMIN_PASSWORD_HASH', err);
  }
  return process.env.ADMIN_PASSWORD_HASH || null;
}

/** Reset tokens are stored only as this hash, so the database never holds a usable link. */
export function hashResetToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

function looksLikeToken(token: string): boolean {
  return /^[A-Za-z0-9_-]{32,128}$/.test(token);
}

/** Whether a reset link is still good: right token, not used, not past its expiry. */
export async function isResetTokenValid(token: string): Promise<boolean> {
  if (!looksLikeToken(token)) return false;
  try {
    const row = await prisma.ownerLogin.findFirst({
      where: { id: OWNER_ROW_ID, resetTokenHash: hashResetToken(token), resetExpiresAt: { gt: new Date() } },
      select: { id: true },
    });
    return !!row;
  } catch {
    // No OwnerLogin table yet (or the database is unreachable): no link can be valid.
    return false;
  }
}

/**
 * Sets the new password and burns the link in one step. Returns false when
 * the link was wrong, already used or expired — the single conditional
 * update means two tabs racing on the same link can only win once.
 */
export async function spendResetToken(token: string, newPasswordHash: string): Promise<boolean> {
  if (!looksLikeToken(token)) return false;
  try {
    const result = await prisma.ownerLogin.updateMany({
      where: { id: OWNER_ROW_ID, resetTokenHash: hashResetToken(token), resetExpiresAt: { gt: new Date() } },
      data: { passwordHash: newPasswordHash, resetTokenHash: null, resetExpiresAt: null },
    });
    return result.count === 1;
  } catch {
    return false;
  }
}
