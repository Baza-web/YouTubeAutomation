import type { Metadata } from 'next';
import { isResetTokenValid } from '../../../lib/owner-login';
import { EngineLogo } from '../../logo';
import { resetOwnerPassword } from './actions';

export const dynamic = 'force-dynamic';

// The link carries a one-time token: never pass it on to another site.
export const metadata: Metadata = { title: 'Reset owner password', referrer: 'no-referrer', robots: { index: false, follow: false } };

export default async function OwnerResetPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string; error?: string; expired?: string }>;
}) {
  const { token = '', error, expired } = await searchParams;
  const valid = !expired && token ? await isResetTokenValid(token) : false;

  return (
    <main className="wrap small-page">
      <EngineLogo size={48} />
      <header>
        <h1>{valid ? 'New owner password' : 'This link no longer works'}</h1>
        <p>{valid ? 'Choose a new password for the owner sign-in. This link works once.' : 'It has expired or has already been used. Ask for a new one.'}</p>
      </header>

      {valid ? (
        <>
          {error && <div className="error-banner" role="alert">{error}</div>}
          <form action={resetOwnerPassword} className="card" style={{ display: 'flex', flexDirection: 'column', gap: '0.8rem' }}>
            <input type="hidden" name="token" value={token} />
            <div>
              <label htmlFor="password">New password</label>
              <input type="password" name="password" id="password" minLength={10} maxLength={200} autoComplete="new-password" required autoFocus />
            </div>
            <div>
              <label htmlFor="confirm">Type it again</label>
              <input type="password" name="confirm" id="confirm" minLength={10} maxLength={200} autoComplete="new-password" required />
            </div>
            <p style={{ margin: 0, fontSize: '0.85rem', opacity: 0.8 }}>At least 10 characters. You will be signed in straight away.</p>
            <button type="submit">Save new password</button>
          </form>
        </>
      ) : (
        <a className="button" href="/admin/login?next=home">
          Go to the owner sign-in
        </a>
      )}
    </main>
  );
}
