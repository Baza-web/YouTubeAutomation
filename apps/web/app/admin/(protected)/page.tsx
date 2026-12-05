import { prisma } from '@baza/api';
import { PLANS, PLAN_LIMITS } from '@baza/shared';
import { createAccount, updateAccountPlan } from './actions';

export const dynamic = 'force-dynamic';

export default async function AdminPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  const accounts = await prisma.account.findMany({
    orderBy: { createdAt: 'asc' },
    include: { brands: { select: { id: true } } },
  });

  return (
    <>
      {error && <div className="error-banner">{error}</div>}

      <section className="card">
        <h2>Plans</h2>
        <p className="section-hint">
          What each plan allows — Stripe isn&apos;t connected yet, so plans are assigned here by hand for now.
        </p>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: '0.6rem' }}>
            <thead>
              <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--line)' }}>
                <th style={{ padding: '0.4rem' }}>Plan</th>
                <th style={{ padding: '0.4rem' }}>Price/mo</th>
                <th style={{ padding: '0.4rem' }}>Brands</th>
                <th style={{ padding: '0.4rem' }}>Content items/mo</th>
                <th style={{ padding: '0.4rem' }}>Platforms/brand</th>
                <th style={{ padding: '0.4rem' }}>Auto Post</th>
              </tr>
            </thead>
            <tbody>
              {PLANS.map((plan) => {
                const limits = PLAN_LIMITS[plan];
                return (
                  <tr key={plan} style={{ borderBottom: '1px solid var(--line)' }}>
                    <td style={{ padding: '0.4rem', fontWeight: 600 }}>{plan}</td>
                    <td style={{ padding: '0.4rem' }}>${(limits.priceCents / 100).toFixed(0)}</td>
                    <td style={{ padding: '0.4rem' }}>{limits.maxBrands ?? 'Unlimited'}</td>
                    <td style={{ padding: '0.4rem' }}>{limits.maxContentItemsPerMonth ?? 'Unlimited'}</td>
                    <td style={{ padding: '0.4rem' }}>{limits.maxPlatformsPerBrand ?? 'Unlimited'}</td>
                    <td style={{ padding: '0.4rem' }}>{limits.allowedContentModes.includes('DRIVE_AUTO_POST') ? 'Yes' : 'No'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <details className="card" style={{ marginTop: '1rem' }}>
        <summary>Add a business ({accounts.length} so far)</summary>
        <form action={createAccount} className="form-row" style={{ marginTop: '0.9rem' }}>
          <div style={{ flex: 1, minWidth: 180 }}>
            <label htmlFor="acct-name">Business name</label>
            <input type="text" name="name" id="acct-name" placeholder="e.g. Acme Media Co" required />
          </div>
          <div style={{ flex: 1, minWidth: 180 }}>
            <label htmlFor="acct-email">Login email</label>
            <input type="email" name="email" id="acct-email" required />
          </div>
          <div style={{ flex: 1, minWidth: 180 }}>
            <label htmlFor="acct-password">Password</label>
            <input type="password" name="password" id="acct-password" minLength={8} required />
          </div>
          <div>
            <label htmlFor="acct-plan">Plan</label>
            <select name="plan" id="acct-plan" defaultValue="LIMITED">
              {PLANS.map((plan) => (
                <option key={plan} value={plan}>
                  {plan}
                </option>
              ))}
            </select>
          </div>
          <button type="submit">Add business</button>
        </form>
      </details>

      <section className="card" style={{ marginTop: '1rem' }}>
        <h2>Businesses</h2>
        {accounts.length === 0 ? (
          <div className="item-detail">No businesses yet — add one above.</div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: '0.6rem' }}>
              <thead>
                <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--line)' }}>
                  <th style={{ padding: '0.4rem' }}>Business</th>
                  <th style={{ padding: '0.4rem' }}>Email</th>
                  <th style={{ padding: '0.4rem' }}>Brands</th>
                  <th style={{ padding: '0.4rem' }}>Status</th>
                  <th style={{ padding: '0.4rem' }}>Plan</th>
                </tr>
              </thead>
              <tbody>
                {accounts.map((account) => {
                  const limits = PLAN_LIMITS[account.plan as keyof typeof PLAN_LIMITS];
                  return (
                    <tr key={account.id} style={{ borderBottom: '1px solid var(--line)' }}>
                      <td style={{ padding: '0.4rem' }}>{account.name}</td>
                      <td style={{ padding: '0.4rem' }}>{account.email}</td>
                      <td style={{ padding: '0.4rem' }}>
                        {account.brands.length}
                        {limits.maxBrands !== null ? ` / ${limits.maxBrands}` : ''}
                      </td>
                      <td style={{ padding: '0.4rem' }}>{account.subscriptionStatus}</td>
                      <td style={{ padding: '0.4rem' }}>
                        <form action={updateAccountPlan} style={{ display: 'flex', gap: '0.4rem' }}>
                          <input type="hidden" name="accountId" value={account.id} />
                          <select name="plan" defaultValue={account.plan}>
                            {PLANS.map((plan) => (
                              <option key={plan} value={plan}>
                                {plan}
                              </option>
                            ))}
                          </select>
                          <button type="submit" className="secondary">
                            Update
                          </button>
                        </form>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
