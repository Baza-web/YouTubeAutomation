import type { Metadata } from 'next';
import { readInvite } from '@baza/api';
import { EngineLogo } from '../logo';
import { SubmitButton } from '../ui';
import { join } from './actions';

export const dynamic = 'force-dynamic';
// The address holds a one-time link: never pass it on to another site, never list it.
export const metadata: Metadata = { title: 'Join · Baza Content Engine', referrer: 'no-referrer', robots: { index: false, follow: false } };

export default async function JoinPage({ searchParams }: { searchParams: Promise<{ token?: string; error?: string }> }) {
  const { token = '', error } = await searchParams;
  const invite = await readInvite(token);
  return (
    <main className="wrap small-page">
      <EngineLogo size={48} />
      <header>
        {invite && <div className="eyebrow">{invite.account.name}</div>}
        <h1>{invite ? `Hello ${invite.name}` : 'This link no longer works'}</h1>
        <p>
          {invite
            ? 'Choose a password and you are in.'
            : 'It was already used, replaced by a newer one, or is more than 7 days old. Ask whoever sent it for a new link.'}
        </p>
      </header>
      {error && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}
      {invite ? (
        <form action={join} className="card" style={{ display: 'flex', flexDirection: 'column', gap: '0.8rem' }}>
          <input type="hidden" name="token" value={token} />
          <div>
            <label htmlFor="join-email">You sign in with</label>
            <input type="email" id="join-email" value={invite.email} autoComplete="username" readOnly />
          </div>
          <div>
            <label htmlFor="join-password">Password (10 characters or more)</label>
            <input type="password" name="password" id="join-password" minLength={10} autoComplete="new-password" required autoFocus />
          </div>
          <div>
            <label htmlFor="join-confirm">Same password again</label>
            <input type="password" name="confirm" id="join-confirm" minLength={10} autoComplete="new-password" required />
          </div>
          <SubmitButton pendingLabel="One moment…">Save and open</SubmitButton>
        </form>
      ) : (
        <>
          <p>Already have a password?</p>
          <a className="button" href="/login">
            Log in
          </a>
        </>
      )}
    </main>
  );
}
