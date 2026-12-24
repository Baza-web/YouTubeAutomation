import { headers } from 'next/headers';

/** The full address of a one-time link, on whichever address this site is open at. */
export async function joinLink(token: string): Promise<string> {
  const list = await headers();
  const host = list.get('x-forwarded-host') ?? list.get('host');
  return `${list.get('x-forwarded-proto') ?? 'https'}://${host}/join?token=${token}`;
}
