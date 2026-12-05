'use server';

import { redirect } from 'next/navigation';
import { headers } from 'next/headers';
import { prisma } from '@baza/api';
import { PLANS, type Plan } from '@baza/shared';
import { resolveTenantAccountId } from '../../lib/account-context';
import { stripeClient, stripePriceIdForPlan } from '../../lib/stripe';

function isPlan(value: string): value is Plan {
  return (PLANS as readonly string[]).includes(value);
}

/**
 * Starts a Stripe Checkout session for the logged-in business to subscribe
 * to (or switch to) a plan. The webhook (app/api/webhooks/stripe) is what
 * actually flips Account.plan once Stripe confirms payment — this action
 * only ever redirects to Stripe's hosted page, it never sets the plan itself.
 */
export async function startCheckout(formData: FormData) {
  const accountId = await resolveTenantAccountId();
  if (!accountId) redirect('/login');

  const planRaw = String(formData.get('plan') ?? '');
  if (!isPlan(planRaw)) redirect(`/billing?error=${encodeURIComponent('Invalid plan')}`);

  const account = await prisma.account.findUniqueOrThrow({ where: { id: accountId! } });
  const headerList = await headers();
  const host = headerList.get('x-forwarded-host') ?? headerList.get('host');
  const proto = headerList.get('x-forwarded-proto') ?? 'https';
  const origin = `${proto}://${host}`;

  let checkoutUrl: string | null;
  try {
    const stripe = stripeClient();
    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      customer: account.stripeCustomerId ?? undefined,
      customer_email: account.stripeCustomerId ? undefined : account.email,
      line_items: [{ price: stripePriceIdForPlan(planRaw), quantity: 1 }],
      success_url: `${origin}/billing?notice=${encodeURIComponent('Subscription updated — this page will reflect it in a moment.')}`,
      cancel_url: `${origin}/billing?notice=${encodeURIComponent('Checkout canceled — no changes made.')}`,
      metadata: { accountId: account.id, plan: planRaw },
      subscription_data: { metadata: { accountId: account.id, plan: planRaw } },
    });
    checkoutUrl = session.url;
  } catch (err) {
    redirect(`/billing?error=${encodeURIComponent(err instanceof Error ? err.message : String(err))}`);
  }

  if (!checkoutUrl) redirect(`/billing?error=${encodeURIComponent('Stripe did not return a checkout URL')}`);
  redirect(checkoutUrl);
}
