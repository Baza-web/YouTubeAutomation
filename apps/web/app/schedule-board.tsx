'use client';

import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { movePostToDayAction, movePostsAction, type MoveAnswer } from './actions';

export interface BoardPost {
  id: string;
  title: string;
  /** When it goes out, as an ISO instant, and the same on the audience's clock. */
  at: string;
  time: string;
  /** False when it is due or already on its way out. */
  movable: boolean;
  row: ReactNode;
}
export interface BoardDay {
  key: string;
  label: string;
  posts: BoardPost[];
}
export interface WeekDay {
  key: string;
  weekday: string;
  day: number;
  count: number;
}

type Status = { kind: 'idle' } | { kind: 'saving' } | { kind: 'failed'; text: string } | { kind: 'done'; text: string; undo: Move[] };
type Move = { id: string; from: string; to: string };
interface Drag {
  id: string;
  dayKey: string;
  pointerId: number;
  x: number;
  y: number;
  grabY: number;
  startOrder: string[];
}

const Times = createContext<Map<string, string>>(new Map());
/** The time on a card: it belongs to the place in the day, so it changes as the card moves. */
export function SlotTime({ id, time }: { id: string; time: string }) {
  return <>{useContext(Times).get(id) ?? time}</>;
}

const LOST = 'That could not be saved. Check the connection and try again.';

/**
 * The days of the Schedule tab. Hold a card's grip and drag it up or down:
 * the day's times stay where they are and the posts change places. Or drop
 * it on a day in the bar that appears at the top. Arrow keys work too.
 */
