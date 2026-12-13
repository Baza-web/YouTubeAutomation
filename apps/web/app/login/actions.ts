'use server';

import bcrypt from 'bcryptjs';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { prisma } from '@baza/api';
import { TENANT_SESSION_COOKIE, TENANT_SESSION_MAX_AGE_SECONDS, createTenantSessionCookieValue } from '../../lib/tenant-session';
import { ADMIN_SESSION_COOKIE, ADMIN_SESSION_MAX_AGE_SECONDS, createAdminSessionCookieValue } from '../../lib/admin-session';
import { ownerPasswordHash } from '../../lib/owner-login';

// A fixed, valid bcrypt hash of a value no account will ever have. When the
// email doesn't match any account, we still run bcrypt.compare against this
// instead of short-circuiting, so a bad email and a bad password take the
// same time to reject — no timing signal reveals which one was wrong.
const DUMMY_HASH = '$2a$12$CwTycUXWue0Thq9StjUM0uQxTmrjGeUxQNQVgqqhc7JgKJtBqkrNm';

export async function tenantLogin(formData: FormData) {
  const email = String(formData.get('email') ?? '').trim().toLowerCase();
  const password = String(formData.get('password') ?? '');

  const account = await prisma.account.findUnique({ where: { email } });
  const passwordMatches = await bcrypt.compare(password, account?.passwordHash ?? DUMMY_HASH);

  // The site owner signs in on this same form with the owner email and
  // password (ADMIN_EMAIL, and the password from /admin/reset or ADMIN_PASSWORD_HASH) — owners kept landing here
  // and being told their details were wrong. Both checks always run, so the
  // time taken never tells anyone whether an email is the owner's.
  const adminEmail = process.env.ADMIN_EMAIL;
  const adminPasswordHash = await ownerPasswordHash();
  const ownerPasswordMatches = await bcrypt.compare(password, adminPasswordHash || DUMMY_HASH);
  const isOwner = !!adminEmail && !!adminPasswordHash && email === adminEmail.toLowerCase() && ownerPasswordMatches;

  const cookieStore = await cookies();

  if ((!account || !passwordMatches) && isOwner) {
    cookieStore.set(ADMIN_SESSION_COOKIE, createAdminSessionCookieValue(adminEmail), {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      maxAge: ADMIN_SESSION_MAX_AGE_SECONDS,
      path: '/',
    });
    redirect('/');
  }

  if (!account || !passwordMatches) {
    redirect(`/login?error=${encodeURIComponent('Incorrect email or password.')}`);
  }

  cookieStore.set(TENANT_SESSION_COOKIE, createTenantSessionCookieValue(account.id), {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    maxAge: TENANT_SESSION_MAX_AGE_SECONDS,
    path: '/',
  });
  redirect('/');
}

export async function tenantLogout() {
  const cookieStore = await cookies();
  cookieStore.delete(TENANT_SESSION_COOKIE);
  redirect('/login');
}
