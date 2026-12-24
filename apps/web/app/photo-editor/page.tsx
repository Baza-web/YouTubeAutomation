import { requirePermission } from '../../lib/account-context';
import { MainNav } from '../main-nav';
import { EditorModes } from './editor-modes';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Photo editor · Baza' };

/**
 * A free photo editor for anyone signed in to the site — an extra, separate
 * from the video engine. All editing happens in the visitor's browser
 * (editor-modes.tsx and the three editors it opens); this page only checks the sign-in and draws the bar.
 */
export default async function PhotoEditorPage() {
  await requirePermission('view');

  return (
    <div className="wrap">
      <MainNav />

      <header className="hero">
        <div className="hero-copy">
          <div className="eyebrow">Free extra</div>
          <h1>
            Photo editor<span className="hero-dot">.</span>
          </h1>
          <p>Made for jewellery photos: true metal colour, sparkle and clean white backgrounds, one-press shop-ready shots, plus product pictures with labels and a full layered editor. Free, and your photos never leave this device.</p>
        </div>
      </header>

      <EditorModes />
    </div>
  );
}
