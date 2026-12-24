'use server';

import { redirect } from 'next/navigation';
import { prisma } from '@baza/api';
import { currentViewer } from '../../lib/account-context';
import { setOpenCompany } from '../../lib/sign-in';

/** The platform owner steps into one business, sees it as its owner does, and steps out again. */
export async function openCompany(formData: FormData) {
  if ((await currentViewer())?.kind !== 'PLATFORM') redirect('/admin/login');
  const account = await prisma.account.findUnique({ where: { id: String(formData.get('accountId') ?? '') }, select: { id: true } });
  if (!account) redirect(`/admin?error=${encodeURIComponent('That business no longer exists.')}`);
  await setOpenCompany(account.id);
  redirect(formData.get('to') === 'staff' ? '/staff' : '/');
}

export async function closeCompany() {
  if ((await currentViewer())?.kind !== 'PLATFORM') redirect('/login');
  await setOpenCompany(null);
  redirect('/admin');
}
