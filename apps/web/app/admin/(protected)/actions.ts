'use server';

import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { accountErasureService, createBusiness, ErasureRefusedError, prisma, StaffError } from '@baza/api';
import { PLANS, type Plan } from '@baza/shared';
import { ADMIN_SESSION_COOKIE, verifyAdminSessionCookieValue } from '../../../lib/admin-session';
import { webErasureHandlers } from '../../../lib/erasure-handlers';
import { joinLink } from '../../../lib/join-link';
import type { InviteState } from '../../staff/invite-form';

/**
 * The layout only guards the page. A server action is its own web address
 * that can be called without ever loading that page, so each action checks
 * the admin sign-in itself.
 */
async function requireAdmin(): Promise<void> {
  const cookieStore = await cookies();
  if (!verifyAdminSessionCookieValue(cookieStore.get(ADMIN_SESSION_COOKIE)?.value)) {
    redirect('/admin/login');
  }
}

function isPlan(value: string): value is Plan {
  return (PLANS as readonly string[]).includes(value);
}

/**
 * Adds a business (tenant). Only the platform owner can: nothing else in the
 * app creates an Account. With an owner's name and email it answers with that
 * person's one-time link; without, their owner is added later from its Staff page.
 */
export async function createAccount(_before: InviteState, formData: FormData): Promise<InviteState> {
  await requireAdmin();
  const name = String(formData.get('name') ?? '').trim();
  const planRaw = String(formData.get('plan') ?? 'LIMITED');
  const ownerName = String(formData.get('ownerName') ?? '').trim();
  const ownerEmail = String(formData.get('ownerEmail') ?? '').trim();
  try {
    const { token } = await createBusiness({
      name,
      plan: isPlan(planRaw) ? planRaw : 'LIMITED',
      owner: ownerName || ownerEmail ? { name: ownerName, email: ownerEmail } : null,
    });
    revalidatePath('/admin');
    return token ? { link: await joinLink(token), name: ownerName } : { done: `${name} is added. Open it below, then use Staff to add its owner.` };
  } catch (err) {
    if (err instanceof StaffError) return { error: err.message };
    console.error('[admin createAccount]', err);
    return { error: 'The business could not be added just now. Please try again.' };
  }
}

/** Changes an existing account's plan — e.g. after they upgrade/downgrade outside Stripe (manual for now). */
export async function updateAccountPlan(formData: FormData) {
  await requireAdmin();
  const accountId = String(formData.get('accountId') ?? '');
  const planRaw = String(formData.get('plan') ?? '');
  if (!accountId || !isPlan(planRaw)) redirect(`/admin?error=${encodeURIComponent('Missing or invalid plan')}`);

  await prisma.account.update({ where: { id: accountId }, data: { plan: planRaw } });
  revalidatePath('/admin');
}

/**
 * Deletes a business and everything that belongs to it, for the owner to
 * act on a deletion request sent by email. The same erase as the
 * business's own "Delete account" button (AccountErasureService); the
 * owner's own account is refused there. The business name has to be typed
 * back, because this cannot be undone.
 */
export async function deleteAccount(formData: FormData) {
  await requireAdmin();
  const accountId = String(formData.get('accountId') ?? '');
  const confirmName = String(formData.get('confirmName') ?? '');

  const account = await prisma.account.findUnique({ where: { id: accountId }, select: { name: true } });
  if (!account) redirect(`/admin?error=${encodeURIComponent('That business no longer exists.')}`);
  if (confirmName.trim().toLowerCase() !== account.name.trim().toLowerCase()) {
    redirect(`/admin?error=${encodeURIComponent(`Type "${account.name}" exactly to delete it. Nothing was deleted.`)}`);
  }

  try {
    await accountErasureService.eraseAccount(accountId, 'OWNER');
  } catch (err) {
    if (err instanceof ErasureRefusedError) redirect(`/admin?error=${encodeURIComponent(err.message)}`);
    console.error('[admin deleteAccount] could not delete the business', err);
    redirect(`/admin?error=${encodeURIComponent('The business could not be deleted just now. Nothing was removed.')}`);
  }

  await accountErasureService.processPending(20_000, webErasureHandlers()).catch((err) => {
    console.error('[admin deleteAccount] clean-up will be retried by the cron', err);
  });

  revalidatePath('/admin');
  redirect(`/admin?notice=${encodeURIComponent(`"${account.name}" and everything in it have been deleted.`)}`);
}
