import { HOUSE_ACCOUNT_EMAIL } from './house-account.js';

/**
 * The owner's list of clients, kept in Baza ERP: may this business use the
 * Content Engine? Used only when PLATFORM_ACCESS_URL and PLATFORM_ACCESS_KEY are set
 * (docs/client-list.md).
 *
 * The list is asked at sign-in and on every click of a signed-in business, and
 * its answer is kept for five minutes. A list that does not answer changes
 * nothing: the last answer stands, and a business never asked about is let in.
 */
const FRESH_MS = 5 * 60_000;
const RETRY_MS = 30_000;
const TIMEOUT_MS = 3_000;

export const SWITCHED_OFF = 'This business cannot use the Content Engine at the moment. Nothing has been deleted. Please contact us.';

const answers = new Map<string, { allowed: boolean; askAgainAt: number }>();
const asking = new Map<string, Promise<boolean>>();

export async function mayUseContentEngine(account: { id: string; name: string; email: string | null }): Promise<boolean> {
  const url = process.env.PLATFORM_ACCESS_URL?.trim().replace(/\/+$/, '');
  const key = process.env.PLATFORM_ACCESS_KEY?.trim();
  if (!url || !key || account.email === HOUSE_ACCOUNT_EMAIL) return true;

  const known = answers.get(account.id);
  if (known && known.askAgainAt > Date.now()) return known.allowed;
  let question = asking.get(account.id);
  if (!question) {
    question = ask(url, key, account).finally(() => asking.delete(account.id));
    asking.set(account.id, question);
  }
  return question;
}

async function ask(url: string, key: string, account: { id: string; name: string }): Promise<boolean> {
  try {
    const res = await fetch(`${url}/api/platform/access`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({ account: account.id, name: account.name }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: 'error', // never carry the key to another address
      cache: 'no-store',
    });
    if (!res.ok) throw new Error(`answered ${res.status}`);
    const { allowed } = (await res.json()) as { allowed?: unknown };
    if (typeof allowed !== 'boolean') throw new Error('gave no answer');
    answers.set(account.id, { allowed, askAgainAt: Date.now() + FRESH_MS });
    return allowed;
  } catch (err) {
    const allowed = answers.get(account.id)?.allowed ?? true;
    answers.set(account.id, { allowed, askAgainAt: Date.now() + RETRY_MS });
    console.warn(`The list of clients did not answer (${err instanceof Error ? err.message : 'unknown'}); keeping the last answer.`);
    return allowed;
  }
}

/** For tests: forget every answer, as after a restart. */
export function forgetClientListAnswers(): void {
  answers.clear();
}
