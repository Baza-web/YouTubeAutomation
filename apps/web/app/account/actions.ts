'use server';

import bcrypt from 'bcryptjs';
import { redirect } from 'next/navigation';
import { accountErasureService, ErasureRefusedError, prisma } from '@baza/api';
import { requirePermission } from '../../lib/account-context';
import { webErasureHandlers } from '../../lib/erasure-handlers';
import { endAllSessions } from '../../lib/sign-in';
import { guardSignIn, tooMany } from '../../lib/sign-in-guard';

const back = (message: string) => `/account?error=${encodeURIComponent(message)}#delete`;

/** Same words, whatever the capitals or spaces around them. */
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * "Delete my account": removes the signed-in business and everything that
 * belongs to it (see AccountErasureService). It cannot be undone, so it
 * needs three things at once: the business owner's own sign-in (never the
 * platform owner's), their password again, and its name typed out.
 */
export async function deleteOwnAccount(formData: FormData) {
  const viewer = await requirePermission('own');
  if (viewer.kind === 'PLATFORM') redirect(back('Use Admin to delete a customer’s business.'));
  const { accountId } = viewer;

  const password = String(formData.get('password') ?? '');
  const confirmName = String(formData.get('confirmName') ?? '');

  const account = await prisma.account.findUnique({
    where: { id: accountId },
    select: { name: true, passwordHash: true },
  });
  if (!account) redirect('/login');

  const attempt = await guardSignIn(`delete:${viewer.staffId ?? accountId}`);
  if (attempt.waitMinutes) redirect(back(`${tooMany(attempt.waitMinutes)} Nothing was deleted.`));

  const passwordHash = viewer.staffId
    ? (await prisma.staffMember.findUnique({ where: { id: viewer.staffId }, select: { passwordHash: true } }))?.passwordHash
    : account.passwordHash;
  if (!passwordHash || !(await bcrypt.compare(password, passwordHash))) {
    redirect(back('That password is not right. Nothing was deleted.'));
  }
  await attempt.succeeded();
  if (!sameName(confirmName, account.name)) {
    redirect(back(`Type "${account.name}" exactly to confirm. Nothing was deleted.`));
  }

  try {
    await accountErasureService.eraseAccount(accountId, 'SELF');
  } catch (err) {
    if (err instanceof ErasureRefusedError) redirect(back(err.message));
    console.error('[deleteOwnAccount] could not delete the account', err);
    redirect(back('The account could not be deleted just now. Nothing was removed. Please try again in a minute.'));
  }

  await endAllSessions();

  // Sign-ins, stored files and the plan are ended now where there is time;
  // the hourly clean-up finishes whatever is left.
  await accountErasureService.processPending(20_000, webErasureHandlers()).catch((err) => {
    console.error('[deleteOwnAccount] clean-up will be retried by the cron', err);
  });

  redirect(`/login?notice=${encodeURIComponent('Your account and everything in it have been deleted.')}`);
}
