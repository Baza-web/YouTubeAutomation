import type { guideView, MarketingGuide } from '@baza/api';
import { saveMarketingGuide, suggestMarketingGuide } from './actions';
import { GatedForm } from './gate';
import { Icon } from './icons';
import { SubmitButton } from './ui';

type View = Awaited<ReturnType<typeof guideView>>;

const FIELDS: Array<{ name: keyof MarketingGuide; label: string; hint?: string; rows: number }> = [
  { name: 'what', label: 'What you sell', rows: 3 },
  { name: 'who', label: 'Who it is for', rows: 3 },
  { name: 'instead', label: 'What people do without you', rows: 3 },
  { name: 'core', label: 'The one thing to remember', rows: 2 },
  { name: 'facts', label: 'Facts the writers may state', hint: 'Only what you can prove. One per line.', rows: 5 },
  { name: 'unproven', label: 'Never claim', hint: 'Not proven, or not yours to say. One per line.', rows: 5 },
  { name: 'avoidWords', label: 'Words to leave out', hint: 'One word or phrase per line.', rows: 6 },
  { name: 'film', label: 'What to film next', hint: 'For your team. One per line.', rows: 6 },
  { name: 'questions', label: 'Still open', hint: 'Only you can answer these. One per line.', rows: 4 },
];

/** What this brand is and may claim (agents/marketing-guide.ts). The writers read it once a person has saved it. */
export function GuidePanel({ brandId, view, updated }: { brandId: string; view: View; updated: string | null }) {
  const { guide, draft, flagged } = view;
  const shown = draft ?? guide;
  const state = draft ? (guide ? 'new suggestion to check' : 'waiting for you') : guide ? 'in use' : 'being prepared';
  return (
    <details className="taste-fold" id="guide">
      <summary>
        <Icon name="text" size={15} />
        <span>Marketing guide: what every writer follows</span>
        <span className="taste-count">{state}</span>
        <Icon name="chevron" size={14} className="taste-chevron" />
      </summary>
      <div className="taste-body">
        {draft && (
          <p>
            This is a suggestion. Correct anything that is wrong, then save it.{' '}
            {guide ? 'Your saved guide stays in use until then.' : 'No writer uses it before that.'}
          </p>
        )}
        {!shown && <p>A first suggestion is written within a day. You can also fill it in yourself.</p>}
        {flagged.length > 0 && (
          <div className="memory-list">
            <strong>
              {flagged.length} {flagged.length === 1 ? 'video uses' : 'videos use'} words from your list
            </strong>
            <ul>
              {flagged.slice(0, 5).map((item) => (
                <li key={item.id}>
                  <a href={`#item-${item.id}`}>{item.topic}</a>: {item.words.join(', ')}
                </li>
              ))}
            </ul>
          </div>
        )}
        <GatedForm need="setup" action={saveMarketingGuide} className="guide-form" key={JSON.stringify(shown)}>
          <input type="hidden" name="brandId" value={brandId} />
          {FIELDS.map((field) => {
            const value = shown?.[field.name];
            return (
              <label key={field.name}>
                <span>{field.label}</span>
                {field.hint && <small>{field.hint}</small>}
                <textarea name={field.name} rows={field.rows} defaultValue={Array.isArray(value) ? value.join('\n') : value} required={field.name === 'what'} />
              </label>
            );
          })}
          <SubmitButton pendingLabel="Saving…">{draft ? 'Save and use this guide' : 'Save guide'}</SubmitButton>
        </GatedForm>
        <GatedForm need="setup" action={suggestMarketingGuide}>
          <input type="hidden" name="brandId" value={brandId} />
          <SubmitButton className="ghost" pendingLabel="Writing… up to 2 minutes">
            Suggest a new one
          </SubmitButton>
        </GatedForm>
        <p className="taste-note">
          {updated ? `Saved ${updated}. ` : ''}Used for new captions, replies, comments and ad words on this brand only. Every post still waits
          for your approval.
        </p>
      </div>
    </details>
  );
}
