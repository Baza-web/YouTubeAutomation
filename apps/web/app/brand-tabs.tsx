'use client';

import { useEffect, useLayoutEffect, useSyncExternalStore } from 'react';
import { Icon, type IconName } from './icons';

export interface BrandTab {
  id: string;
  label: string;
  icon: IconName;
  /** How many things are in this tab — shown as a small number. */
  count?: number;
  /** Something in this tab needs the owner. */
  alert?: boolean;
}

const ROOT = '.tabs-root';
const TAB_EVENT = 'baza:tab';
const NAV_EVENT = 'baza:nav';

/**
 * The tab last shown on each brand page, kept for as long as this page
 * load lives. Saving a form re-renders the page from the server and the
 * address comes back without its "#section", so without this every save
 * would drop the owner back on Review. A fresh visit or a reload starts
 * clean, because this is only memory.
 */
const remembered = new Map<string, string>();

const useBeforePaint = typeof window === 'undefined' ? useEffect : useLayoutEffect;

function activeTab(): string {
  return document.querySelector<HTMLElement>(ROOT)?.dataset.tab ?? '';
}

function subscribe(onChange: () => void) {
  window.addEventListener(TAB_EVENT, onChange);
  return () => window.removeEventListener(TAB_EVENT, onChange);
}

/**
 * The brand page is one page cut into tabs, and the address-bar hash is
 * what chooses the tab: "#review" is the Review tab, and "#item-abc" or
 * "#timing" open whichever tab holds that element (and any fold around
 * it) and bring it into view. Every link and every redirect on the site
 * that already pointed at a section therefore still lands on it.
 *
 * Mounted once. The tabs themselves are plain links (BrandTabLinks).
 */
export function BrandTabController() {
  // Back on the tab the owner was on, before the first paint after a save.
  useBeforePaint(() => {
    const root = document.querySelector<HTMLElement>(ROOT);
    const tab = remembered.get(window.location.pathname);
    if (!root || !tab || window.location.hash.length > 1 || root.dataset.tab === tab) return;
    if (!root.querySelector(`[data-panel="${tab}"]`)) return;
    root.dataset.tab = tab;
    window.dispatchEvent(new Event(TAB_EVENT));
  }, []);

  useEffect(() => {
    const remember = () => {
      const tab = activeTab();
      if (tab) remembered.set(window.location.pathname, tab);
    };
    remember();
    window.addEventListener(TAB_EVENT, remember);

    const show = (jump: boolean) => {
      const root = document.querySelector<HTMLElement>(ROOT);
      if (!root) return;
      let id = '';
      try {
        id = decodeURIComponent(window.location.hash.slice(1));
      } catch {
        return;
      }
      if (!id) return;
      const target = document.getElementById(id);
      const panel = target?.closest<HTMLElement>('[data-panel]');
      if (!target || !panel || !root.contains(panel)) return;

      const name = panel.dataset.panel ?? '';
      const previous = root.dataset.tab;
      if (previous !== name) {
        root.dataset.tab = name;
        window.dispatchEvent(new Event(TAB_EVENT));
      }
      for (let node: HTMLElement | null = target; node && node !== panel; node = node.parentElement) {
        if (node instanceof HTMLDetailsElement) node.open = true;
      }
      if (!jump) return;
      requestAnimationFrame(() => {
        if (target !== panel) {
          target.scrollIntoView({ block: 'start' });
        } else if (previous !== name && panel.getBoundingClientRect().top < 0) {
          // Switching tabs while scrolled deep into the last one: start the new one at its top.
          panel.scrollIntoView({ block: 'start' });
        }
      });
    };

    // A redirect after a form is a history push, which fires no event of its own.
    const history = window.history;
    const push = history.pushState;
    const replace = history.replaceState;
    const announce = () => queueMicrotask(() => window.dispatchEvent(new Event(NAV_EVENT)));
    history.pushState = function (...args) {
      push.apply(this, args);
      announce();
    };
    history.replaceState = function (...args) {
      replace.apply(this, args);
      announce();
    };

    let last = window.location.href;
    const onNav = () => {
      if (window.location.href === last) return;
      last = window.location.href;
      // The new page's content arrives a moment after the address changes.
      show(true);
      setTimeout(() => show(true), 350);
    };
    const onHash = () => {
      last = window.location.href;
      show(true);
    };
    window.addEventListener('hashchange', onHash);
    window.addEventListener('popstate', onHash);
    window.addEventListener(NAV_EVENT, onNav);
    show(true);

    return () => {
      window.removeEventListener(TAB_EVENT, remember);
      history.pushState = push;
      history.replaceState = replace;
      window.removeEventListener('hashchange', onHash);
      window.removeEventListener('popstate', onHash);
      window.removeEventListener(NAV_EVENT, onNav);
    };
  }, []);
  return null;
}

/** The tab links. Rendered twice — in the top bar, and as the thumb bar at the bottom of a phone. */
export function BrandTabLinks({ tabs, initial, variant }: { tabs: BrandTab[]; initial: string; variant: 'top' | 'bottom' }) {
  const active = useSyncExternalStore(subscribe, activeTab, () => initial) || initial;
  return (
    <>
      {tabs.map((tab) => (
        <a key={tab.id} href={`#${tab.id}`} className="tab-link" aria-current={active === tab.id ? 'page' : undefined}>
          {variant === 'bottom' && (
            <span className="tab-icon">
              <Icon name={tab.icon} size={21} />
              {tab.count != null && tab.count > 0 && <span className="site-count">{tab.count}</span>}
              {tab.alert && !tab.count && <span className="tab-dot" />}
            </span>
          )}
          {variant === 'top' && <Icon name={tab.icon} size={15} />}
          <span className="tab-label">{tab.label}</span>
          {variant === 'top' && tab.count != null && tab.count > 0 && <span className="site-count">{tab.count}</span>}
          {variant === 'top' && tab.alert && !tab.count && <span className="tab-dot" />}
          {tab.alert && <span className="sr-only"> — needs attention</span>}
        </a>
      ))}
    </>
  );
}
