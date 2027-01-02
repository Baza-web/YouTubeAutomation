import type { Metadata } from 'next';
import { SignInPage } from '../../sign-in-page';
import { adminLogin } from './actions';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Owner sign-in · Baza Content Engine' };

export default async function AdminLoginPage({ searchParams }: { searchParams: Promise<{ error?: string; next?: string }> }) {
  const { error, next } = await searchParams;
  const toHome = next === 'home';
  return (
    <SignInPage
      action={adminLogin}
      title={toHome ? 'Owner sign-in' : 'Admin login'}
      lead={toHome ? 'Sign in with the owner email and password to open your brands.' : 'Platform admin only — not a brand or business login.'}
      error={error}
      after={toHome ? <p>Not the owner? <a href="/login">Sign in to your business</a>.</p> : undefined}
    >
      {toHome && <input type="hidden" name="next" value="home" />}
    </SignInPage>
  );
}
