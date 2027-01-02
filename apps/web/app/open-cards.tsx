'use client';

import { usePathname, useSearchParams } from 'next/navigation';
import { useEffect, useLayoutEffect } from 'react';

/**
 * Cards on the busy pages start closed. This keeps that comfortable:
 * a card the person opened stays open after a form on the page is saved
 * (the page is drawn again then), and a link to something inside a closed
 * card opens it. A fresh visit or a reload starts closed again, because the
 * open cards are only kept in memory. Only cards with an id are kept.
 */
const opened = new Map<string, Set<string>>();

const useBeforePaint = typeof window === 'undefined' ? useEffect : useLayoutEffect;

function show(hash: string) {
  let id = '';
  try {
    id = decodeURIComponent(hash.slice(1));
  } catch {
    return;
  }
  const target = id ? document.getElementById(id) : null;
  if (!target) return;
  for (let el: Element | null = target; el; el = el.parentElement) if (el instanceof HTMLDetailsElement) el.open = true;
  target.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  if (target instanceof HTMLDetailsElement) target.querySelector('summary')?.focus({ preventScroll: true });
}

/** `links={false}` on the brand page, where BrandTabController already follows links. */
export function OpenCards({ links = true }: { links?: boolean }) {
  const path = usePathname();
  const query = useSearchParams().toString();

  useBeforePaint(() => {
    for (const id of opened.get(path) ?? []) {
      const card = document.getElementById(id);
      if (card instanceof HTMLDetailsElement) card.open = true;
    }
  }, [path, query]);

  useEffect(() => {
    const toggled = (e: Event) => {
      const card = e.target;
      if (!(card instanceof HTMLDetailsElement) || !card.id || !card.isConnected) return;
      const ids = opened.get(path) ?? new Set<string>();
      if (card.open) ids.add(card.id);
      else ids.delete(card.id);
      opened.set(path, ids);
    };
    // "toggle" does not bubble, so listen on the way down.
    document.addEventListener('toggle', toggled, true);
    return () => document.removeEventListener('toggle', toggled, true);
  }, [path]);

  useEffect(() => {
    if (links) show(window.location.hash);
  }, [links, path, query]);

  useEffect(() => {
    if (!links) return;
    // The browser changes the address after the click, so wait for that.
    const click = (e: MouseEvent) => {
      const link = (e.target as Element).closest?.('a[href^="#"]');
      if (link) setTimeout(() => show(link.getAttribute('href')!), 0);
    };
    const moved = () => show(window.location.hash);
    document.addEventListener('click', click);
    window.addEventListener('hashchange', moved);
    return () => {
      document.removeEventListener('click', click);
      window.removeEventListener('hashchange', moved);
    };
  }, [links]);
  return null;
}
