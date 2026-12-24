import type { trendsView } from '@baza/api';
import { loadTrendClip, regenerateCaption } from './actions';
import { Icon } from './icons';
import { GatedForm } from './gate';
import { SubmitButton } from './ui';

type View = Awaited<ReturnType<typeof trendsView>>;

const count = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });

/** What works in the niche now, and which of the brand's own clips suit it (agents/trend-scout.ts). */
export function TrendsPanel({ brandId, view, note, updated }: { brandId: string; view: View; note: string | null; updated: string | null }) {
  const { trends } = view;
  return (
    <details className="taste-fold" id="trends">
      <summary>
        <Icon name="chart" size={15} />
        <span>Trend scout — what works in your niche now</span>
        <span className="taste-count">{trends.length ? `${trends.length} ${trends.length === 1 ? 'idea' : 'ideas'}` : view.at ? 'nothing new this week' : note ? 'no ideas yet' : 'first look today'}</span>
        <Icon name="chevron" size={14} className="taste-chevron" />
      </summary>
      <div className="taste-body">
        {trends.length === 0 && <p>{note ?? 'Once a week it looks for short videos in your niche that did far better than usual, and matches the idea to your own clips. The first look is within a day.'}</p>}
        {trends.map((trend) => (
          <section className="trend" key={trend.title}>
            <h4>{trend.title}</h4>
            <p>{trend.why}</p>
            <p>
              <strong>Try it:</strong> {trend.how}
            </p>
            <ul className="trend-videos">
              {trend.videos.map((video) => (
                <li key={video.videoId}>
                  <a href={`https://www.youtube.com/watch?v=${encodeURIComponent(video.videoId)}`} target="_blank" rel="noreferrer">
                    {video.title}
                  </a>
                  <small>
                    {video.channel ? `${video.channel} · ` : ''}
                    {count.format(video.views)} views, {count.format(video.beat)} times its usual
                  </small>
                </li>
              ))}
            </ul>
            {trend.clips.length > 0 && <strong>Your clips for this</strong>}
            {trend.clips.map((clip) => (
              <div className="trend-clip" key={clip.id}>
                <div>
                  {clip.itemId ? <a href={`#item-${clip.itemId}`}>{clip.about}</a> : <span>{clip.about}</span>}
                  {clip.fit && <small>{clip.fit}</small>}
                </div>
                {clip.state === 'WAITING' && clip.itemId && (
                  <GatedForm need="edit" action={regenerateCaption}>
                    <input type="hidden" name="id" value={clip.itemId} />
                    <input type="hidden" name="notes" value={`Keep every fact that is in the caption now and add none. Write it along this idea: ${trend.how}`} />
                    <SubmitButton className="ghost" pendingLabel="Rewriting…">
                      Rewrite caption this way
                    </SubmitButton>
                  </GatedForm>
                )}
                {clip.state === 'READY' && (
                  <GatedForm need="edit" action={loadTrendClip}>
                    <input type="hidden" name="brandId" value={brandId} />
                    <input type="hidden" name="clipId" value={clip.id} />
                    <SubmitButton className="ghost" pendingLabel="Moving up…">
                      Load this one next
                    </SubmitButton>
                  </GatedForm>
                )}
                {clip.state === 'NEXT' && <small className="trend-next">Next in line</small>}
              </div>
            ))}
            {trend.film && (
              <p>
                <strong>Film this:</strong> {trend.film}
              </p>
            )}
          </section>
        ))}
        <p className="taste-note">
          {updated ? `Looked ${updated}${view.looked ? ` at ${view.looked} videos` : ''}. ` : ''}It looks once a week and reads titles and view counts, not the videos themselves, so open one
          before you follow an idea. Take the idea, never their footage or wording. Nothing changes until you press a button, and every video still waits for your approval.
        </p>
      </div>
    </details>
  );
}
