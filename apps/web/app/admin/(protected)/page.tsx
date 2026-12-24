import { accountErasureService, HOUSE_ACCOUNT_EMAIL, MAX_TASK_ATTEMPTS, prisma } from '@baza/api';
import { PLANS, PLAN_LIMITS } from '@baza/shared';
import { InviteForm } from '../../staff/invite-form';
import { openCompany } from '../open-company';
import { createAccount, deleteAccount, updateAccountPlan } from './actions';

export const dynamic = 'force-dynamic';
// Deleting a business also ends its sign-ins and removes its stored files.
export const maxDuration = 60;

const DAY_FORMAT = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

export default async function AdminPage({ searchParams }: { searchParams: Promise<{ error?: string; notice?: string }> }) {
  const { error, notice } = await searchParams;
  const erasures = await accountErasureService.overview();
  const accounts = await prisma.account.findMany({
    orderBy: { createdAt: 'asc' },
    include: { brands: { select: { id: true } }, _count: { select: { staff: true } } },
  });
  // The owner's own account holds the site's own brands and is never offered for deletion.
  const deletable = accounts.filter((account) => account.email !== HOUSE_ACCOUNT_EMAIL);

  return (
    <>
      {error && <div className="error-banner">{error}</div>}
      {notice && (
        <div className="notice-banner" role="status">
          {notice}
        </div>
      )}

      <details className="card" style={{ marginTop: '1rem' }}>
        <summary>Add a business ({accounts.length} so far)</summary>
        <InviteForm action={createAccount} button="Add business" className="form-row admin-add">
          <div style={{ flex: 1, minWidth: 180 }}>
            <label htmlFor="acct-name">Business name</label>
            <input type="text" name="name" id="acct-name" placeholder="e.g. Acme Media Co" maxLength={80} required />
          </div>
          <div style={{ flex: 1, minWidth: 180 }}>
            <label htmlFor="acct-owner">Its owner&apos;s name (can be added later)</label>
            <input type="text" name="ownerName" id="acct-owner" maxLength={80} autoComplete="off" />
          </div>
          <div style={{ flex: 1, minWidth: 180 }}>
            <label htmlFor="acct-email">Its owner&apos;s email</label>
            <input type="email" name="ownerEmail" id="acct-email" autoComplete="off" />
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
        </InviteForm>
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
                  <th style={{ padding: '0.4rem' }}>Open</th>
                  <th style={{ padding: '0.4rem' }}>Staff</th>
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
                      <td style={{ padding: '0.4rem' }}>
                        <form action={openCompany}>
                          <input type="hidden" name="accountId" value={account.id} />
                          <button type="submit" className="secondary">
                            Open
                          </button>
                        </form>
                      </td>
                      <td style={{ padding: '0.4rem' }}>{account._count.staff}</td>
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

      <section className="card" style={{ marginTop: '1rem' }}>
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

      <details className="card admin-delete" style={{ marginTop: '1rem' }}>
        <summary>Delete a business</summary>
        {deletable.length === 0 ? (
          <p className="section-hint">There is no customer business to delete. Your own account cannot be deleted.</p>
        ) : (
          <form action={deleteAccount}>
            <p className="section-hint">
              For a customer who asks to have their account deleted. This removes the business, all its brands and
              everything in them, for good. Nothing in their Google Drive is touched, and posts already published stay on
              their social accounts.
            </p>
            <div>
              <label htmlFor="delete-account">Business</label>
              <select name="accountId" id="delete-account" required defaultValue="">
                <option value="" disabled>
                  Choose a business
                </option>
                {deletable.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.name} ({account.brands.length} brand{account.brands.length === 1 ? '' : 's'})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="delete-confirm-name">Type the business name to confirm</label>
              <input type="text" name="confirmName" id="delete-confirm-name" autoComplete="off" required />
            </div>
            <button type="submit" className="danger">
              Delete business for good
            </button>
          </form>
        )}
      </details>

      <section className="card" style={{ marginTop: '1rem' }}>
        <h2>Deleted so far</h2>
        <p className="section-hint">
          A note is kept that something was deleted, with no name in it. Sign-ins, stored files and the plan are removed
          straight away where possible, and the rest within the hour.
          {erasures.openTasks > 0 && ` ${erasures.openTasks} clean-up step${erasures.openTasks === 1 ? ' is' : 's are'} still waiting.`}
        </p>
        {erasures.stuckTasks > 0 && (
          <div className="error-banner" style={{ marginTop: '0.6rem' }}>
            {erasures.stuckTasks} clean-up step{erasures.stuckTasks === 1 ? ' has' : 's have'} failed {MAX_TASK_ATTEMPTS} times and
            stopped retrying. The data in this site is gone, but something outside it (a sign-in, a stored file or a plan)
            needs a look.
          </div>
        )}
        {erasures.recent.length === 0 ? (
          <div className="item-detail">Nothing has been deleted yet.</div>
        ) : (
          <ul className="admin-erasures">
            {erasures.recent.map((erasure) => (
              <li key={erasure.id}>
                <strong>{DAY_FORMAT.format(erasure.erasedAt)}</strong>
                <span>
                  {erasure.scope === 'ACCOUNT' ? 'A business' : 'One brand'}, deleted by{' '}
                  {erasure.requestedBy === 'OWNER' ? 'you' : 'the business itself'}
                </span>
                <span>
                  {erasure.brandCount} brand{erasure.brandCount === 1 ? '' : 's'}, {erasure.itemCount} video
                  {erasure.itemCount === 1 ? '' : 's'}
                </span>
                <span className={erasure._count.tasks === 0 ? 'is-done' : 'is-waiting'}>
                  {erasure._count.tasks === 0
                    ? 'Clean-up done'
                    : `${erasure._count.tasks} clean-up step${erasure._count.tasks === 1 ? '' : 's'} waiting`}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
