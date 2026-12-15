'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { reshuffleBrandVideos } from './actions';
import { Icon } from './icons';
import { SubmitButton } from './ui';

/**
 * The "Reshuffle" button on a Human Studio brand's Review tab, with the
 * question it asks before doing anything. One press on Reshuffle opens the
 * question; nothing changes until "Yes, reshuffle" is pressed, because a
 * reshuffle drops the drafts on screen (any caption edits with them).
 */
export function ReshuffleButton({
  brandId,
  waiting,
  limit,
  parked,
}: {
  brandId: string;
  /** Videos on the review list right now (what a reshuffle would swap out). */
  waiting: number;
  limit: number;
  /** Clips set aside by earlier reshuffles, still waiting for their turn to come back. */
  parked: number;
}) {
  const [asking, setAsking] = useState(false);
  const swap = Math.min(waiting, limit);
  if (!asking) {
    return (
      <button type="button" className="reshuffle-open" onClick={() => setAsking(true)} aria-expanded={false}>
        <Icon name="refresh" size={16} /> Reshuffle
      </button>
    );
  }
  return (
    <form action={reshuffleBrandVideos} className="reshuffle-ask" aria-label="Reshuffle the waiting videos">
      <input type="hidden" name="brandId" value={brandId} />
      <strong>{swap > 0 ? `Swap ${swap === 1 ? 'this video' : `these ${swap} videos`} for new ones?` : 'Load a new set of videos?'}</strong>
      <p>
        {swap > 0 ? (
          <>
            The {swap === 1 ? 'video' : `${swap} videos`} waiting below {swap === 1 ? 'is' : 'are'} taken off this list and up to {limit}{' '}
            different ones load from your Drive folder — about half a minute each, appearing one by one. Any changes you
            made to {swap === 1 ? 'its caption' : 'their captions'} are lost.
          </>
        ) : (
          <>Nothing is waiting right now. Up to {limit} videos load from your Drive folder — about half a minute each.</>
        )}
      </p>
      <p>
        A reshuffle is not a reject: skipped videos come back later, once the folder has nothing newer to show
        {parked > 0 ? ` (${parked} skipped earlier ${parked === 1 ? 'is' : 'are'} set aside now)` : ''}. To stop a video ever coming back
        to this brand, reject it instead. Nothing in your Drive is touched.
      </p>
      <div className="reshuffle-ask-buttons">
        <SubmitButton pendingLabel="Reshuffling…">
          <Icon name="refresh" size={16} /> Yes, reshuffle
        </SubmitButton>
        <button type="button" className="secondary" onClick={() => setAsking(false)}>
          Cancel
        </button>
      </div>
    </form>
  );
}

type FillState = 'loading' | 'full' | 'ran-out' | 'cannot-load' | 'idle' | 'error';
interface FillAnswer {
  state: FillState;
  loaded?: number;
  setAside?: number;
  waiting?: number;
  reason?: string;
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * After a reshuffle: keeps asking the server to load the next couple of
 * videos while this page is open, and re-reads the page after each answer
 * so they appear one by one. Two requests run side by side to halve the
 * wait. Stops when the list is full, when the folder has nothing left, or
 * after a few rounds that loaded nothing (the niche agent's 15-minute
 * round and the hourly Drive check carry on either way).
 */
export function ReshuffleFill({
  brandId,
  active,
  waiting,
  limit,
  parked,
}: {
  brandId: string;
  /** The server's view: a reshuffle is still being filled and the list has room. */
  active: boolean;
  waiting: number;
  limit: number;
  parked: number;
}) {
  const router = useRouter();
  const [ended, setEnded] = useState<null | 'ran-out' | 'cannot-load' | 'paused'>(null);
  const [setAside, setSetAside] = useState(0);
  const running = useRef(false);

  useEffect(() => {
    if (!active || running.current) return;
    running.current = true;
    setEnded(null);
    let stop = false;

    const worker = async (delayMs: number) => {
      await pause(delayMs);
      let quietRounds = 0;
      let failures = 0;
      while (!stop) {
        if (document.hidden) {
          await pause(4000);
          continue;
        }
        let answer: FillAnswer | null = null;
        try {
          const res = await fetch('/api/drive-library/refill', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ brandId }),
          });
          answer = (await res.json()) as FillAnswer;
        } catch {
          answer = null;
        }
        if (stop) return;
        if (!answer || answer.state === 'error') {
          failures += 1;
          if (failures >= 3) {
            stop = true;
            setEnded('paused');
            return;
          }
          await pause(10_000);
          continue;
        }
        if (answer.state === 'loading') {
          if (answer.setAside) setSetAside((count) => count + (answer!.setAside ?? 0));
          router.refresh();
          if ((answer.loaded ?? 0) === 0 && (answer.setAside ?? 0) === 0) {
            quietRounds += 1;
            if (quietRounds >= 3) {
              stop = true;
              setEnded('paused');
              return;
            }
            await pause(12_000);
          } else {
            quietRounds = 0;
          }
          continue;
        }
        // full, ran-out, cannot-load, idle: nothing more to ask for.
        stop = true;
        router.refresh();
        if (answer.state === 'ran-out' || answer.state === 'cannot-load') setEnded(answer.state);
        return;
      }
    };

    void Promise.all([worker(0), worker(6000)]).finally(() => {
      running.current = false;
    });
    return () => {
      stop = true;
      running.current = false;
    };
    // `active` flips to false once the server sees the list is full, which ends the loop above.
  }, [active, brandId, router]);

  if (active && !ended) {
    return (
      <div className="reshuffle-fill" role="status" aria-live="polite">
        <span className="btn-spinner" aria-hidden="true" />
        <div>
          <strong>
            Loading new videos — {Math.min(waiting, limit)} of {limit} ready
          </strong>
          <span>
            Each one is downloaded from your Drive, checked against the niche and captioned — about half a minute each. They
            appear below by themselves. You can leave this page; loading carries on in the background, a little slower.
            {setAside > 0 ? ` ${setAside} set aside so far as not on topic.` : ''}
          </span>
        </div>
      </div>
    );
  }
  if (ended === 'ran-out') {
    return (
      <div className="reshuffle-fill is-done" role="status">
        <Icon name="check" size={18} />
        <div>
          <strong>That is every video your Drive folder has to offer for now — {Math.min(waiting, limit)} loaded</strong>
          <span>
            Add more videos to the folder and they load by themselves.
            {parked > 0 ? ` Or press Reshuffle again to bring back the ${parked} you skipped earlier.` : ''}
          </span>
        </div>
      </div>
    );
  }
  if (ended === 'cannot-load') {
    return (
      <div className="reshuffle-fill is-warn" role="status">
        <Icon name="alert" size={18} />
        <div>
          <strong>New videos cannot load right now</strong>
          <span>Check that Google Drive is connected and a folder is picked in the Setup tab, then press Pull from Drive.</span>
        </div>
      </div>
    );
  }
  if (ended === 'paused') {
    return (
      <div className="reshuffle-fill is-done" role="status">
        <Icon name="clock" size={18} />
        <div>
          <strong>
            Loading has slowed down — {Math.min(waiting, limit)} of {limit} ready
          </strong>
          <span>The rest keep arriving by themselves: the niche agent adds a couple every 15 minutes. Pull from Drive loads more straight away.</span>
        </div>
      </div>
    );
  }
  return null;
}
