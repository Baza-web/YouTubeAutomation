import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Admin auth is deliberately not the Account/tenant login system
 * (apps/api/src/brand/brand.service.ts's Account model) — there is
 * exactly one admin (Basith), identified by ADMIN_EMAIL/ADMIN_PASSWORD_HASH
 * env vars (bcrypt hash, never a plaintext password in code, git, or this
 * app's database), not a row in any table. This only runs in Server
 * Components/Actions (Node.js runtime), never in middleware, so node:crypto
 * is safe to use directly — no Edge-runtime polyfill concerns.
 */
export const ADMIN_SESSION_COOKIE = 'baza_admin_session';
const SESSION_TTL_MS = 1000 * 60 * 60 * 12; // 12 hours
export const ADMIN_SESSION_MAX_AGE_SECONDS = SESSION_TTL_MS / 1000;

function sessionSecret(): string {
  const value = process.env.ADMIN_SESSION_SECRET;
  if (!value) throw new Error('ADMIN_SESSION_SECRET is not set — admin login is disabled until it is.');
  return value;
}

function sign(payload: string): string {
  return createHmac('sha256', sessionSecret()).update(payload).digest('base64url');
}

/** email is never attacker-controlled here (only set right after a verified password check), so a plain colon-joined payload is fine. */
export function createAdminSessionCookieValue(email: string): string {
  const payload = `${email}:${Date.now() + SESSION_TTL_MS}`;
  const payloadB64 = Buffer.from(payload, 'utf8').toString('base64url');
  return `${payloadB64}.${sign(payload)}`;
}

export function verifyAdminSessionCookieValue(value: string | undefined): boolean {
  if (!value) return false;
  const dot = value.indexOf('.');
  if (dot < 0) return false;
  const payloadB64 = value.slice(0, dot);
  const signature = value.slice(dot + 1);

  let payload: string;
  try {
    payload = Buffer.from(payloadB64, 'base64url').toString('utf8');
  } catch {
    return false;
  }

  const expected = sign(payload);
  const sigBuf = Buffer.from(signature);
  const expectedBuf = Buffer.from(expected);
  if (sigBuf.length !== expectedBuf.length || !timingSafeEqual(sigBuf, expectedBuf)) return false;

  const expiry = Number(payload.slice(payload.lastIndexOf(':') + 1));
  return Number.isFinite(expiry) && Date.now() < expiry;
}
