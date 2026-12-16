'use client';

import { useEffect, useRef, useState } from 'react';
import 'zuck.js/css';

export interface StoryClip {
  id: string;
  /** The video file. */
  src: string;
  /** Where "open" takes you — the video's own card on this page. */
  href: string;
  title: string;
  /** Unix seconds. */
  time: number;
}

export interface StoryGroup {
  id: string;
  name: string;
  /** Picture in the bubble. */
  photo: string;
  clips: StoryClip[];
}

type ZuckFunction = (element: HTMLElement, options: Record<string, unknown>) => unknown;

/**
 * The viewer itself: the library's own minified build, served from this
 * site (public/vendor) and loaded only when a page shows a Quick look row.
 * The copy on npm's main entry is a development build, so it is not bundled.
 */
let zuckLoading: Promise<ZuckFunction | null> | null = null;
function loadZuck(): Promise<ZuckFunction | null> {
  const ready = () => (window as unknown as { Zuck?: ZuckFunction }).Zuck ?? null;
  if (ready()) return Promise.resolve(ready());
  zuckLoading ??= new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = '/vendor/zuck-2.1.1.min.js';
    script.async = true;
    script.onload = () => resolve(ready());
    script.onerror = () => {
      zuckLoading = null;
      resolve(null);
    };
    document.head.appendChild(script);
  });
  return zuckLoading;
}

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char);

/**
 * "Quick look": the brand's videos as Stories — tap a bubble and watch
 * them full-screen, one after another, the way they will look on a
 * phone. It only plays them. Approving, scheduling and everything else
 * stays on each video's card, which the button in the viewer opens.
 *
 * The viewer is zuck.js (MIT). It builds its markup from strings, so
 * every piece of text handed to it is escaped first and only http(s)
 * video addresses are passed on.
 */
export function StoriesRow({ id, groups }: { id: string; groups: StoryGroup[] }) {
  const host = useRef<HTMLDivElement>(null);
  // Once the viewer has drawn its own bubbles, React's stand-in bubbles go.
  const [drawn, setDrawn] = useState(false);
  const signature = JSON.stringify(groups.map((group) => [group.id, group.clips.map((clip) => clip.id)]));

  useEffect(() => {
    const element = host.current;
    if (!element || groups.length === 0) return;
    let closed = false;

    const stories = groups
      .map((group) => ({
        id: group.id.replace(/[^a-z0-9-]/gi, ''),
        photo: group.photo,
        name: escapeHtml(group.name),
        time: Math.max(...group.clips.map((clip) => clip.time)),
        items: group.clips.flatMap((clip) => {
          let src: string;
          try {
            const url = new URL(clip.src);
            if (url.protocol !== 'https:' && url.protocol !== 'http:') return [];
            src = url.toString().replace(/"/g, '%22');
          } catch {
            return [];
          }
          return [
            {
              id: clip.id.replace(/[^a-z0-9-]/gi, ''),
              type: 'video' as const,
              length: 0,
              src,
              preview: '',
              link: `#${clip.href.replace(/[^a-z0-9-]/gi, '')}`,
              linkText: `${escapeHtml(clip.title.length > 44 ? `${clip.title.slice(0, 43)}…` : clip.title)} — open`,
              time: clip.time,
            },
          ];
        }),
      }))
      .filter((story) => story.items.length > 0);
    if (stories.length === 0) return;

    void loadZuck().then((Zuck) => {
      if (closed || !Zuck) return;
      element.innerHTML = '';
      Zuck(element, {
        skin: 'baza',
        avatars: true,
        list: false,
        backButton: true,
        backNative: false,
        previousTap: true,
        autoFullScreen: false,
        openEffect: true,
        cubeEffect: false,
        paginationArrows: false,
        localStorage: true,
        stories,
      });
      setDrawn(true);
    });

    // "Open" in the viewer: close it and go to that video's card, in this tab.
    const onClick = (event: MouseEvent) => {
      const link = (event.target as HTMLElement | null)?.closest?.<HTMLAnchorElement>('#zuck-modal a.tip.link');
      if (!link) return;
      event.preventDefault();
      event.stopPropagation();
      const hash = link.getAttribute('href') ?? '';
      const modal = document.querySelector('#zuck-modal') as (HTMLElement & { modal?: { close: () => void } }) | null;
      modal?.modal?.close();
      if (hash.startsWith('#')) {
        if (window.location.hash === hash) window.dispatchEvent(new HashChangeEvent('hashchange'));
        else window.location.hash = hash;
      }
    };
    document.addEventListener('click', onClick, true);

    return () => {
      closed = true;
      document.removeEventListener('click', onClick, true);
      document.querySelector('#zuck-modal')?.remove();
      element.innerHTML = '';
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);

  if (groups.length === 0) return null;
  // The viewer library writes its own markup into the host box and wipes
  // whatever was there. React must therefore never own anything inside
  // that box: when a bubble appears or goes (approving a video adds
  // "Scheduled"), React would try to insert it next to bubbles the library
  // already removed, and the whole page crashed ("insertBefore … not a
  // child of this node"). So the host stays empty as far as React knows,
  // and the stand-in bubbles shown before the viewer loads live in a box of
  // their own beside it.
  return (
    <section className="quick-look" aria-label="Quick look — watch this brand's videos like Stories">
      <div className="quick-look-label">Quick look</div>
      <div id={id} ref={host} className="stories carousel baza" hidden={!drawn} />
      {!drawn && (
        <div className="stories carousel baza" aria-hidden="true">
          {groups.map((group) => (
            <div className="story" key={group.id}>
              <span className="item-link">
                <span className="item-preview">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={group.photo} alt="" />
                </span>
                <span className="info">
                  <strong className="name">{group.name}</strong>
                </span>
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
