'use server';

import { redirect } from 'next/navigation';
import { finishTelegramLink, removeTelegramChat, sendTelegram, startTelegramLink } from '@baza/api';
import { resolveOwnerAccountId } from '../../lib/account-context';

/** Post alerts are the owner's (same rule as the bell), so only the owner can connect a chat. */
async function owner(): Promise<string> {
  const accountId = await resolveOwnerAccountId();
  if (!accountId) redirect('/login');
  return accountId;
}

const back = (result: string) => redirect(`/account?telegram=${result}#telegram`);

export async function connectTelegram() {
  await startTelegramLink(await owner());
  back('link');
}

export async function finishTelegram() {
  back((await finishTelegramLink(await owner())) ? 'connected' : 'not-yet');
}

export async function testTelegram() {
  const sent = await sendTelegram(await owner(), '👋 Test from Baza Content Engine. Your post alerts will arrive here.');
  back(sent > 0 ? 'tested' : 'failed');
}

export async function disconnectTelegram(formData: FormData) {
  await removeTelegramChat(await owner(), String(formData.get('id') ?? ''));
  back('removed');
}
