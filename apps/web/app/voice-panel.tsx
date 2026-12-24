import type { ownerVoiceView } from '@baza/api';
import { Icon } from './icons';

type View = Awaited<ReturnType<typeof ownerVoiceView>>;

const FIELD: Record<string, string> = { CAPTION: 'Caption', TITLE: 'Title', HOOK: 'On-screen text' };
const short = (text: string, max = 170) => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max).trimEnd()}…` : line;
};

/** What the writers have learned from wording changed by hand (agents/owner-voice.ts). */
export function VoicePanel({ view, updated }: { view: View; updated: string | null }) {
  const { voice, standing, changes, learnedFrom, needed } = view;
  const ready = learnedFrom >= needed;
  return (
    <details className="taste-fold" id="voice">
      <summary>
        <Icon name="pencil" size={15} />
        <span>How you write — learned from your edits</span>
        <span className="taste-count">{ready ? `from ${learnedFrom} ${learnedFrom === 1 ? 'edit' : 'edits'}` : `${learnedFrom} of ${needed} edits`}</span>
        <Icon name="chevron" size={14} className="taste-chevron" />
      </summary>
      <div className="taste-body">
        {!ready && (
          <p>
            Change a title, a caption or the on-screen text on a waiting video and the writers remember your version. They start
            writing more like you after {needed} edits.
          </p>
        )}
        {ready && voice?.summary && <p>{voice.summary}</p>}
        {ready && voice && voice.rules.length > 0 && (
          <div className="memory-list">
            <strong>What the writers now do</strong>
            <ul>
              {voice.rules.map((rule) => (
                <li key={rule}>{rule}</li>
              ))}
            </ul>
          </div>
        )}
        {ready && !voice && <p>The writers already read your latest captions. A short note on your style is written within the hour.</p>}
        {ready && standing.length > 0 && (
          <div className="memory-list">
            <strong>Lines you always add</strong>
            <ul>
              {standing.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>
        )}
        {changes.length > 0 && (
          <div className="memory-list voice-changes">
            <strong>Your latest edits</strong>
            {changes.map((change) => (
              <dl key={`${change.field}-${change.after}`}>
                <dt>{FIELD[change.field] ?? change.field}</dt>
                {change.before && <dd className="was">{short(change.before)}</dd>}
                <dd>{short(change.after)}</dd>
              </dl>
            ))}
          </div>
        )}
        <p className="taste-note">
          {updated ? `Last updated ${updated}. ` : ''}Only your wording is learned. Facts such as weight, treatment, origin and price are
          never carried from one piece to another, and every caption still waits for your approval.
        </p>
      </div>
    </details>
  );
}
