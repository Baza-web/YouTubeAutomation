import Stripe from 'stripe';
import type { Plan } from '@baza/shared';

/**
 * Test-mode price IDs created directly in Stripe for the 3 plans (products:
 * "Baza Content Engine - Limited/Medium/Unlimited", $49/$149/$399 monthly).
 * Env vars let a live-mode deployment override these without a code change —
 * swap STRIPE_PRICE_* once real (non-test) prices exist.
 */
const DEFAULT_TEST_PRICE_IDS: Record<Plan, string> = {
  LIMITED: 'price_1UjEe4QiZZaelWbp6O2ZEUSw',
  MEDIUM: 'price_1UjEe4QiZZaelWbpduc5383x',
  UNLIMITED: 'price_1UjEe5QiZZaelWbpWkKb6JVJ',
};

export function stripePriceIdForPlan(plan: Plan): string {
  const envKey = `STRIPE_PRICE_${plan}` as const;
  return process.env[envKey] || DEFAULT_TEST_PRICE_IDS[plan];
}

export function planForStripePriceId(priceId: string): Plan | null {
  const plans: Plan[] = ['LIMITED', 'MEDIUM', 'UNLIMITED'];
  return plans.find((plan) => stripePriceIdForPlan(plan) === priceId) ?? null;
}

let cachedClient: Stripe | null = null;

/** Throws rather than returning null so callers never silently no-op a checkout/webhook call. */
export function stripeClient(): Stripe {
  if (cachedClient) return cachedClient;
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error('STRIPE_SECRET_KEY is not set — billing is disabled until it is.');
  cachedClient = new Stripe(key, { apiVersion: '2025-02-24.acacia' });
  return cachedClient;
}
