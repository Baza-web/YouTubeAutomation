'use server';

import bcrypt from 'bcryptjs';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { prisma } from '@baza/api';
import { PLANS, type Plan } from '@baza/shared';

function isPlan(value: string): value is Plan {
  return (PLANS as readonly string[]).includes(value);
}

/** Creates a new business (Account). No Stripe wiring yet — plan is assigned here by hand until that's connected. */
export async function createAccount(formData: FormData) {
  const name = String(formData.get('name') ?? '').trim();
  const email = String(formData.get('email') ?? '').trim().toLowerCase();
  const password = String(formData.get('password') ?? '');
  const planRaw = String(formData.get('plan') ?? 'LIMITED');
  const plan = isPlan(planRaw) ? planRaw : 'LIMITED';

  if (!name || !email || !password) {
    redirect(`/admin?error=${encodeURIComponent('Name, email, and password are all required')}`);
  }
  if (password.length < 8) {
    redirect(`/admin?error=${encodeURIComponent('Password must be at least 8 characters')}`);
  }

  const existing = await prisma.account.findUnique({ where: { email } });
  if (existing) redirect(`/admin?error=${encodeURIComponent(`An account with email "${email}" already exists`)}`);

  const passwordHash = await bcrypt.hash(password, 12);
  await prisma.account.create({ data: { name, email, passwordHash, plan } });

  revalidatePath('/admin');
}

/** Changes an existing account's plan — e.g. after they upgrade/downgrade outside Stripe (manual for now). */
export async function updateAccountPlan(formData: FormData) {
  const accountId = String(formData.get('accountId') ?? '');
  const planRaw = String(formData.get('plan') ?? '');
  if (!accountId || !isPlan(planRaw)) redirect(`/admin?error=${encodeURIComponent('Missing or invalid plan')}`);

  await prisma.account.update({ where: { id: accountId }, data: { plan: planRaw } });
  revalidatePath('/admin');
}
