import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { ONE_LOGIN_FAILED, finishOneLogin } from '@baza/api';
import { startOwnerSession } from '../../../lib/sign-in';

export const dynamic = 'force-dynamic';

/** The ERP sends the owner back here with a pass, good once and for a minute. */
export async function GET(request: Request) {
  const cookieStore = await cookies();
  const verifier = cookieStore.get('one_login')?.value;
  cookieStore.delete({ name: 'one_login', path: '/owner-sign-in' });
  const adminEmail = process.env.ADMIN_EMAIL;
  if (!adminEmail || !(await finishOneLogin(new URL(request.url).searchParams.get('code'), verifier))) {
    redirect(`/admin/login?error=${encodeURIComponent(ONE_LOGIN_FAILED)}`);
  }
  await startOwnerSession(adminEmail);
  redirect('/');
}
