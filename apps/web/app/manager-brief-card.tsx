import type { ManagerBriefBody } from '@baza/api';
import { Icon } from './icons';

/** The manager agent's morning brief at the top of the dashboard (agents/manager-brief.ts). */
export function ManagerBriefCard({ brief }: { brief: { day: string; createdAt: Date; body: ManagerBriefBody } | null }) {
  if (!brief) {
    return (
      <section className="card brief-card is-empty" aria-label="Morning brief">
        <div className="brief-head">
          <Icon name="sparkles" size={16} />
          <strong>Morning brief</strong>
        </div>
        <p className="brief-headline">
          The manager agent writes your first brief after 7 in the morning: what went out, what is stuck, and the few
          decisions only you can make.
        </p>
      </section>
    );
  }
  const { body } = brief;
  const section = (title: string, entries: string[], tone: string) =>
    entries.length > 0 && (
      <div className={`brief-part is-${tone}`}>
        <h3>{title}</h3>
        <ul>
          {entries.map((entry) => (
            <li key={entry}>{entry}</li>
          ))}
        </ul>
      </div>
    );
  return (
    <section className="card brief-card" aria-label="Morning brief">
      <div className="brief-head">
        <Icon name="sparkles" size={16} />
        <strong>Morning brief</strong>
        <span className="brief-when">
          from the manager agent ·{' '}
          {new Date(`${brief.day}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })}
        </span>
      </div>
      <p className="brief-headline">{body.headline}</p>
      {body.decisions.length > 0 && (
        <div className="brief-part is-ask">
          <h3>Needs you</h3>
          <ul>
            {body.decisions.map((decision) => (
              <li key={decision.ask}>
                {decision.brand ? <strong>{decision.brand}: </strong> : null}
                {decision.ask}
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="brief-grid">
        {section('Went well', body.wins, 'win')}
        {section('Stuck or broken', body.problems, 'problem')}
        {section('Today the agents will', body.plan, 'plan')}
      </div>
    </section>
  );
}
