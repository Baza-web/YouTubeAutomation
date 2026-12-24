'use client';

import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { swipeDecision } from './actions';
import { Icon, PlatformMarks } from './icons';

export interface SwipePlace {
  platform: string;
  name: string;
  /** Reel / Post / Story codes sent along when this social is on. */
  placements: string[];
  placementNames: string;
  own: boolean;
  /** Why it cannot be picked; null = it can. */
  off: string | null;
}

export interface SwipeCard {
  id: string;
  title: string;
  caption: string;
  src: string;
  priority: boolean;
  kids: boolean;
  reachScore: number | null;
  /** The double-booking guard: a video that looks like the same thing, in one line. */
  twin: string | null;
  places: SwipePlace[];
  /** Human Studio: the socials can be switched on and off. */
  canChoose: boolean;
}

type Decision = 'APPROVED' | 'REJECTED';
interface Waiting {
  card: SwipeCard;
  decision: Decision;
  form: FormData;
}

const UNDO_MS = 5000;
const LEAVE_MS = 220;
const SWIPE_PX = 100;
const NAME_KEY = 'swipe-review-name';

const readName = () => {
  try {
    return localStorage.getItem(NAME_KEY) ?? '';
  } catch {
    return '';
  }
};

/**
 * Swipe to review: the waiting videos one at a time, full screen. Right
 * approves, left rejects, exactly as the card's own buttons do (the same
 * server step, ApprovalService). A decision is only sent after a few
 * seconds, or with the next swipe, so "Undo" really does undo it. If the
 * page is lost before then, the video is simply still waiting.
 */
