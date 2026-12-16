'use client';

import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { reorderBrands } from './actions';

export interface SortableBrand {
  id: string;
  name: string;
  card: ReactNode;
}

type Status = { kind: 'idle' } | { kind: 'saving' } | { kind: 'saved' } | { kind: 'failed'; message: string };

interface Drag {
  id: string;
  pointerId: number;
  /** Where the finger is, on screen. */
  x: number;
  y: number;
  /** Where on the card the finger took hold. */
  grabX: number;
  grabY: number;
  startOrder: string[];
}

/**
 * One dashboard column of brand cards that the owner can put in their own
 * order: hold the grip on a card and drag it up or down (finger or mouse),
 * or focus the grip and use the arrow keys. The new order is saved for
 * this business as soon as the card is let go.
 */
export function SortableBrandGrid({ brands }: { brands: SortableBrand[] }) {
  const [order, setOrder] = useState(() => brands.map((brand) => brand.id));
  const [dragId, setDragId] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const grid = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const before = useRef<Map<string, DOMRect> | null>(null);
  const scroller = useRef<number | null>(null);
  const latest = useRef(order);
  latest.current = order;

  // A fresh list from the server (a brand added, renamed or deleted) wins.
  const incoming = brands.map((brand) => brand.id).join(',');
  const [seen, setSeen] = useState(incoming);
  if (incoming !== seen) {
    setSeen(incoming);
    setOrder(brands.map((brand) => brand.id));
  }

  const byId = new Map(brands.map((brand) => [brand.id, brand]));
  const cardOf = (id: string) => grid.current?.querySelector<HTMLElement>(`[data-sort-id="${CSS.escape(id)}"]`) ?? null;

  /** Where a card sits in the list, on screen, ignoring any slide it is in the middle of. */
  const home = (element: HTMLElement) => {
    const box = grid.current!.getBoundingClientRect();
    const left = box.left + element.offsetLeft;
    const top = box.top + element.offsetTop;
    return { left, top, cx: left + element.offsetWidth / 2, cy: top + element.offsetHeight / 2 };
  };

  /** Keeps the held card under the finger, wherever the list has moved it to. */
  const follow = () => {
    const current = drag.current;
    const element = current && cardOf(current.id);
    if (!current || !element || !grid.current) return;
    const spot = home(element);
    const x = current.x - current.grabX - spot.left;
    const y = current.y - current.grabY - spot.top;
    element.style.transform = `translate(${x}px, ${y}px)`;
  };

  // The other cards glide to their new places instead of jumping (FLIP).
  useLayoutEffect(() => {
    const old = before.current;
    before.current = null;
    if (old) {
      for (const id of order) {
        if (id === drag.current?.id) continue;
        const element = cardOf(id);
        const was = old.get(id);
        if (!element || !was) continue;
        const now = element.getBoundingClientRect();
        const dx = was.left - now.left;
        const dy = was.top - now.top;
        if (!dx && !dy) continue;
        element.style.transition = 'none';
        element.style.transform = `translate(${dx}px, ${dy}px)`;
        requestAnimationFrame(() => {
          element.style.transition = 'transform 180ms ease';
          element.style.transform = '';
        });
      }
    }
    follow();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order]);

  const remember = () => {
    const rects = new Map<string, DOMRect>();
    for (const id of latest.current) {
      const element = cardOf(id);
      if (element) rects.set(id, element.getBoundingClientRect());
    }
    before.current = rects;
  };

  const save = async (next: string[], previous: string[]) => {
    if (next.join(',') === previous.join(',')) return;
    setStatus({ kind: 'saving' });
    try {
      const result = await reorderBrands(next);
      if (result.ok) {
        setStatus({ kind: 'saved' });
        setTimeout(() => setStatus((now) => (now.kind === 'saved' ? { kind: 'idle' } : now)), 2000);
      } else {
        setOrder(previous);
        setStatus({ kind: 'failed', message: result.error });
      }
    } catch {
      setOrder(previous);
      setStatus({ kind: 'failed', message: 'The new order could not be saved. Check the connection and try again.' });
    }
  };

  /** Where the held card belongs now: the slot of the card under the finger. */
  const place = () => {
    const current = drag.current;
    if (!current || !grid.current) return;
    let target = -1;
    let best = Infinity;
    const order = latest.current;
    order.forEach((id, index) => {
      const element = cardOf(id);
      if (!element) return;
      const { cx, cy } = home(element);
      const distance = Math.hypot(current.x - cx, current.y - cy);
      if (distance < best) {
        best = distance;
        target = index;
      }
    });
    const from = order.indexOf(current.id);
    if (target < 0 || target === from) return;
    remember();
    const next = [...order];
    next.splice(from, 1);
    next.splice(target, 0, current.id);
    latest.current = next;
    setOrder(next);
  };

  // Near the top or bottom of the screen the page scrolls by itself, so a card can travel the whole list.
  const autoScroll = () => {
    if (scroller.current !== null) return;
    const step = () => {
      const current = drag.current;
      if (!current) {
        scroller.current = null;
        return;
      }
      const edge = 90;
      const speed =
        current.y < edge ? -Math.ceil((edge - current.y) / 6) : current.y > window.innerHeight - edge ? Math.ceil((current.y - (window.innerHeight - edge)) / 6) : 0;
      if (speed) {
        window.scrollBy(0, speed);
        follow();
        place();
      }
      scroller.current = requestAnimationFrame(step);
    };
    scroller.current = requestAnimationFrame(step);
  };

  const finish = (cancelled: boolean) => {
    const current = drag.current;
    if (!current) return;
    drag.current = null;
    if (scroller.current !== null) cancelAnimationFrame(scroller.current);
    scroller.current = null;
    const element = cardOf(current.id);
    if (element) {
      element.style.transition = 'transform 160ms ease';
      element.style.transform = '';
    }
    setDragId(null);
    if (cancelled) {
      remember();
      setOrder(current.startOrder);
      return;
    }
    void save(latest.current, current.startOrder);
  };

  // Moving cards around in the page drops the browser's hold on the grip,
  // so the finger is followed through the whole window instead.
  const unlisten = useRef<(() => void) | null>(null);

  const onPointerDown = (id: string) => (event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || drag.current) return;
    const element = cardOf(id);
    if (!element) return;
    event.preventDefault();
    const rect = element.getBoundingClientRect();
    element.style.transition = 'none';
    drag.current = {
      id,
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      grabX: event.clientX - rect.left,
      grabY: event.clientY - rect.top,
      startOrder: order,
    };
    const move = (moved: PointerEvent) => {
      const current = drag.current;
      if (!current || moved.pointerId !== current.pointerId) return;
      moved.preventDefault();
      current.x = moved.clientX;
      current.y = moved.clientY;
      follow();
      place();
    };
    const end = (cancelled: boolean) => (ended: PointerEvent) => {
      if (drag.current?.pointerId !== ended.pointerId) return;
      unlisten.current?.();
      finish(cancelled);
    };
    const up = end(false);
    const cancel = end(true);
    // A finger on the grip must not scroll the page while it drags.
    const holdStill = (touch: TouchEvent) => {
      if (drag.current) touch.preventDefault();
    };
    window.addEventListener('pointermove', move, { passive: false });
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('touchmove', holdStill, { passive: false });
    unlisten.current = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('touchmove', holdStill);
      unlisten.current = null;
    };
    setDragId(id);
    setStatus({ kind: 'idle' });
    navigator.vibrate?.(12);
    autoScroll();
  };

  const onKeyDown = (id: string) => (event: React.KeyboardEvent<HTMLButtonElement>) => {
    const from = order.indexOf(id);
    let to = from;
    if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') to = from - 1;
    else if (event.key === 'ArrowDown' || event.key === 'ArrowRight') to = from + 1;
    else if (event.key === 'Home') to = 0;
    else if (event.key === 'End') to = order.length - 1;
    else if (event.key === 'Escape' && drag.current) {
      unlisten.current?.();
      finish(true);
      return;
    } else return;
    event.preventDefault();
    if (to < 0 || to >= order.length || to === from) return;
    remember();
    const next = [...order];
    next.splice(from, 1);
    next.splice(to, 0, id);
    setOrder(next);
    void save(next, order);
    const handle = event.currentTarget;
    requestAnimationFrame(() => handle.focus());
  };

  const sortable = order.length > 1;
  return (
    <>
      <div className={`brand-grid${dragId ? ' is-sorting' : ''}`} ref={grid}>
        {order.map((id, index) => {
          const brand = byId.get(id);
          if (!brand) return null;
          return (
            <div key={id} className={`brand-sort-item${dragId === id ? ' is-held' : ''}`} data-sort-id={id}>
              {sortable && (
                <button
                  type="button"
                  className="brand-grip"
                  aria-label={`Move ${brand.name} (place ${index + 1} of ${order.length}). Drag, or use the arrow keys.`}
                  title="Hold and drag to move this brand"
                  onPointerDown={onPointerDown(id)}
                  onKeyDown={onKeyDown(id)}
                  onContextMenu={(event) => event.preventDefault()}
                >
                  <span aria-hidden="true" className="brand-grip-dots" />
                </button>
              )}
              {brand.card}
            </div>
          );
        })}
      </div>
      {sortable && (
        <p className={`brand-sort-status${status.kind === 'failed' ? ' is-error' : ''}`} role="status" aria-live="polite">
          {status.kind === 'saving'
            ? 'Saving the new order…'
            : status.kind === 'saved'
              ? 'New order saved.'
              : status.kind === 'failed'
                ? status.message
                : dragId
                  ? 'Let go where you want it.'
                  : ''}
        </p>
      )}
    </>
  );
}
