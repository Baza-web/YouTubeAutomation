'use server';

import bcrypt from 'bcryptjs';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { ADMIN_SESSION_COOKIE, ADMIN_SESSION_MAX_AGE_SECONDS, createAdminSessionCookieValue } from '../../../lib/admin-session';
import { spendResetToken } from '../../../lib/owner-login';

const MIN_LENGTH = 10;
const MAX_LENGTH = 200;

export async function resetOwnerPassword(formData: FormData) {
  const token = String(formData.get('token') ?? '');
  const password = String(formData.get('password') ?? '');
  const confirm = String(formData.get('confirm') ?? '');
  const back = (message: string) => redirect(`/admin/reset?token=${encodeURIComponent(token)}&error=${encodeURIComponent(message)}`);

  if (password.length < MIN_LENGTH) back(`Use at least ${MIN_LENGTH} characters.`);
  if (password.length > MAX_LENGTH) back(`Use ${MAX_LENGTH} characters or fewer.`);
  if (password !== confirm) back('The two passwords do not match.');

  const adminEmail = process.env.ADMIN_EMAIL;
  if (!adminEmail) back('Owner sign-in is not set up on this site.');

  const used = await spendResetToken(token, await bcrypt.hash(password, 12));
  if (!used) redirect('/admin/reset?expired=1');

  // Signed straight in with the new password — the link is already spent.
  const cookieStore = await cookies();
  cookieStore.set(ADMIN_SESSION_COOKIE, createAdminSessionCookieValue(adminEmail as string), {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    maxAge: ADMIN_SESSION_MAX_AGE_SECONDS,
    path: '/',
  });
  redirect('/');
}
