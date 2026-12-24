import type { experimentsView } from '@baza/api';
import { setExperiments } from './actions';
import { Icon } from './icons';
import { GatedForm } from './gate';
import { SubmitButton } from './ui';

type View = Awaited<ReturnType<typeof experimentsView>>;

/** The caption test on this brand and what earlier ones showed (agents/experiments.ts). */
export function TestsPanel({ brandId, view }: { brandId: string; view: View }) {
  const { running, finished, off, ready, needed } = view;
  const wins = finished.filter((test) => test.won).length;
  const state = off ? 'off' : running ? 'testing now' : ready ? 'starts with the next video' : 'waiting for more views';
  return (
    <details className="taste-fold" id="tests">
      <summary>
        <Icon name="chart" size={15} />
        <span>Caption tests — finding what gets seen more</span>
        <span className="taste-count">
          {state}
          {wins > 0 ? ` · ${wins} proven` : ''}
        </span>
        <Icon name="chevron" size={14} className="taste-chevron" />
      </summary>
      <div className="taste-body">
        {running ? (
          <div className="test-now">
            <strong>{running.question}</strong>
            {[running.a, running.b].map((way) => (
              <div className="test-way" key={way.name}>
                <span>With {way.name}</span>
                <progress max={needed} value={Math.min(way.count, needed)} aria-label={`Videos measured with ${way.name}`} />
                <span>
                  {way.count} of {needed} measured
                </span>
              </div>
            ))}
          </div>
        ) : off ? (
          <p>Tests are off. New captions are written the usual way.</p>
        ) : ready ? (
          <p>The next video from your Drive starts a test. New captions are then written in two ways, and the numbers show which one more people see.</p>
        ) : (
          <p>This brand&apos;s posts need a few more views first. With only a handful of views, a result would be luck.</p>
        )}
        {finished.length > 0 && (
          <div className="memory-list">
            <strong>What earlier tests showed</strong>
            <ul>
              {finished.map((test) => (
                <li key={test.id}>{test.text}</li>
              ))}
            </ul>
          </div>
        )}
        <p className="taste-note">
          One thing is tested at a time, on YouTube and Instagram posts. A winner is only named when the gap is too big to be luck. Captions you change yourself are left out, and
          every video still waits for your approval.
        </p>
        <GatedForm need="own" action={setExperiments}>
          <input type="hidden" name="brandId" value={brandId} />
          <input type="hidden" name="on" value={off ? '1' : '0'} />
          <SubmitButton className="ghost" pendingLabel="Saving…">
            {off ? 'Turn tests on' : 'Turn tests off'}
          </SubmitButton>
        </GatedForm>
      </div>
    </details>
  );
}
