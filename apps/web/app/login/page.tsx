import type { Metadata } from 'next';
import { SignInPage } from '../sign-in-page';
import { tenantLogin } from './actions';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Log in · Baza Content Engine' };

export default async function TenantLoginPage({ searchParams }: { searchParams: Promise<{ error?: string; notice?: string }> }) {
  const { error, notice } = await searchParams;
  return (
    <SignInPage
      action={tenantLogin}
      title="Log in"
      lead="Sign in to open your brands."
      error={error}
      notice={notice}
      after={
        <>
          <p>Forgot your password? Ask the owner of your business for a new link.</p>
          <p>
            Owner of this site? <a href="/admin/login?next=home">Sign in here</a>.
          </p>
        </>
      }
    />
  );
}