export function ScheduleBoard({ brandId, days, week, canMove }: { brandId: string; days: BoardDay[]; week: WeekDay[]; canMove: boolean }) {
  // The order of a day while a move is on its way to the server.
  const [orders, setOrders] = useState<Record<string, string[]>>({});
  const [dragId, setDragId] = useState<string | null>(null);
  const [overDay, setOverDay] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const drag = useRef<Drag | null>(null);
  const board = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const before = useRef<Map<string, number> | null>(null);
  const scroller = useRef<number | null>(null);
  const unlisten = useRef<(() => void) | null>(null);
  const overRef = useRef<string | null>(null);

  // A fresh schedule from the server wins.
  const incoming = days.map((day) => day.posts.map((post) => post.id + post.at).join()).join('|');
  const [seen, setSeen] = useState(incoming);
  if (incoming !== seen) {
    setSeen(incoming);
    setOrders({});
  }

  const movableIn = (key: string) => (days.find((day) => day.key === key)?.posts ?? []).filter((post) => post.movable);
  const orderOf = (key: string) => {
    const ids = movableIn(key).map((post) => post.id);
    const kept = orders[key];
    return kept && kept.length === ids.length && kept.every((id) => ids.includes(id)) ? kept : ids;
  };
  const latest = useRef(orderOf);
  latest.current = orderOf;

  const times = new Map<string, string>();
  for (const day of days) orderOf(day.key).forEach((id, index) => times.set(id, movableIn(day.key)[index]!.time));

  const cardOf = (id: string) => board.current?.querySelector<HTMLElement>(`[data-post="${CSS.escape(id)}"]`) ?? null;
  /** Top of a card's own place on screen, ignoring any slide it is in the middle of. */
  const homeTop = (element: HTMLElement) => {
    const parent = element.offsetParent as HTMLElement;
    return parent.getBoundingClientRect().top + element.offsetTop;
  };
  const follow = () => {
    const current = drag.current;
    const element = current && cardOf(current.id);
    if (current && element) element.style.transform = `translateY(${current.y - current.grabY - homeTop(element)}px)`;
  };
  const remember = (key: string) => {
    before.current = new Map(latest.current(key).map((id) => [id, cardOf(id)?.getBoundingClientRect().top ?? 0]));
  };

  // The other cards glide to their new places instead of jumping.
  useLayoutEffect(() => {
    const old = before.current;
    before.current = null;
    for (const [id, was] of old ?? []) {
      const element = id === drag.current?.id ? null : cardOf(id);
      if (!element) continue;
      const by = was - element.getBoundingClientRect().top;
      if (!by) continue;
      element.style.transition = 'none';
      element.style.transform = `translateY(${by}px)`;
      requestAnimationFrame(() => {
        element.style.transition = 'transform 180ms ease';
        element.style.transform = '';
      });
    }
    follow();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orders]);

  useEffect(
    () => () => {
      unlisten.current?.();
      drag.current = null;
    },
    [],
  );

  const settle = async (ask: () => Promise<MoveAnswer>, undoing = false) => {
    setStatus({ kind: 'saving' });
    const answer = await ask().catch((): MoveAnswer => ({ ok: false, error: LOST }));
    if (!answer.ok) {
      setOrders({});
      setStatus({ kind: 'failed', text: answer.error });
      return;
    }
    setStatus({
      kind: 'done',
      text: undoing ? 'Put back as it was.' : answer.text,
      undo: undoing ? [] : answer.moves.map((move) => ({ id: move.id, from: move.to, to: move.from })),
    });
  };

  const saveOrder = (key: string, next: string[]) => {
    const posts = movableIn(key);
    const moves = next.flatMap((id, index) => {
      const post = posts.find((entry) => entry.id === id)!;
      const slot = posts[index]!;
      return post.at === slot.at ? [] : [{ id, from: post.at, to: slot.at }];
    });
    if (moves.length === 0) {
      setStatus({ kind: 'idle' });
      return;
    }
    void settle(() => movePostsAction(brandId, moves));
  };

  const place = () => {
    const current = drag.current;
    if (!current) return;
    const spots = [...(bar.current?.querySelectorAll<HTMLElement>('[data-day]') ?? [])];
    const inBar = bar.current && current.y <= bar.current.getBoundingClientRect().bottom;
    const spot = inBar ? spots.find((element) => { const box = element.getBoundingClientRect(); return current.x >= box.left && current.x <= box.right; }) : undefined;
    const day = spot && spot.dataset.day !== current.dayKey ? spot.dataset.day! : null;
    if (overRef.current !== day) {
      overRef.current = day;
      setOverDay(day);
    }
    if (inBar) return;
    const order = latest.current(current.dayKey);
    let target = -1;
    let best = Infinity;
    order.forEach((id, index) => {
      const element = cardOf(id);
      if (!element) return;
      const distance = Math.abs(current.y - (homeTop(element) + element.offsetHeight / 2));
      if (distance < best) [best, target] = [distance, index];
    });
    const from = order.indexOf(current.id);
    if (target < 0 || target === from) return;
    remember(current.dayKey);
    const next = order.filter((id) => id !== current.id);
    next.splice(target, 0, current.id);
    setOrders((all) => ({ ...all, [current.dayKey]: next }));
  };

  // Near the top or bottom of the screen the page scrolls by itself.
  const autoScroll = () => {
    const step = () => {
      const current = drag.current;
      if (!current) return;
      const top = (bar.current?.getBoundingClientRect().bottom ?? 0) + 60;
      const bottom = window.innerHeight - 130;
      const inBar = current.y < top - 60;
      const speed = inBar ? 0 : current.y < top ? -Math.ceil((top - current.y) / 6) : current.y > bottom ? Math.ceil((current.y - bottom) / 8) : 0;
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
    unlisten.current?.();
    drag.current = null;
    if (scroller.current !== null) cancelAnimationFrame(scroller.current);
    const element = cardOf(current.id);
    if (element) {
      element.style.transition = 'transform 160ms ease';
      element.style.transform = '';
    }
    const day = overRef.current;
    overRef.current = null;
    setOverDay(null);
    setDragId(null);
    if (cancelled || day) setOrders((all) => ({ ...all, [current.dayKey]: current.startOrder }));
    if (cancelled) return;
    if (day) {
      const from = movableIn(current.dayKey).find((post) => post.id === current.id)!.at;
      void settle(() => movePostToDayAction(brandId, current.id, from, day));
    } else saveOrder(current.dayKey, latest.current(current.dayKey));
  };
  const finishNow = useRef(finish);
  finishNow.current = finish;
  const placeNow = useRef(place);
  placeNow.current = place;

  const onPointerDown = (id: string, dayKey: string) => (event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || drag.current || status.kind === 'saving') return;
    const element = cardOf(id);
    if (!element) return;
    event.preventDefault();
    // An open card is taller than the screen: close it first.
    element.querySelectorAll('details[open]').forEach((entry) => ((entry as HTMLDetailsElement).open = false));
    element.style.transition = 'none';
    const box = element.getBoundingClientRect();
    drag.current = { id, dayKey, pointerId: event.pointerId, x: event.clientX, y: event.clientY, grabY: Math.min(event.clientY - box.top, box.height), startOrder: orderOf(dayKey) };
    const move = (moved: PointerEvent) => {
      if (moved.pointerId !== drag.current?.pointerId) return;
      moved.preventDefault();
      drag.current.x = moved.clientX;
      drag.current.y = moved.clientY;
      follow();
      placeNow.current();
    };
    const up = (ended: PointerEvent) => ended.pointerId === drag.current?.pointerId && finishNow.current(false);
    const cancel = (ended: PointerEvent) => ended.pointerId === drag.current?.pointerId && finishNow.current(true);
    const key = (pressed: KeyboardEvent) => pressed.key === 'Escape' && finishNow.current(true);
    // A finger on the grip must not scroll the page while it drags.
    const holdStill = (touch: TouchEvent) => touch.preventDefault();
    window.addEventListener('pointermove', move, { passive: false });
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', key);
    window.addEventListener('touchmove', holdStill, { passive: false });
    unlisten.current = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', key);
      window.removeEventListener('touchmove', holdStill);
      unlisten.current = null;
    };
    setDragId(id);
    setStatus({ kind: 'idle' });
    navigator.vibrate?.(12);
    autoScroll();
  };

  const onKeyDown = (id: string, dayKey: string) => (event: React.KeyboardEvent<HTMLButtonElement>) => {
    const step = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
    if (!step || drag.current || status.kind === 'saving') return;
    event.preventDefault();
    const order = orderOf(dayKey);
    const from = order.indexOf(id);
    if (from + step < 0 || from + step >= order.length) return;
    remember(dayKey);
    const next = order.filter((entry) => entry !== id);
    next.splice(from + step, 0, id);
    setOrders((all) => ({ ...all, [dayKey]: next }));
    saveOrder(dayKey, next);
    const handle = event.currentTarget;
    requestAnimationFrame(() => handle.focus());
  };

  return (
    <Times.Provider value={times}>
      {dragId && (
        <div className="move-bar" ref={bar}>
          <p>{overDay ? 'Let go to move it to this day' : 'Drop on a day, or drag up and down'}</p>
          <div>
            {week.map((day) => (
              <span key={day.key} data-day={day.key} className={overDay === day.key ? 'is-over' : undefined}>
                {day.weekday}
                <b>{day.day}</b>
              </span>
            ))}
          </div>
        </div>
      )}
      <div ref={board} className={dragId ? 'is-moving' : undefined}>
        {days.map((day) => {
          const byId = new Map(day.posts.map((post) => [post.id, post]));
          const shown = [...day.posts.filter((post) => !post.movable), ...orderOf(day.key).map((id) => byId.get(id)!)];
          return (
            <div className="day-group" id={`day-${day.key}`} key={day.key}>
              <h3 className="day-title">
                {day.label}
                <span>
                  {day.posts.length} {day.posts.length === 1 ? 'post' : 'posts'}
                </span>
              </h3>
              <div className="vlist">
                {shown.map((post) => (
                  <div key={post.id} data-post={post.id} className={`post-slot${canMove && post.movable ? ' can-move' : ''}${dragId === post.id ? ' is-held' : ''}`}>
                    {post.row}
                    {canMove && post.movable && (
                      <button
                        type="button"
                        className="post-grip"
                        aria-label={`Move “${post.title}”, ${times.get(post.id)}. Drag, or use the up and down arrow keys.`}
                        title="Hold and drag to move this post"
                        onPointerDown={onPointerDown(post.id, day.key)}
                        onKeyDown={onKeyDown(post.id, day.key)}
                        onContextMenu={(event) => event.preventDefault()}
                      >
                        <span aria-hidden="true" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </div>
      <div className={`move-status${status.kind === 'idle' ? '' : ' is-shown'}${status.kind === 'failed' ? ' is-error' : ''}`} role="status" aria-live="polite">
        {status.kind === 'saving' && <span>Moving…</span>}
        {status.kind === 'failed' && <span>{status.text}</span>}
        {status.kind === 'done' && <span>{status.text}</span>}
        {status.kind === 'done' && status.undo.length > 0 && (
          <button type="button" className="secondary" onClick={() => void settle(() => movePostsAction(brandId, status.undo), true)}>
            Undo
          </button>
        )}
        {(status.kind === 'done' || status.kind === 'failed') && (
          <button type="button" className="secondary" onClick={() => setStatus({ kind: 'idle' })}>
            OK
          </button>
        )}
      </div>
    </Times.Provider>
  );
}
