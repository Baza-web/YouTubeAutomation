import { createHmac, timingSafeEqual } from 'node:crypto';

export const TENANT_SESSION_COOKIE = 'baza_tenant_session';
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days
export const TENANT_SESSION_MAX_AGE_SECONDS = SESSION_TTL_MS / 1000;

function sessionSecret(): string {
  const value = process.env.TENANT_SESSION_SECRET;
  if (!value) throw new Error('TENANT_SESSION_SECRET is not set — business login is disabled until it is.');
  return value;
}

function sign(payload: string): string {
  return createHmac('sha256', sessionSecret()).update(payload).digest('base64url');
}

/** Who a sign-in belongs to: the business itself, or one of its people. */
export type TenantSession = { kind: 'BUSINESS'; accountId: string } | { kind: 'STAFF'; staffId: string; version: number };

const STAFF_PREFIX = 'staff.';

export function createTenantSessionCookieValue(session: TenantSession): string {
  const subject = session.kind === 'STAFF' ? `${STAFF_PREFIX}${session.staffId}.${session.version}` : session.accountId;
  const payload = `${subject}:${Date.now() + SESSION_TTL_MS}`;
  const payloadB64 = Buffer.from(payload, 'utf8').toString('base64url');
  return `${payloadB64}.${sign(payload)}`;
}

/** Returns whom the cookie vouches for, or null if missing/invalid/expired. Never throws. */
export function verifyTenantSessionCookieValue(value: string | undefined): TenantSession | null {
  if (!value) return null;
  const dot = value.indexOf('.');
  if (dot < 0) return null;
  const payloadB64 = value.slice(0, dot);
  const signature = value.slice(dot + 1);
  let payload: string;
  try {
    payload = Buffer.from(payloadB64, 'base64url').toString('utf8');
  } catch {
    return null;
  }
  let expected: string;
  try {
    expected = sign(payload);
  } catch {
    return null;
  }
  const sigBuf = Buffer.from(signature);
  const expectedBuf = Buffer.from(expected);
  if (sigBuf.length !== expectedBuf.length || !timingSafeEqual(sigBuf, expectedBuf)) return null;

  const lastColon = payload.lastIndexOf(':');
  const subject = payload.slice(0, lastColon);
  const expiry = Number(payload.slice(lastColon + 1));
  if (!Number.isFinite(expiry) || Date.now() >= expiry) return null;
  if (!subject.startsWith(STAFF_PREFIX)) return { kind: 'BUSINESS', accountId: subject };
  const [staffId, version] = subject.slice(STAFF_PREFIX.length).split('.');
  return staffId && /^\d+$/.test(version ?? '') ? { kind: 'STAFF', staffId, version: Number(version) } : null;
}
