import { createHash, randomBytes } from 'node:crypto';

/**
 * One login: the owner comes in from Baza ERP without the admin password
 * (docs/one-login.md). Off until PLATFORM_ACCESS_URL and PLATFORM_ACCESS_KEY are
 * set, the same two settings the list of clients uses.
 *
 * The browser keeps `verifier` in a cookie and the ERP only ever sees its
 * hash, so a pass that is stolen on the way is worth nothing in another browser.
 */
const SYSTEM = 'content-engine';
const TIMEOUT_MS = 10_000;

export const ONE_LOGIN_FAILED = 'One login from Baza ERP did not work. Try it again from the SaaS Business menu, or sign in here.';

function settings() {
  const url = process.env.PLATFORM_ACCESS_URL?.trim().replace(/\/+$/, '');
  const key = process.env.PLATFORM_ACCESS_KEY?.trim();
  return url && key ? { url, key } : null;
}

/** Where to send the browser for a pass, and what it must bring back. Null: not connected. */
export function startOneLogin(): { to: string; verifier: string } | null {
  const erp = settings();
  if (!erp) return null;
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('hex');
  return { to: `${erp.url}/sign-in-to/${SYSTEM}?challenge=${challenge}`, verifier };
}

/** Hands the pass to the ERP. True only when it says this is the owner. */
export async function finishOneLogin(code: string | null | undefined, verifier: string | null | undefined): Promise<boolean> {
  const erp = settings();
  if (!erp || !code || !verifier) return false;
  try {
    const res = await fetch(`${erp.url}/api/platform/owner-sign-in`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${erp.key}` },
      body: JSON.stringify({ code, verifier }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: 'error', // never carry the key to another address
      cache: 'no-store',
    });
    if (!res.ok) throw new Error(`answered ${res.status}`);
    return ((await res.json()) as { ok?: unknown }).ok === true;
  } catch (err) {
    console.warn(`One login failed: the ERP ${err instanceof Error ? err.message : 'gave no answer'}.`);
    return false;
  }
}
