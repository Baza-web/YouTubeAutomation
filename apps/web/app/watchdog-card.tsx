import type { WatchdogView } from '@baza/api';
import { dismissWatchdog, markFoundPost } from './actions';
import { Icon } from './icons';
import { GatedForm } from './gate';
import { SubmitButton } from './ui';

const SHOWN = 4;

function ago(date: Date): string {
  const minutes = Math.max(0, Math.round((Date.now() - date.getTime()) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`;
}

/** What the watchdog agent found on any brand (agents/watchdog-agent.ts), most urgent first. */
export function WatchdogCard({ view }: { view: WatchdogView }) {
  // Before its first round there is nothing to say.
  if (!view.checkedAt) return null;
  // The closed card counts what needs the owner, so that comes first when it opens.
  const issues = [...view.issues].sort((a, b) => Number(b.urgent) - Number(a.urgent));
  const row = (issue: WatchdogView['issues'][number]) => (
    <li key={issue.id} className={issue.urgent ? 'dog-item is-urgent' : 'dog-item'}>
      <span className="dog-mark">
        <Icon name="alert" size={15} />
      </span>
      <div className="dog-text">
        <span className="dog-brand">
          {issue.brandName}
          {issue.urgent && <em>Needs you</em>}
        </span>
        <strong>{issue.title}</strong>
        <p>{issue.detail}</p>
      </div>
      <div className="dog-actions">
        {issue.postUrl ? (
          <>
            <a className="button secondary small" href={issue.postUrl} target="_blank" rel="noopener noreferrer">
              See post
            </a>
            <GatedForm need="approve" action={markFoundPost}>
              <input type="hidden" name="issueId" value={issue.id} />
              <SubmitButton className="button small" pendingLabel="Saving…">
                Mark as posted
              </SubmitButton>
            </GatedForm>
          </>
        ) : (
          <a className="button secondary small" href={issue.href}>
            Open brand
          </a>
        )}
        <GatedForm need="approve" action={dismissWatchdog}>
          <input type="hidden" name="issueId" value={issue.id} />
          <SubmitButton className="button secondary small" pendingLabel="…">
            Hide
          </SubmitButton>
        </GatedForm>
      </div>
    </li>
  );
  const urgent = issues.filter((issue) => issue.urgent).length;
  return (
    <details className={issues.length > 0 ? 'card fold-card dog-card' : 'card fold-card dog-card is-clear'} id="watchdog">
      <summary className="brief-head">
        <Icon name={issues.length > 0 ? 'alert' : 'check'} size={16} />
        <strong>Watchdog</strong>
        <span className="brief-when">
          {issues.length === 0 ? 'All clear on every brand' : `${issues.length} ${issues.length === 1 ? 'thing' : 'things'} to look at`} · checked {ago(view.checkedAt)}
        </span>
        {urgent > 0 && <span className="fold-pill is-urgent">{urgent} need{urgent === 1 ? 's' : ''} you</span>}
        <Icon name="chevron" size={14} className="fold-chevron" />
      </summary>
      {issues.length === 0 && <p className="brief-headline">Nothing is broken and nothing is waiting for a fix.</p>}
      {issues.length > 0 && <ul className="dog-list">{issues.slice(0, SHOWN).map(row)}</ul>}
      {issues.length > SHOWN && (
        <details className="dog-more" id="watchdog-more">
          <summary>Show {issues.length - SHOWN} more</summary>
          <ul className="dog-list">{issues.slice(SHOWN).map(row)}</ul>
        </details>
      )}
    </details>
  );
}
