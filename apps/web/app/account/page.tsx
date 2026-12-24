import { redirect } from 'next/navigation';
import { HOUSE_ACCOUNT_EMAIL, ROLE_LABEL, prisma } from '@baza/api';
import { requirePermission, viewerCan } from '../../lib/account-context';
import { Icon } from '../icons';
import { SubmitButton } from '../ui';
import { deleteOwnAccount } from './actions';
import { TelegramSection } from './telegram-section';

export const dynamic = 'force-dynamic';
// Deleting an account also ends its sign-ins and removes its stored files.
export const maxDuration = 60;

export const metadata = { title: 'Account — Baza Content Engine' };

export default async function AccountPage({ searchParams }: { searchParams: Promise<{ error?: string; telegram?: string }> }) {
  const { error, telegram } = await searchParams;
  const viewer = await requirePermission('view');
  const { accountId } = viewer;
  const owns = viewerCan(viewer, 'own');

  const account = await prisma.account.findUnique({
    where: { id: accountId },
    select: { name: true, email: true, plan: true, createdAt: true, _count: { select: { brands: true } } },
  });
  if (!account) redirect('/login');

  // The owner's own account holds the site's own brands and can never be
  // deleted — neither from the owner sign-in nor by signing in as it.
  const canDelete = owns && viewer.kind !== 'PLATFORM' && account.email !== HOUSE_ACCOUNT_EMAIL;

  return (
    <div className="wrap account-page">
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: '0.8rem' }}>
        <div>
          <div className="eyebrow">Baza Content Engine</div>
          <h1>Account</h1>
          <p>{account.name}</p>
        </div>
        <a className="pill" href="/">
          ← Back to brands
        </a>
      </header>

      {error && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}

      <section className="card">
        <h2>Your details</h2>
        <dl className="account-facts">
          <div>
            <dt>Business</dt>
            <dd>{account.name}</dd>
          </div>
          <div>
            <dt>Signed in as</dt>
            <dd>
              {viewer.name ?? (viewer.kind === 'PLATFORM' ? 'Platform owner' : account.email)} · {ROLE_LABEL[viewer.role].name}
            </dd>
          </div>
          <div>
            <dt>Plan</dt>
            <dd>
              {account.plan}
              {owns && viewer.kind !== 'PLATFORM' && (
                <>
                  {' '}
                  · <a href="/billing">Billing</a>
                </>
              )}
            </dd>
          </div>
          <div>
            <dt>Brands</dt>
            <dd>{account._count.brands}</dd>
          </div>
        </dl>
      </section>

      {owns && <TelegramSection accountId={accountId} result={telegram} />}

      {owns && (
      <section className="card account-delete" id="delete" style={{ marginTop: '1rem' }}>
        <h2>Delete account</h2>

        {canDelete ? (
          <>
            <p className="section-hint">This removes your account and everything in it, for good. It cannot be undone.</p>

            <div className="account-lists">
              <div>
                <h3>What is deleted</h3>
                <ul>
                  <li>Your sign-in and your business details</li>
                  <li>
                    {account._count.brands === 1
                      ? 'Your brand, with its videos, captions and schedule kept on this site'
                      : `All ${account._count.brands} of your brands, with their videos, captions and schedules kept on this site`}
                  </li>
                  <li>Posts waiting to go out. They will not be published</li>
                  <li>The connections to your social, Drive and ad accounts. You are signed out of them here</li>
                  <li>Your advert data, leads and music</li>
                  <li>Your plan. It is cancelled</li>
                </ul>
              </div>
              <div>
                <h3>What is not touched</h3>
                <ul>
                  <li>Anything in your Google Drive. Your files stay exactly as they are</li>
                  <li>Posts already published. They stay on your social accounts until you remove them there</li>
                  <li>Adverts already on Meta. Manage them in Meta</li>
                </ul>
              </div>
            </div>

            <form action={deleteOwnAccount} className="account-delete-form">
              <div>
                <label htmlFor="delete-password">Your password</label>
                <input type="password" name="password" id="delete-password" autoComplete="current-password" required />
              </div>
              <div>
                <label htmlFor="delete-name">Type your business name to confirm: {account.name}</label>
                <input type="text" name="confirmName" id="delete-name" placeholder={account.name} autoComplete="off" required />
              </div>
              <SubmitButton className="danger" pendingLabel="Deleting…">
                <Icon name="trash" size={16} /> Delete my account for good
              </SubmitButton>
            </form>
          </>
        ) : (
          <p className="section-hint">
            {viewer.kind === 'PLATFORM' ? (
              <>
                Your own business cannot be deleted. To remove a customer&apos;s business, use <a href="/admin">Admin</a>.
              </>
            ) : (
              'This business cannot be deleted from here.'
            )}
          </p>
        )}
      </section>
      )}
    </div>
  );
}
