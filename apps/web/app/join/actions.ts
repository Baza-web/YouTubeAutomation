'use server';

import bcrypt from 'bcryptjs';
import { redirect } from 'next/navigation';
import { acceptInvite, readInvite } from '@baza/api';
import { startTenantSession } from '../../lib/sign-in';

const MIN_LENGTH = 10;
/** bcrypt reads no further than this many bytes. */
const MAX_BYTES = 72;

/** The person behind a one-time link picks their password and is signed in. */
export async function join(formData: FormData) {
  const token = String(formData.get('token') ?? '');
  const password = String(formData.get('password') ?? '');
  const back = (message: string) => redirect(`/join?token=${encodeURIComponent(token)}&error=${encodeURIComponent(message)}`);

  if (!(await readInvite(token))) redirect('/join');
  if (password.length < MIN_LENGTH) back(`Use at least ${MIN_LENGTH} characters.`);
  if (Buffer.byteLength(password) > MAX_BYTES) back('That password is too long. Use a shorter one.');
  if (password !== String(formData.get('confirm') ?? '')) back('The two passwords do not match.');

  const person = await acceptInvite(token, await bcrypt.hash(password, 12));
  if (!person) redirect('/join');
  await startTenantSession({ kind: 'STAFF', staffId: person.id, version: person.sessionVersion });
  redirect('/');
}
