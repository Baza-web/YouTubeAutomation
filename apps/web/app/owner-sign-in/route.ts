import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { ONE_LOGIN_FAILED, startOneLogin } from '@baza/api';

export const dynamic = 'force-dynamic';

/** "Sign in" in the ERP's menu leads here, and from here to the ERP for a pass (docs/one-login.md). */
export async function GET() {
  const start = startOneLogin();
  if (!start) redirect(`/admin/login?error=${encodeURIComponent(ONE_LOGIN_FAILED)}`);
  (await cookies()).set('one_login', start.verifier, { httpOnly: true, secure: true, sameSite: 'lax', path: '/owner-sign-in', maxAge: 120 });
  redirect(start.to);
}
