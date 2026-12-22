'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from './icons';

/**
 * The owner's bell: one line per scheduled video that went out (written by
 * the post alert agent after each post). Asks /api/notifications, which
 * answers only the owner — for anyone else this draws nothing at all.
 */

interface BellItem {
  id: string;
  kind: string;
  title: string;
  body: string;
  url: string | null;
  brandSlug: string | null;
  createdAt: string;
  read: boolean;
}

const REFRESH_MS = 60_000;

function when(iso: string): string {
  const date = new Date(iso);
  const minutes = Math.round((Date.now() - date.getTime()) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const today = new Date();
  const yesterday = new Date(Date.now() - 86_400_000);
  if (date.toDateString() === today.toDateString()) return `Today ${time}`;
  if (date.toDateString() === yesterday.toDateString()) return `Yesterday ${time}`;
  return `${date.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${time}`;
}

export function NotificationBell() {
  const [allowed, setAllowed] = useState(false);
  const [items, setItems] = useState<BellItem[]>([]);
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch('/api/notifications', { cache: 'no-store' });
      if (!response.ok) {
        setAllowed(false);
        return;
      }
      const data = (await response.json()) as { unread: number; items: BellItem[] };
      setAllowed(true);
      setItems(data.items);
      setUnread(data.unread);
    } catch {
      // Offline for a moment: keep what is shown, try again on the next tick.
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, REFRESH_MS);
    const onShow = () => {
      if (document.visibilityState === 'visible') void load();
    };
    document.addEventListener('visibilitychange', onShow);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onShow);
    };
  }, [load]);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent | TouchEvent) => {
      if (box.current && !box.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('touchstart', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('touchstart', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (!allowed) return null;

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next && unread > 0) {
      // Seen: the count goes, the new ones stay highlighted while the list is open.
      setUnread(0);
      void fetch('/api/notifications', { method: 'POST' }).catch(() => undefined);
    }
    if (!next) setItems((list) => list.map((item) => ({ ...item, read: true })));
  };

  return (
    <div className="site-bell" ref={box}>
      <button
        type="button"
        className="bell-button"
        onClick={toggle}
        aria-expanded={open}
        aria-haspopup="true"
        aria-label={unread > 0 ? `Post alerts, ${unread} new` : 'Post alerts'}
      >
        <Icon name="bell" size={19} />
        {unread > 0 && <span className="bell-count">{unread > 99 ? '99+' : unread}</span>}
      </button>
      {open && (
        <div className="bell-panel" role="dialog" aria-label="Post alerts">
          <div className="bell-head">
            <strong>Post alerts</strong>
            <span>
              Each post, as soon as it is live · <a href="/account#telegram">Get these on Telegram</a>
            </span>
          </div>
          {items.length === 0 ? (
            <p className="bell-empty">Nothing yet. When a post goes live, it shows up here.</p>
          ) : (
            <ul className="bell-list">
              {items.map((item) => (
                <li key={item.id} className={item.read ? 'bell-item' : 'bell-item is-new'}>
                  <span className={item.kind === 'POSTED' ? 'bell-dot is-good' : 'bell-dot is-warn'} aria-hidden="true">
                    <Icon name={item.kind === 'POSTED' ? 'check' : 'alert'} size={13} />
                  </span>
                  <div className="bell-text">
                    <div className="bell-title">{item.title}</div>
                    <div className="bell-body">{item.body}</div>
                    <div className="bell-meta">
                      <span>{when(item.createdAt)}</span>
                      {item.url && (
                        <a href={item.url} target="_blank" rel="noopener noreferrer">
                          Open post
                        </a>
                      )}
                      {item.brandSlug && <a href={`/brands/${item.brandSlug}`}>Open brand</a>}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
