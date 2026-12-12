import { adminLogin } from './actions';

export const dynamic = 'force-dynamic';

export default async function AdminLoginPage({ searchParams }: { searchParams: Promise<{ error?: string; next?: string }> }) {
  const { error, next } = await searchParams;
  const toHome = next === 'home';
  return (
    <div className="wrap" style={{ maxWidth: 420, marginTop: '4rem' }}>
      <header>
        <div className="eyebrow">Baza Content Engine</div>
        <h1>{toHome ? 'Owner sign-in' : 'Admin login'}</h1>
        <p>{toHome ? 'Sign in with the owner email and password to open your brands.' : 'Platform admin only — not a brand or business login.'}</p>
      </header>

      {error && <div className="error-banner">{error}</div>}

      <form action={adminLogin} className="card" style={{ display: 'flex', flexDirection: 'column', gap: '0.8rem' }}>
        {toHome && <input type="hidden" name="next" value="home" />}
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
    </div>
  );
}
