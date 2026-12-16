'use client';

import { useEffect } from 'react';

/**
 * Shown instead of the browser's bare "Application error" screen when a
 * part of a page fails to draw. Whatever the person just saved went to the
 * server before the page was redrawn, so it is safe; a reload shows the
 * page again.
 */
export default function PageError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error('[page error]', error);
  }, [error]);

  return (
    <main className="page-error" role="alert">
      <h1>This screen didn&apos;t load properly</h1>
      <p>Anything you just saved or approved has gone through. Reload to see the page again.</p>
      <div className="page-error-buttons">
        <button type="button" onClick={() => window.location.reload()}>
          Reload the page
        </button>
        <button type="button" className="secondary" onClick={() => reset()}>
          Try again without reloading
        </button>
      </div>
    </main>
  );
}
