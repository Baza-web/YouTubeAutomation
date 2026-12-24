import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { prisma } from '../prisma/client.js';
import { SIGN_IN_LIMITS, beginSignIn } from './sign-in-guard.js';

const HOST = new URL(process.env.DATABASE_URL ?? 'postgres://none').hostname;
if (!['localhost', '127.0.0.1'].includes(HOST)) throw new Error('This test empties a table: it only runs on a local database.');

beforeEach(async () => void (await prisma.signInAttempt.deleteMany({})));
const tries = async (n: number, email: string | ((i: number) => string), ip: string | ((i: number) => string)) => {
  const at = (v: string | ((i: number) => string), i: number) => (typeof v === 'string' ? v : v(i));
  return Promise.all(Array.from({ length: n }, (_, i) => beginSignIn(at(email, i), at(ip, i))));
};
const allowed = (list: { waitMinutes: number | null }[]) => list.filter((t) => t.waitMinutes === null).length;

test('eight wrong tries, then a wait, even when all are sent at once', async () => {
  const list = await tries(30, 'maya@x.test', '1.1.1.1');
  assert.equal(allowed(list), SIGN_IN_LIMITS.emailAndPlace);
  const wait = list.find((t) => t.waitMinutes !== null)!.waitMinutes!;
  assert.ok(wait >= 14 && wait <= 15, `wait ${wait}`);
  assert.notEqual((await beginSignIn(' MAYA@x.test ', '1.1.1.1')).waitMinutes, null, 'capitals and spaces do not help');
});

test('the same person elsewhere, and a colleague in the same office, still get in', async () => {
  await tries(30, 'maya@x.test', '1.1.1.1');
  assert.equal((await beginSignIn('maya@x.test', '2.2.2.2')).waitMinutes, null);
  assert.equal((await beginSignIn('eden@x.test', '1.1.1.1')).waitMinutes, null);
});

test('a list of emails from one place, and one email from many places, are stopped', async () => {
  assert.equal(allowed(await tries(60, (i) => `p${i}@x.test`, '3.3.3.3')), SIGN_IN_LIMITS.place);
  assert.equal(allowed(await tries(130, 'boss@x.test', (i) => `9.9.${i}.1`)), SIGN_IN_LIMITS.email);
});

test('one IPv6 network counts as one place', async () => {
  assert.equal(allowed(await tries(20, 'v6@x.test', (i) => `2001:db8:0:1::${i + 1}`)), SIGN_IN_LIMITS.emailAndPlace);
  assert.equal((await beginSignIn('v6@x.test', '2001:db8:0:2::1')).waitMinutes, null);
});

test('it opens again after 15 minutes', async () => {
  await tries(20, 'maya@x.test', '1.1.1.1');
  await prisma.signInAttempt.updateMany({ data: { windowStart: new Date(Date.now() - 16 * 60_000) } });
  assert.equal((await beginSignIn('maya@x.test', '1.1.1.1')).waitMinutes, null);
});

test('signing in clears the count, and never uses up the office’s tries', async () => {
  for (let i = 0; i < 60; i++) {
    const t = await beginSignIn('maya@x.test', '1.1.1.1');
    assert.equal(t.waitMinutes, null, `try ${i}`);
    await t.succeeded();
  }
});

test('nothing readable is stored', async () => {
  await beginSignIn('maya@x.test', '1.1.1.1');
  for (const row of await prisma.signInAttempt.findMany()) assert.match(row.key, /^[0-9a-f]{64}$/);
});
