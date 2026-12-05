'use server';

import bcrypt from 'bcryptjs';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { prisma } from '@baza/api';
import { TENANT_SESSION_COOKIE, TENANT_SESSION_MAX_AGE_SECONDS, createTenantSessionCookieValue } from '../../lib/tenant-session';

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

  if (!account || !passwordMatches) {
    redirect(`/login?error=${encodeURIComponent('Incorrect email or password.')}`);
  }

  const cookieStore = await cookies();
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
