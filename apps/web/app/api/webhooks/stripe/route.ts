import { NextResponse, type NextRequest } from 'next/server';
import type Stripe from 'stripe';
import { prisma } from '@baza/api';
import { stripeClient, planForStripePriceId } from '../../../../lib/stripe';

/**
 * Stripe calls this directly (not through the browser), so there's no
 * session/cookie to check here — constructEvent's signature verification
 * against STRIPE_WEBHOOK_SECRET is the entire trust boundary for this route.
 */
export async function POST(request: NextRequest) {
  const signature = request.headers.get('stripe-signature');
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!signature || !webhookSecret) {
    return NextResponse.json({ error: 'Webhook not configured' }, { status: 500 });
  }

  const rawBody = await request.text();
  let event: Stripe.Event;
  try {
    event = stripeClient().webhooks.constructEvent(rawBody, signature, webhookSecret);
  } catch (err) {
    return NextResponse.json({ error: `Signature verification failed: ${err instanceof Error ? err.message : String(err)}` }, { status: 400 });
  }

  switch (event.type) {
    case 'checkout.session.completed': {
      const session = event.data.object as Stripe.Checkout.Session;
      const accountId = session.metadata?.accountId;
      const plan = session.metadata?.plan;
      // "unpaid" means the checkout finished but the money has not arrived
      // (a delayed payment method) — the subscription's own events report it
      // once it has, so the plan is not handed out yet.
      const paid = session.payment_status !== 'unpaid';
      if (paid && accountId && plan && typeof session.customer === 'string' && typeof session.subscription === 'string') {
        const before = await prisma.account.findUnique({ where: { id: accountId }, select: { stripeSubscriptionId: true } });
        if (!before) break;
        await prisma.account.update({
          where: { id: accountId },
          data: {
            stripeCustomerId: session.customer,
            stripeSubscriptionId: session.subscription,
            plan,
            subscriptionStatus: 'ACTIVE',
          },
        });
        // One business, one subscription: a plan bought to replace an
        // earlier one ends the earlier one, with the unused part credited —
        // otherwise the customer would keep paying for both. A failure here
        // must not undo the new plan, so it is logged for the admin instead.
        const superseded = before.stripeSubscriptionId;
        if (superseded && superseded !== session.subscription) {
          try {
            await stripeClient().subscriptions.cancel(superseded, { prorate: true });
          } catch (err) {
            console.error(
              `[stripe webhook] account ${accountId}: could not end the earlier subscription after a plan change — end it by hand in Stripe:`,
              err instanceof Error ? err.message : String(err),
            );
          }
        }
      }
      break;
    }

    case 'customer.subscription.updated': {
      const subscription = event.data.object as Stripe.Subscription;
      const accountId = subscription.metadata?.accountId;
      const priceId = subscription.items.data[0]?.price?.id;
      const plan = priceId ? planForStripePriceId(priceId) : null;
      const account = accountId
        ? await prisma.account.findUnique({ where: { id: accountId } })
        : await prisma.account.findFirst({ where: { stripeSubscriptionId: subscription.id } });
      // News about a subscription that is not this business's current one
      // (an earlier plan it has since replaced) must not change its plan.
      if (account && (!account.stripeSubscriptionId || account.stripeSubscriptionId === subscription.id)) {
        await prisma.account.update({
          where: { id: account.id },
          data: {
            subscriptionStatus: mapStripeStatus(subscription.status),
            ...(plan ? { plan } : {}),
          },
        });
      }
      break;
    }

    case 'customer.subscription.deleted': {
      const subscription = event.data.object as Stripe.Subscription;
      const account = await prisma.account.findFirst({ where: { stripeSubscriptionId: subscription.id } });
      if (account) {
        // Plan is left as-is on cancellation — see billing docs/chat note: an
        // automatic downgrade could silently lock the business out of brands
        // it already created, so this is a flag for the platform admin to
        // follow up on by hand, not an automatic access change.
        await prisma.account.update({ where: { id: account.id }, data: { subscriptionStatus: 'CANCELED' } });
      }
      break;
    }

    default:
      break;
  }

  return NextResponse.json({ received: true });
}

function mapStripeStatus(status: Stripe.Subscription.Status): string {
  switch (status) {
    case 'active':
      return 'ACTIVE';
    case 'past_due':
    case 'unpaid':
      return 'PAST_DUE';
    case 'canceled':
    case 'incomplete_expired':
      return 'CANCELED';
    case 'trialing':
      return 'TRIALING';
    case 'incomplete':
      // First payment not finished yet.
      return 'INCOMPLETE';
    case 'paused':
      return 'PAUSED';
    default:
      return 'ACTIVE';
  }
}
