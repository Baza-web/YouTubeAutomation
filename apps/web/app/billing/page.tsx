import { redirect } from 'next/navigation';
import { prisma } from '@baza/api';
import { PLANS, PLAN_LIMITS } from '@baza/shared';
import { resolveTenantAccountId } from '../../lib/account-context';
import { startCheckout } from './actions';

export const dynamic = 'force-dynamic';

export default async function BillingPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; notice?: string }>;
}) {
  const { error, notice } = await searchParams;
  const accountId = await resolveTenantAccountId();
  if (!accountId) redirect('/login');

  const account = await prisma.account.findUniqueOrThrow({ where: { id: accountId } });
  const currentPlan = account.plan as keyof typeof PLAN_LIMITS;

  return (
    <div className="wrap">
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: '0.8rem' }}>
        <div>
          <div className="eyebrow">Baza Content Engine</div>
          <h1>Billing</h1>
          <p>{account.name} — test-mode Stripe checkout, no real charges yet.</p>
        </div>
        <a className="pill" href="/">
          ← Back to brands
        </a>
      </header>

      {error && <div className="error-banner">{error}</div>}
      {notice && <div className="info-banner">{notice}</div>}

      <section className="card">
        <h2>Current plan</h2>
        <p style={{ fontSize: '1.4rem', fontWeight: 700 }}>{currentPlan}</p>
        <p className="section-hint">
          Status: {account.subscriptionStatus}
          {account.stripeSubscriptionId ? ` · Stripe subscription ${account.stripeSubscriptionId}` : ' · no Stripe subscription yet'}
        </p>
      </section>

      <section className="card" style={{ marginTop: '1rem' }}>
        <h2>Plans</h2>
        <div className="channel-columns">
          {PLANS.map((plan) => {
            const limits = PLAN_LIMITS[plan];
            const isCurrent = plan === currentPlan;
            return (
              <div key={plan} className="channel-column" style={isCurrent ? { borderColor: 'var(--accent)' } : undefined}>
                <div className="channel-column-header">
                  <h2>{plan}</h2>
                  {isCurrent && <span className="pill">Current</span>}
                </div>
                <p style={{ fontSize: '1.6rem', fontWeight: 700 }}>
                  ${(limits.priceCents / 100).toFixed(0)}
                  <span style={{ fontSize: '0.9rem', fontWeight: 400, color: 'var(--muted)' }}>/mo</span>
                </p>
                <p className="section-hint">
                  {limits.maxBrands ?? 'Unlimited'} brand{limits.maxBrands === 1 ? '' : 's'} ·{' '}
                  {limits.maxContentItemsPerMonth ?? 'Unlimited'} content items/mo ·{' '}
                  {limits.maxPlatformsPerBrand ?? 'Unlimited'} platform{limits.maxPlatformsPerBrand === 1 ? '' : 's'}/brand ·{' '}
                  Auto Post {limits.allowedContentModes.includes('DRIVE_AUTO_POST') ? 'included' : 'not included'}
                </p>
                <form action={startCheckout}>
                  <input type="hidden" name="plan" value={plan} />
                  <button type="submit" className={isCurrent ? 'secondary' : undefined} disabled={isCurrent}>
                    {isCurrent ? 'Current plan' : 'Subscribe'}
                  </button>
                </form>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
