'use server';

import bcrypt from 'bcryptjs';
import { redirect } from 'next/navigation';
import { SWITCHED_OFF, mayUseContentEngine, prisma } from '@baza/api';
import { endAllSessions, startOwnerSession, startTenantSession } from '../../lib/sign-in';
import { ownerPasswordHash } from '../../lib/owner-login';
import { guardSignIn, tooMany } from '../../lib/sign-in-guard';

// A fixed, valid bcrypt hash of a value no account will ever have. When the
// email doesn't match any account, we still run bcrypt.compare against this
// instead of short-circuiting, so a bad email and a bad password take the
// same time to reject — no timing signal reveals which one was wrong.
const DUMMY_HASH = '$2a$12$CwTycUXWue0Thq9StjUM0uQxTmrjGeUxQNQVgqqhc7JgKJtBqkrNm';

/** Said only after a right password, so a stranger learns nothing about a business. */
const switchedOff = `/login?error=${encodeURIComponent(SWITCHED_OFF)}`;

export async function tenantLogin(formData: FormData) {
  const email = String(formData.get('email') ?? '').trim().toLowerCase();
  const password = String(formData.get('password') ?? '');

  const attempt = await guardSignIn(email);
  if (attempt.waitMinutes) redirect(`/login?error=${encodeURIComponent(tooMany(attempt.waitMinutes))}`);

  // An email is either a business's own sign-in or one person's, never both (staff.service.ts).
  const [account, person] = await Promise.all([
    prisma.account.findUnique({ where: { email }, select: { id: true, name: true, email: true, passwordHash: true } }),
    prisma.staffMember.findUnique({ where: { email }, select: { id: true, passwordHash: true, active: true, sessionVersion: true, account: { select: { id: true, name: true, email: true } } } }),
  ]);
  const storedHash = person?.passwordHash ?? account?.passwordHash ?? null;
  const passwordMatches = (await bcrypt.compare(password, storedHash ?? DUMMY_HASH)) && !!storedHash;

  // The site owner signs in on this same form with the owner email and
  // password (ADMIN_EMAIL, and the password from /admin/reset or ADMIN_PASSWORD_HASH) — owners kept landing here
  // and being told their details were wrong. Both checks always run, so the
  // time taken never tells anyone whether an email is the owner's.
  const adminEmail = process.env.ADMIN_EMAIL;
  const adminPasswordHash = await ownerPasswordHash();
  const ownerPasswordMatches = await bcrypt.compare(password, adminPasswordHash || DUMMY_HASH);
  const isOwner = !!adminEmail && !!adminPasswordHash && email === adminEmail.toLowerCase() && ownerPasswordMatches;

  if (isOwner) {
    await attempt.succeeded();
    await startOwnerSession(adminEmail);
    redirect('/');
  }
  if (passwordMatches && person?.active) {
    await attempt.succeeded();
    if (!(await mayUseContentEngine(person.account))) redirect(switchedOff);
    await prisma.staffMember.update({ where: { id: person.id }, data: { lastSignInAt: new Date() } });
    await startTenantSession({ kind: 'STAFF', staffId: person.id, version: person.sessionVersion });
    redirect('/');
  }
  if (passwordMatches && account && !person) {
    await attempt.succeeded();
    if (!(await mayUseContentEngine(account))) redirect(switchedOff);
    await startTenantSession({ kind: 'BUSINESS', accountId: account.id });
    redirect('/');
  }
  redirect(`/login?error=${encodeURIComponent('Incorrect email or password.')}`);
}

export async function tenantLogout() {
  await endAllSessions();
  redirect('/login');
}
