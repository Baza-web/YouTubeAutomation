import { tenantLogin } from './actions';

export const dynamic = 'force-dynamic';

export default async function TenantLoginPage({ searchParams }: { searchParams: Promise<{ error?: string; notice?: string }> }) {
  const { error, notice } = await searchParams;
  return (
    <div className="wrap" style={{ maxWidth: 420, marginTop: '4rem' }}>
      <header>
        <div className="eyebrow">Baza Content Engine</div>
        <h1>Log in</h1>
        <p>Sign in to open your brands.</p>
      </header>

      {error && <div className="error-banner">{error}</div>}
      {notice && (
        <div className="notice-banner" role="status">
          {notice}
        </div>
      )}

      <form action={tenantLogin} className="card" style={{ display: 'flex', flexDirection: 'column', gap: '0.8rem' }}>
        <div>
          <label htmlFor="email">Email</label>
          <input type="email" name="email" id="email" required autoFocus />
        </div>
        <div>
          <label htmlFor="password">Password</label>
          <input type="password" name="password" id="password" required />
        </div>
        <button type="submit">Log in</button>
      </form>

      <p style={{ marginTop: '1rem' }}>Forgot your password? Ask the owner of your business for a new link.</p>
      <p>
        Owner of this site? <a href="/admin/login?next=home">Sign in here</a>.
      </p>
    </div>
  );
}
