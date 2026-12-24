'use server';

import bcrypt from 'bcryptjs';
import { redirect } from 'next/navigation';
import { endAllSessions, startOwnerSession } from '../../../lib/sign-in';
import { ownerPasswordHash } from '../../../lib/owner-login';
import { guardSignIn, tooMany } from '../../../lib/sign-in-guard';

export async function adminLogin(formData: FormData) {
  const email = String(formData.get('email') ?? '').trim();
  const password = String(formData.get('password') ?? '');

  const adminEmail = process.env.ADMIN_EMAIL;
  // A password reset from /admin/reset is stored in the database and wins over the env hash.
  const adminPasswordHash = await ownerPasswordHash();
  if (!adminEmail || !adminPasswordHash) {
    redirect(`/admin/login?error=${encodeURIComponent('Admin login is not configured on this deployment yet.')}`);
  }

  const back = (message: string) =>
    redirect(`/admin/login?error=${encodeURIComponent(message)}${formData.get('next') === 'home' ? '&next=home' : ''}`);
  const attempt = await guardSignIn(email);
  if (attempt.waitMinutes) back(tooMany(attempt.waitMinutes));

  // bcrypt.compare always runs, even on a wrong email, so a wrong email
  // and a wrong password take the same time to reject — no timing signal
  // either way reveals which one was wrong.
  const passwordMatches = await bcrypt.compare(password, adminPasswordHash);
  const emailMatches = email.toLowerCase() === adminEmail.toLowerCase();
  if (!emailMatches || !passwordMatches) {
    back('Incorrect email or password.');
  }

  await attempt.succeeded();
  await startOwnerSession(adminEmail);
  // The owner signing in to reach their own brands goes back to them; the admin panel is one link away.
  redirect(formData.get('next') === 'home' ? '/' : '/admin');
}

export async function adminLogout() {
  await endAllSessions();
  redirect('/admin/login');
}

/** Log out from the owner's own pages (the home page bar): back to the main Log in page, not the admin one. */
export async function ownerLogout() {
  await endAllSessions();
  redirect('/login');
}
