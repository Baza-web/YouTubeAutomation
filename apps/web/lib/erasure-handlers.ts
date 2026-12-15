import type { ErasureHandlers } from '@baza/api';
import { stripeClient } from './stripe';

/**
 * The part of the clean-up after "Delete account" that only this app can
 * do: billing lives here, not in @baza/api. Used by the delete actions and
 * by the hourly clean-up cron.
 */
async function cancelSubscription(subscriptionId: string): Promise<void> {
  try {
    await stripeClient().subscriptions.cancel(subscriptionId);
  } catch (err) {
    // Already cancelled or never existed: there is nothing left to stop.
    if ((err as { code?: string }).code === 'resource_missing') return;
    throw err;
  }
}

/** Without a Stripe key the task simply waits (see AccountErasureService.processPending). */
export function webErasureHandlers(): ErasureHandlers {
  return process.env.STRIPE_SECRET_KEY ? { cancelSubscription } : {};
}
