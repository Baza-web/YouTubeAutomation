import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Admin auth is deliberately not the Account/tenant login system
 * (apps/api/src/brand/brand.service.ts's Account model) — there is
 * exactly one admin (Basith), identified by the ADMIN_EMAIL env var and a
 * bcrypt password hash — ADMIN_PASSWORD_HASH, or the OwnerLogin row once the
 * owner has reset it (lib/owner-login.ts). Never a plaintext password in
 * code, git, or this app's database. This only runs in Server
 * Components/Actions (Node.js runtime), never in middleware, so node:crypto
 * is safe to use directly — no Edge-runtime polyfill concerns.
 */
export const ADMIN_SESSION_COOKIE = 'baza_admin_session';
// The admin sign-in is also how the owner reaches their own brands, so it lasts as long as a business sign-in.
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days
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

  let expected: string;
  try {
    expected = sign(payload);
  } catch {
    // No signing secret on this deployment: nobody is an admin.
    return false;
  }
  const sigBuf = Buffer.from(signature);
  const expectedBuf = Buffer.from(expected);
  if (sigBuf.length !== expectedBuf.length || !timingSafeEqual(sigBuf, expectedBuf)) return false;

  // The cookie must name the admin. A business cookie has the same shape
  // (id:expiry), so without this a business cookie would pass here if the
  // two signing secrets were ever set to the same value.
  const lastColon = payload.lastIndexOf(':');
  const adminEmail = process.env.ADMIN_EMAIL;
  if (!adminEmail || payload.slice(0, lastColon).toLowerCase() !== adminEmail.toLowerCase()) return false;

  const expiry = Number(payload.slice(lastColon + 1));
  return Number.isFinite(expiry) && Date.now() < expiry;
}