export function SwipeReview({
  cards,
  fromDrive,
  signedInAs = null,
}: {
  cards: SwipeCard[];
  fromDrive: boolean;
  /** The signed-in person: their name is saved with each decision, so it is not asked. */
  signedInAs?: string | null;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(signedInAs ?? '');
  const [named, setNamed] = useState(false);
  // The order is fixed while the deck is open: a clip that loads meanwhile
  // joins at the end, never under the thumb.
  const [deck, setDeck] = useState<SwipeCard[]>([]);
  const [gone, setGone] = useState<Record<string, Decision | 'SKIPPED'>>({});
  const [waiting, setWaiting] = useState<Waiting | null>(null);
  const waitingRef = useRef<Waiting | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [message, setMessage] = useState<{ text: string; bad: boolean } | null>(null);
  const [chosen, setChosen] = useState<string[] | null>(null);
  const [kidsOk, setKidsOk] = useState<string | null>(null);
  const [sound, setSound] = useState(false);
  const [leaving, setLeaving] = useState<Decision | null>(null);
  const [drag, setDrag] = useState(0);
  const start = useRef<{ x: number; y: number; id: number } | null>(null);

  useEffect(() => {
    if (!open) return;
    setDeck((current) => {
      const fresh = new Map(cards.map((card) => [card.id, card]));
      const known = new Set(current.map((card) => card.id));
      return [...current.map((card) => fresh.get(card.id) ?? card), ...cards.filter((card) => !known.has(card.id))];
    });
  }, [cards, open]);

  const send = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    const entry = waitingRef.current;
    if (!entry) return;
    waitingRef.current = null;
    setWaiting(null);
    let error: string | null = null;
    try {
      const result = await swipeDecision(entry.form);
      if (result.ok) {
        if (result.when) setMessage({ text: `Approved. Goes out ${result.when}.`, bad: false });
      } else if (result.settled) setMessage({ text: `“${entry.card.title.slice(0, 40)}” ${result.error}`, bad: true });
      else error = result.error;
    } catch {
      error = 'That did not go through. Check your connection and try again.';
    }
    if (error) {
      setMessage({ text: `“${entry.card.title.slice(0, 40)}” is back at the end of the list. ${error}`, bad: true });
      // To the end, never in front: the card under the thumb must not change.
      setDeck((current) => [...current.filter((other) => other.id !== entry.card.id), entry.card]);
      setGone((current) => {
        const { [entry.card.id]: _dropped, ...others } = current;
        return others;
      });
    }
  }, []);

  // Leaving the app sends what was decided instead of holding on to it.
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden') void send();
    };
    document.addEventListener('visibilitychange', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      void send();
    };
  }, [send]);

  const left = deck.filter((card) => !gone[card.id]);
  const card = left[0] as SwipeCard | undefined;
  const placesOn = (entry: SwipeCard) => {
    const free = entry.places.filter((place) => !place.off);
    return entry.canChoose && chosen ? free.filter((place) => chosen.includes(place.platform)) : free.filter((place) => place.own);
  };

  const show = () => {
    const saved = readName();
    setName(saved);
    setNamed(!!saved);
    setDeck(cards);
    setGone({});
    setMessage(null);
    setOpen(true);
    dialog.current?.showModal();
  };
  const hide = () => {
    dialog.current?.close();
  };
  const onClose = () => {
    setOpen(false);
    void send();
  };

  const decide = (decision: Decision) => {
    if (!card || leaving) return;
    const places = placesOn(card);
    const refuse = (text: string) => {
      setDrag(0);
      setMessage({ text, bad: true });
    };
    if (decision === 'APPROVED' && places.length === 0) {
      return refuse(card.canChoose ? 'Pick at least one place to post it first.' : 'Its account is not connected yet.');
    }
    if (decision === 'APPROVED' && card.kids && kidsOk !== card.id) return refuse('Tick the kids check first.');

    const form = new FormData();
    form.set('id', card.id);
    form.set('decidedBy', name.trim() || 'operator');
    if (decision === 'REJECTED') form.set('reject', 'true');
    else {
      if (card.kids) form.set('note', 'Kids checklist reviewed while swiping: right for children, no ads, no links.');
      if (card.canChoose) {
        form.set('platformsShown', '1');
        for (const place of places) {
          form.append('platforms', place.platform);
          for (const placement of place.placements) form.append(`placements_${place.platform}`, placement);
        }
      } else if (places[0].placements.length > 0) {
        form.set('placementsShown', '1');
        for (const placement of places[0].placements) form.append('placements', placement);
      }
    }

    void send(); // the one before this is final now
    setMessage(null);
    setLeaving(decision);
    setTimeout(() => {
      const entry = { card, decision, form };
      waitingRef.current = entry;
      setWaiting(entry);
      setGone((current) => ({ ...current, [card.id]: decision }));
      setLeaving(null);
      setDrag(0);
      timer.current = setTimeout(() => void send(), UNDO_MS);
    }, LEAVE_MS);
  };

  const undo = () => {
    const entry = waitingRef.current;
    if (!entry) return;
    if (timer.current) clearTimeout(timer.current);
    waitingRef.current = null;
    setWaiting(null);
    setGone((current) => {
      const { [entry.card.id]: _dropped, ...others } = current;
      return others;
    });
    setDeck((current) => [entry.card, ...current.filter((other) => other.id !== entry.card.id)]);
  };

  const skip = () => {
    if (!card || leaving) return;
    setMessage(null);
    setGone((current) => ({ ...current, [card.id]: 'SKIPPED' }));
  };

  const onDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (leaving || (event.target as HTMLElement).closest('button, a, label, input, summary, details')) return;
    start.current = { x: event.clientX, y: event.clientY, id: event.pointerId };
  };
  const onMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const from = start.current;
    if (!from || from.id !== event.pointerId) return;
    const dx = event.clientX - from.x;
    if (drag === 0 && Math.abs(dx) < 8) return;
    if (drag === 0) {
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        /* the finger is already up */
      }
    }
    setDrag(dx);
  };
  const onUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const from = start.current;
    start.current = null;
    if (!from) return;
    if (event.type === 'pointercancel') return setDrag(0);
    const dx = event.clientX - from.x;
    if (Math.abs(dx) >= SWIPE_PX) return decide(dx > 0 ? 'APPROVED' : 'REJECTED');
    setDrag(0);
    if (Math.abs(dx) < 8 && Math.abs(event.clientY - from.y) < 8) {
      const video = event.currentTarget.querySelector('video');
      if (video?.paused) void video.play().catch(() => undefined);
      else video?.pause();
    }
  };

  const openFull = (id: string) => {
    hide();
    if (window.location.hash === `#item-${id}`) window.dispatchEvent(new HashChangeEvent('hashchange'));
    else window.location.hash = `item-${id}`;
  };

  const lean = leaving ? (leaving === 'APPROVED' ? 1 : -1) : Math.max(-1, Math.min(1, drag / SWIPE_PX));
  const approved = Object.values(gone).filter((value) => value === 'APPROVED').length;
  const rejected = Object.values(gone).filter((value) => value === 'REJECTED').length;
  const skipped = Object.values(gone).filter((value) => value === 'SKIPPED').length;

  if (cards.length === 0 && !open) return null;
  return (
    <>
      <button type="button" className="swipe-open" onClick={show}>
        <Icon name="play" size={16} /> Swipe to review ({cards.length})
      </button>
      <dialog
        ref={dialog}
        className="swipe"
        aria-label="Swipe to review"
        onClose={onClose}
        onKeyDown={(event) => {
          if ((event.target as HTMLElement).tagName === 'INPUT' || !named) return;
          if (event.key === 'ArrowRight') decide('APPROVED');
          if (event.key === 'ArrowLeft') decide('REJECTED');
        }}
      >
        {open && (
          <div className="swipe-frame">
            <div className="swipe-top">
              <button type="button" className="swipe-round is-small" onClick={hide} aria-label="Close">
                <Icon name="x" size={18} />
              </button>
              <strong>{named && card ? `${left.length} left` : 'Swipe to review'}</strong>
              <button
                type="button"
                className="secondary swipe-sound"
                aria-pressed={sound}
                onClick={() => setSound((value) => !value)}
              >
                <Icon name="music" size={15} /> {sound ? 'Sound on' : 'Sound off'}
              </button>
            </div>

            {!named ? (
              <form
                className="swipe-panel"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!name.trim()) return;
                  try {
                    localStorage.setItem(NAME_KEY, name.trim());
                  } catch {
                    /* asked again next time */
                  }
                  setNamed(true);
                }}
              >
                <h3>How it works</h3>
                <ul>
                  <li>
                    <b className="is-yes">Swipe right</b> to approve. It is scheduled at the next good free time.
                  </li>
                  <li>
                    <b className="is-no">Swipe left</b> to reject.{fromDrive && ' The file stays in your Drive.'}
                  </li>
                  <li>You get 5 seconds to undo each one. The buttons work too.</li>
                </ul>
                {signedInAs ? (
                  <p>Saved as decided by {signedInAs}.</p>
                ) : (
                  <>
                    <label htmlFor="swipe-name">Your name, saved with each approval</label>
                    <input id="swipe-name" type="text" value={name} maxLength={60} required onChange={(event) => setName(event.target.value)} />
                  </>
                )}
                <button type="submit">Start</button>
              </form>
            ) : card ? (
              <>
                <div className="swipe-stage">
                  {left
                    .slice(0, 2)
                    .reverse()
                    .map((entry) => {
                      const top = entry.id === card.id;
                      return (
                        <div
                          key={entry.id}
                          className={`swipe-card${top ? ' is-top' : ''}${top && drag !== 0 && !leaving ? ' is-dragging' : ''}`}
                          style={top ? { transform: `translateX(${leaving ? lean * 130 + '%' : drag + 'px'}) rotate(${lean * 6}deg)` } : undefined}
                          aria-hidden={!top || undefined}
                          inert={!top}
                          onPointerDown={top ? onDown : undefined}
                          onPointerMove={top ? onMove : undefined}
                          onPointerUp={top ? onUp : undefined}
                          onPointerCancel={top ? onUp : undefined}
                        >
                          <SwipeVideo src={entry.src} playing={top} sound={sound} />
                          {top && (
                            <>
                              <span className="swipe-stamp is-yes" style={{ opacity: Math.max(0, lean) }}>
                                Approve
                              </span>
                              <span className="swipe-stamp is-no" style={{ opacity: Math.max(0, -lean) }}>
                                Reject
                              </span>
                            </>
                          )}
                          <div className="swipe-info">
                            <div className="swipe-pills">
                              {entry.priority && <span className="pill priority">Priority</span>}
                              {entry.kids && <span className="pill kids">Kids</span>}
                              {entry.reachScore !== null && <span className="pill">Reach {entry.reachScore}/10</span>}
                            </div>
                            <h3>{entry.title}</h3>
                            {entry.twin && (
                              <p className="swipe-twin">
                                <Icon name="alert" size={14} /> <span>{entry.twin}</span>
                              </p>
                            )}
                            {entry.caption ? (
                              <details className="swipe-caption">
                                <summary>{entry.caption}</summary>
                              </details>
                            ) : (
                              <p className="swipe-none">No caption yet. Open the full card to write one.</p>
                            )}
                            <button type="button" className="link-button" onClick={() => openFull(entry.id)}>
                              Open full card to edit
                            </button>
                          </div>
                        </div>
                      );
                    })}
                </div>

                <div className="swipe-places" role="group" aria-label="Where it goes">
                  {card.places
                    .filter((place) => !place.off || place.own)
                    .map((place) => {
                      const on = placesOn(card).includes(place);
                      return (
                        <button
                          key={place.platform}
                          type="button"
                          className={`swipe-place${on ? ' is-on' : ''}`}
                          aria-pressed={on}
                          title={place.off ?? undefined}
                          disabled={!card.canChoose || !!place.off}
                          onClick={() => {
                            const now = placesOn(card).map((entry) => entry.platform);
                            setChosen(on ? now.filter((entry) => entry !== place.platform) : [...now, place.platform]);
                          }}
                        >
                          <PlatformMarks platforms={[place.platform]} size={15} />
                          <span>
                            {place.name}
                            <small>{place.off ? 'not available' : place.placementNames}</small>
                          </span>
                        </button>
                      );
                    })}
                </div>
                {card.kids && (
                  <label className="swipe-kids">
                    <input type="checkbox" checked={kidsOk === card.id} onChange={(event) => setKidsOk(event.target.checked ? card.id : null)} />
                    <span>I checked it: right for children, no ads, no links</span>
                  </label>
                )}
                <div className="swipe-buttons">
                  <button type="button" className="swipe-round is-no" onClick={() => decide('REJECTED')} aria-label="Reject">
                    <Icon name="x" size={28} />
                  </button>
                  <button type="button" className="secondary swipe-skip" onClick={skip}>
                    Later
                  </button>
                  <button type="button" className="swipe-round is-yes" onClick={() => decide('APPROVED')} aria-label="Approve">
                    <Icon name="check" size={28} />
                  </button>
                </div>
              </>
            ) : (
              <div className="swipe-panel">
                <h3>That&apos;s all of them</h3>
                <p>
                  {approved} approved · {rejected} rejected{skipped > 0 && ` · ${skipped} left for later`}
                </p>
                {skipped > 0 && (
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => setGone((current) => Object.fromEntries(Object.entries(current).filter(([, value]) => value !== 'SKIPPED')))}
                  >
                    {skipped === 1 ? 'Look at that one now' : `Look at those ${skipped} now`}
                  </button>
                )}
                <button type="button" onClick={hide}>
                  Done
                </button>
              </div>
            )}

            <div className="swipe-status" aria-live="polite">
              {message && (
                <div className={`swipe-toast${message.bad ? ' is-bad' : ''}`}>
                  <span>{message.text}</span>
                </div>
              )}
              {waiting && (
                <div className="swipe-toast">
                  <span>{waiting.decision === 'APPROVED' ? 'Approved' : 'Rejected'}</span>
                  <button type="button" className="secondary" onClick={undo}>
                    <Icon name="undo" size={15} /> Undo
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </dialog>
    </>
  );
}

/** Plays on its own, silent until "Sound on" (phones refuse sound without a tap). */
function SwipeVideo({ src, playing, sound }: { src: string; playing: boolean; sound: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    video.muted = !(playing && sound);
    if (!playing) return video.pause();
    video.play().catch(() => {
      video.muted = true;
      void video.play().catch(() => undefined);
    });
  }, [playing, sound]);
  if (failed) return <div className="swipe-failed">The preview didn&apos;t load on this connection. The video itself is safe.</div>;
  return (
    // eslint-disable-next-line jsx-a11y/media-has-caption
    <video ref={ref} src={`${src}#t=0.001`} playsInline loop muted preload={playing ? 'auto' : 'metadata'} onError={() => setFailed(true)} />
  );
}
