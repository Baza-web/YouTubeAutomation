'use client';

import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { DAYS, YES_CARDS, cardImage } from './yes-deck';
import s from './front-page.module.css';

const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
/** How far a card has to be pulled before it counts as an answer. */
const FAR = 90;

/** The front page's opening: answer the sample posts, and each yes lands on its day. Nothing is saved or sent. */
export function TryYes({ top, ask }: { top: ReactNode; ask: ReactNode }) {
  const [at, setAt] = useState(0);
  const [booked, setBooked] = useState<string[]>([]);
  const [said, setSaid] = useState('');
  const [pull, setPull] = useState(0);
  const [busy, setBusy] = useState(false);
  const card = useRef<HTMLDivElement>(null);
  const yesButton = useRef<HTMLButtonElement>(null);
  const againButton = useRef<HTMLButtonElement>(null);
  const slots = useRef<(HTMLLIElement | null)[]>([]);
  const start = useRef<number | null>(null);
  const alive = useRef(true);
  const byKeys = useRef(false);
  const buttons = useRef<HTMLDivElement>(null);

  const current = YES_CARDS[at];
  const done = !current;

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // The tick is gone after the last card: whoever had it in focus is taken to the next button, not to the top of the page.
  useEffect(() => {
    if (done && byKeys.current) againButton.current?.focus({ preventScroll: true });
  }, [done]);

  async function answer(yes: boolean) {
    const el = card.current;
    if (!current || !el || busy) return;
    setBusy(true);
    // Screen readers and voice control press without a key: what counts is that the button is in focus.
    if (buttons.current?.contains(document.activeElement)) byKeys.current = true;
    const from = el.getBoundingClientRect();
    const slot = slots.current[current.day]?.getBoundingClientRect();
    const now = `translate(${pull}px, 0) rotate(${-4 + pull / 18}deg)`;
    let end = `translate(${pull - 420}px, 40px) rotate(-26deg)`;
    if (yes && slot) {
      const x = slot.left + slot.width / 2 - (from.left + from.width / 2) + pull;
      const y = slot.top + slot.height / 2 - (from.top + from.height / 2);
      end = `translate(${x}px, ${y}px) rotate(0deg) scale(${Math.min(0.24, (slot.width * 0.7) / el.offsetWidth)})`;
    }
    if (!calm()) {
      await el
        .animate([{ transform: now }, { transform: end, opacity: yes ? 1 : 0 }], { duration: yes ? 620 : 380, easing: 'cubic-bezier(.5,0,.2,1)', fill: 'forwards' })
        .finished.catch(() => {});
    }
    if (!alive.current) return;
    if (yes) setBooked((b) => [...b, current.id]);
    setSaid(
      yes
        ? `Yes. “${current.title}” is booked for ${DAYS[current.day]} at ${current.time}.`
        : `No. “${current.title}” stays here. Nothing goes out.`,
    );
    setPull(0);
    setAt(at + 1);
    setBusy(false);
  }

  function again() {
    setAt(0);
    setBooked([]);
    setSaid('');
    if (byKeys.current) requestAnimationFrame(() => yesButton.current?.focus());
  }

  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (busy || !e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return;
    start.current = e.clientX;
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const move = (e: PointerEvent) => {
    if (e.isPrimary && start.current !== null && !busy) setPull(e.clientX - start.current);
  };
  const up = (e: PointerEvent) => {
    if (!e.isPrimary || start.current === null) return;
    start.current = null;
    if (Math.abs(pull) > FAR) void answer(pull > 0);
    else setPull(0);
  };
  const cancel = () => {
    start.current = null;
    setPull(0);
  };

  return (
    <div className={s.hero} onKeyDown={() => (byKeys.current = true)} onPointerDown={() => (byKeys.current = false)}>
      {top}
      <div className={s.stage}>
        <div className={s.words}>
          <h1>
            <b>
              Say <span>yes</span>.
            </b>{' '}
            <b>It gets posted.</b>
          </h1>
          <p className={s.lead}>
            The Content Engine writes the captions, picks the times and books the posts for every brand you run. You approve each video first, unless you let a brand post on its own.
          </p>
          <div className={s.acts}>{ask}</div>
        </div>

        <div className={s.try} role="group" aria-label="Try it with four sample posts">
          <div className={s.deck}>
            {done ? (
              <div className={s.done}>
                <p>{booked.length === 0 ? 'Four times no. So nothing goes out.' : booked.length === YES_CARDS.length ? 'Four times yes. Your week is booked.' : 'Only your yes goes out. The rest stays here.'}</p>
                <button ref={againButton} type="button" className={`${s.btn} ${s.line}`} onClick={again}>
                  Try again
                </button>
              </div>
            ) : (
              YES_CARDS.map((c, i) => {
                const depth = i - at;
                if (depth < 0) return null;
                const front = depth === 0;
                return (
                  <div
                    key={c.id}
                    ref={front ? card : undefined}
                    className={`${s.card} ${front ? s.front : depth === 1 ? s.second : depth === 2 ? s.third : s.waiting}`}
                    style={{ zIndex: 10 - depth, ...(front && pull ? { transform: `translate(${pull}px, 0) rotate(${-4 + pull / 18}deg)`, transition: 'none' } : {}) }}
                    aria-hidden={front ? undefined : true}
                    {...(front ? { onPointerDown: down, onPointerMove: move, onPointerUp: up, onPointerCancel: cancel } : {})}
                  >
                    <img src={cardImage(c)} alt={front ? `${c.title}. ${c.alt}` : ''} width={640} height={800} draggable={false} />
                    {front && (pull > 30 || pull < -30) && <span className={`${s.stamp} ${pull < 0 ? s.nope : ''}`}>{pull > 0 ? 'Yes' : 'No'}</span>}
                  </div>
                );
              })
            )}
          </div>
          {!done && (
            <div ref={buttons} className={s.answer}>
              <button type="button" className={s.no} aria-label={`No to “${current.title}”`} aria-disabled={busy} onClick={() => answer(false)}>
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M6 6l12 12M18 6L6 18" />
                </svg>
              </button>
              <button ref={yesButton} type="button" className={s.yes} aria-label={`Yes to “${current.title}”`} aria-disabled={busy} onClick={() => answer(true)}>
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M5 13l4.5 4.5L19 7" />
                </svg>
              </button>
            </div>
          )}
        </div>
      </div>

      <p className={s.said} aria-live="polite">
        {said || 'Four sample posts. Tap the tick or swipe right, and the week fills up.'}
      </p>
      <ol className={s.week} aria-label="The week">
        {DAYS.map((day, i) => {
          const post = YES_CARDS.find((c) => c.day === i && booked.includes(c.id));
          return (
            <li
              key={day}
              ref={(el) => {
                slots.current[i] = el;
              }}
              className={post ? s.full : undefined}
            >
              <span className={s.day}>
                <abbr title={day}>{day.slice(0, 3)}</abbr>
              </span>
              {post && (
                <>
                  <img src={cardImage(post)} alt={post.title} width={640} height={800} />
                  <b>{post.time}</b>
                </>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
