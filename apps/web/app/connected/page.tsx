import { Icon } from '../icons';

export const metadata = { title: 'Sign-in finished — Baza Content Engine' };

const NAMES: Record<string, string> = {
  YOUTUBE: 'YouTube',
  INSTAGRAM: 'Instagram',
  FACEBOOK: 'Facebook',
  TIKTOK: 'TikTok',
  GOOGLE_DRIVE: 'Google Drive',
};

/**
 * Where a sign-in lands when it was finished in a browser that is not
 * signed in to the brand's business — another device, or a sign-in link
 * that was sent to someone else. Shows nothing about any brand.
 */
export default async function ConnectedPage({ searchParams }: { searchParams: Promise<{ platform?: string }> }) {
  const { platform } = await searchParams;
  const name = (platform && NAMES[platform]) || 'The account';
  return (
    <main className="connected-page">
      <section className="card">
        <h1>
          <Icon name="check" /> Sign-in finished
        </h1>
        <p>
          {name} sign-in is complete. You can close this page. In Baza Content Engine, open the brand and look at
          Connected accounts — it updates by itself the next time the page is opened.
        </p>
      </section>
    </main>
  );
}
