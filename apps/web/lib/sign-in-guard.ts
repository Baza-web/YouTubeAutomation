import { headers } from 'next/headers';
import { beginSignIn, type SignInTry } from '@baza/api';

export const tooMany = (minutes: number) =>
  `Too many wrong tries. Wait ${minutes} minute${minutes === 1 ? '' : 's'} and try again. The right password will not work before then either.`;

/** Counts this try against the visitor's address, which Vercel sets itself: a browser cannot choose it. */
export async function guardSignIn(email: string): Promise<SignInTry> {
  const list = await headers();
  const address = list.get('x-real-ip') ?? list.get('x-forwarded-for')?.split(',')[0] ?? 'unknown';
  return beginSignIn(email, address);
}
