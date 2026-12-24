'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { StaffError, addStaff, removeStaff, renewInvite, setStaffActive, setStaffRole } from '@baza/api';
import { requirePermission, refusal } from '../../lib/account-context';
import type { InviteState } from './invite-form';
import { joinLink } from '../../lib/join-link';

/**
 * Only the owner of a business manages its people, and only that business's:
 * the accountId always comes from the sign-in, never from the form.
 */
const text = (formData: FormData, name: string) => String(formData.get(name) ?? '');

const plain = (err: unknown): string => {
  if (err instanceof StaffError) return err.message;
  console.error('[staff]', err);
  return 'That did not work just now. Please try again.';
};

/** The link is handed back to the open page only: it is never put in an address or stored. */
export async function invitePerson(_before: InviteState, formData: FormData): Promise<InviteState> {
  const refused = await refusal('own');
  if (refused) return { error: refused };
  const { accountId } = await requirePermission('own');
  const name = text(formData, 'name').trim();
  try {
    const { token } = await addStaff(accountId, { name, email: text(formData, 'email'), role: text(formData, 'role') });
    revalidatePath('/staff');
    return { link: await joinLink(token), name };
  } catch (err) {
    return { error: plain(err) };
  }
}

export async function newLink(_before: InviteState, formData: FormData): Promise<InviteState> {
  const refused = await refusal('own');
  if (refused) return { error: refused };
  const { accountId } = await requirePermission('own');
  try {
    return { link: await joinLink(await renewInvite(accountId, text(formData, 'staffId'))), name: text(formData, 'name') };
  } catch (err) {
    return { error: plain(err) };
  }
}

async function change(done: string, run: (accountId: string) => Promise<void>): Promise<never> {
  const { accountId } = await requirePermission('own');
  let error: string | null = null;
  try {
    await run(accountId);
  } catch (err) {
    error = plain(err);
  }
  redirect(error ? `/staff?error=${encodeURIComponent(error)}` : `/staff?notice=${encodeURIComponent(done)}`);
}

export async function changeRole(formData: FormData) {
  await change('Saved. It counts from their next click.', (accountId) => setStaffRole(accountId, text(formData, 'staffId'), text(formData, 'role')));
}

export async function pausePerson(formData: FormData) {
  const active = text(formData, 'active') === '1';
  await change(active ? 'They can sign in again.' : 'Paused. They are signed out everywhere.', (accountId) =>
    setStaffActive(accountId, text(formData, 'staffId'), active),
  );
}

export async function removePerson(formData: FormData) {
  await change('Removed. They can no longer sign in.', (accountId) => removeStaff(accountId, text(formData, 'staffId')));
}
