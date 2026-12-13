'use server';

import bcrypt from 'bcryptjs';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { ADMIN_SESSION_COOKIE, ADMIN_SESSION_MAX_AGE_SECONDS, createAdminSessionCookieValue } from '../../../lib/admin-session';
import { ownerPasswordHash } from '../../../lib/owner-login';

export async function adminLogin(formData: FormData) {
  const email = String(formData.get('email') ?? '').trim();
  const password = String(formData.get('password') ?? '');

  const adminEmail = process.env.ADMIN_EMAIL;
  // A password reset from /admin/reset is stored in the database and wins over the env hash.
  const adminPasswordHash = await ownerPasswordHash();
  if (!adminEmail || !adminPasswordHash) {
    redirect(`/admin/login?error=${encodeURIComponent('Admin login is not configured on this deployment yet.')}`);
  }

  // bcrypt.compare always runs, even on a wrong email, so a wrong email
  // and a wrong password take the same time to reject — no timing signal
  // either way reveals which one was wrong.
  const passwordMatches = await bcrypt.compare(password, adminPasswordHash);
  const emailMatches = email.toLowerCase() === adminEmail.toLowerCase();
  if (!emailMatches || !passwordMatches) {
    redirect(`/admin/login?error=${encodeURIComponent('Incorrect email or password.')}${formData.get('next') === 'home' ? '&next=home' : ''}`);
  }

  const cookieStore = await cookies();
  cookieStore.set(ADMIN_SESSION_COOKIE, createAdminSessionCookieValue(adminEmail), {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    maxAge: ADMIN_SESSION_MAX_AGE_SECONDS,
    path: '/',
  });
  // The owner signing in to reach their own brands goes back to them; the admin panel is one link away.
  redirect(formData.get('next') === 'home' ? '/' : '/admin');
}

export async function adminLogout() {
  const cookieStore = await cookies();
  cookieStore.delete(ADMIN_SESSION_COOKIE);
  redirect('/admin/login');
}

/** Log out from the owner's own pages (the home page bar): back to the main Log in page, not the admin one. */
export async function ownerLogout() {
  const cookieStore = await cookies();
  cookieStore.delete(ADMIN_SESSION_COOKIE);
  redirect('/login');
}
