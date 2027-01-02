import type { Metadata } from 'next';
import { EngineLogo } from './logo';

export const metadata: Metadata = { title: 'Page not found · Baza Content Engine' };

/** Every address leads here when nothing is at it, for strangers and for people who are signed in: "/" sends each to their own front page. */
export default function NotFound() {
  return (
    <main className="wrap small-page">
      <EngineLogo size={48} />
      <header>
        <h1>We can&apos;t find that page</h1>
        <p>The link may be old or mistyped, or what it showed has been removed.</p>
      </header>
      <a className="button" href="/">
        Go to the front page
      </a>
    </main>
  );
}
