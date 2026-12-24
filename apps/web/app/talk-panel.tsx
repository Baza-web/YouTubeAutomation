import type { EngagementTask } from '@prisma/client';
import { draftOutreachFromLink, postEngagement, setAutoEngage, settleEngagement } from './actions';
import { CopyText } from './copy-text';
import { GatedForm } from './gate';
import { Icon } from './icons';
import { SubmitButton } from './ui';

const PLATFORM_LABEL: Record<string, string> = { YOUTUBE: 'YouTube', INSTAGRAM: 'Instagram', FACEBOOK: 'Facebook' };

/** Whether the app itself posts this draft (the owner's press), or the owner posts it by hand. */
function postedByApp(task: Pick<EngagementTask, 'kind' | 'platform' | 'channelId'>): boolean {
  return task.kind === 'REPLY' || (task.platform === 'YOUTUBE' && !!task.channelId);
}

function safeUrl(url: string | null): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function TaskCard({ task, brandId }: { task: EngagementTask; brandId: string }) {
  const fieldId = `talk-text-${task.id}`;
  const byApp = postedByApp(task);
  const open = safeUrl(task.targetUrl);
  const where = PLATFORM_LABEL[task.platform] ?? task.platform;
  return (
    <li className="talk-card" data-platform={task.platform}>
      <div className="talk-head">
        <span className="talk-platform">{where}</span>
        <span className="talk-what">
          {task.kind === 'REPLY'
            ? `${task.targetAuthor ? `${task.targetAuthor} commented` : 'New comment'}${task.postTitle ? ` on "${task.postTitle}"` : ''}`
            : `${task.targetAuthor ? `${task.targetAuthor}'s post` : 'Their post'}`}
        </span>
      </div>
      <blockquote className="talk-quote">{task.targetText}</blockquote>
      {task.status === 'FAILED' && task.error && <p className="talk-error">Last try did not go through: {task.error}</p>}
      {task.reviewVerdict === 'POST' && task.status === 'DRAFT' && (
        <p className="talk-review">
          <Icon name="check" size={13} /> Review agent: approved{task.reviewNote ? ` — ${task.reviewNote}` : ''}. {task.kind === 'REPLY' ? 'Goes out within the hour.' : 'Goes out in one of your best hours.'}
        </p>
      )}
      <GatedForm need="approve" action={postEngagement} className="talk-form">
        <input type="hidden" name="brandId" value={brandId} />
        <input type="hidden" name="taskId" value={task.id} />
        <label className="sr-only" htmlFor={fieldId}>
          {task.kind === 'REPLY' ? 'Your reply' : 'Your comment'}
        </label>
        <textarea id={fieldId} name="text" rows={5} defaultValue={task.draft} maxLength={task.platform === 'INSTAGRAM' ? 300 : 500} />
        <div className="talk-actions">
          {byApp ? (
            <SubmitButton pendingLabel="Posting…">
              {task.kind === 'REPLY' ? 'Post reply' : 'Post comment'}
            </SubmitButton>
          ) : (
            <CopyText fieldId={fieldId} label="Copy comment" />
          )}
          {open && (
            <a className="button secondary" href={open} target="_blank" rel="noopener noreferrer">
              Open post
            </a>
          )}
        </div>
      </GatedForm>
      <div className="talk-actions talk-settle">
        {!byApp && (
          <GatedForm need="approve" action={settleEngagement}>
            <input type="hidden" name="brandId" value={brandId} />
            <input type="hidden" name="taskId" value={task.id} />
            <input type="hidden" name="outcome" value="DONE_BY_HAND" />
            <SubmitButton className="ghost">I posted it</SubmitButton>
          </GatedForm>
        )}
        <GatedForm need="approve" action={settleEngagement}>
          <input type="hidden" name="brandId" value={brandId} />
          <input type="hidden" name="taskId" value={task.id} />
          <input type="hidden" name="outcome" value="SKIPPED" />
          <SubmitButton className="ghost">Skip</SubmitButton>
        </GatedForm>
      </div>
    </li>
  );
}

/**
 * Human Studio: the engagement agent's drafts. Replies to comments on the
 * brand's own posts, and comments for related posts by others. Nothing here
 * is posted until the owner presses that draft's own button.
 */
export function TalkPanel({
  brandId,
  open: openTasks,
  recent,
  outreachToday,
  outreachCap,
  autoEngage,
  autoPerDay,
}: {
  brandId: string;
  open: EngagementTask[];
  recent: EngagementTask[];
  outreachToday: number;
  outreachCap: number;
  autoEngage: boolean;
  autoPerDay: number;
}) {
  const replies = openTasks.filter((task) => task.kind === 'REPLY');
  const outreach = openTasks.filter((task) => task.kind === 'OUTREACH');
  return (
    <details className="taste-fold talk-fold" id="talk" open={openTasks.length > 0}>
      <summary>
        <Icon name="users" size={15} />
        <span>Talk with people</span>
        <span className="taste-count">
          {replies.length} repl{replies.length === 1 ? 'y' : 'ies'} · {outreach.length} comment{outreach.length === 1 ? '' : 's'} waiting
        </span>
        <Icon name="chevron" size={14} className="taste-chevron" />
      </summary>
      <div className="taste-body">
        <p className="taste-note">
          The agent drafts. You (or the review agent, if it is on) decide: edit any draft, then press its button — only
          that one is posted, from this brand&apos;s own account. Comments on other people&apos;s Instagram and Facebook posts are always posted by you
          (copy, open, paste), because automated comments there get accounts blocked.
        </p>

        <GatedForm need="own" action={setAutoEngage} className={`talk-auto${autoEngage ? ' on' : ''}`}>
          <input type="hidden" name="brandId" value={brandId} />
          <input type="hidden" name="on" value={autoEngage ? '0' : '1'} />
          <div>
            <strong>Review agent {autoEngage ? 'is on' : 'is off'}</strong>
            <p>
              {autoEngage
                ? `It checks every draft, puts weak ones aside, and posts the good ones for you: replies within the hour, and up to ${autoPerDay} YouTube comments a day, one at a time, in your best hours. Instagram and Facebook comments on other people's posts stay copy-and-post by you.`
                : 'Switch it on to have an agent check every draft and post the good ones for you in your best hours. Until then, nothing is posted unless you press its button.'}
            </p>
          </div>
          <SubmitButton className={autoEngage ? 'ghost' : ''} pendingLabel={autoEngage ? 'Turning off…' : 'Turning on…'}>
            {autoEngage ? 'Turn off' : 'Turn on'}
          </SubmitButton>
        </GatedForm>

        <h4 className="talk-section">Replies to comments on your posts</h4>
        {replies.length ? (
          <ul className="talk-list">{replies.map((task) => <TaskCard key={task.id} task={task} brandId={brandId} />)}</ul>
        ) : (
          <p className="talk-empty">No new comments waiting for a reply.</p>
        )}

        <h4 className="talk-section">
          Comments on related posts
          <span className="talk-cap">
            {outreachToday} of {outreachCap} YouTube comments posted today
          </span>
        </h4>
        {outreach.length ? (
          <ul className="talk-list">{outreach.map((task) => <TaskCard key={task.id} task={task} brandId={brandId} />)}</ul>
        ) : (
          <p className="talk-empty">Nothing waiting. Once a day the agent finds new YouTube videos about your niche by other channels.</p>
        )}

        <GatedForm need="edit" action={draftOutreachFromLink} className="talk-link-form">
          <input type="hidden" name="brandId" value={brandId} />
          <strong>Found a post worth commenting on?</strong>
          <label>
            Post link (Instagram, Facebook or YouTube)
            <input type="url" name="link" required placeholder="https://www.instagram.com/reel/…" inputMode="url" />
          </label>
          <label>
            What it shows, in a few words
            <input type="text" name="about" required maxLength={300} placeholder="A jeweller setting a blue sapphire in gold" />
          </label>
          <SubmitButton className="secondary" pendingLabel="Drafting…">
            Draft a comment
          </SubmitButton>
        </GatedForm>

        {recent.length > 0 && (
          <>
            <h4 className="talk-section">Lately</h4>
            <ul className="talk-recent">
              {recent.map((task) => (
                <li key={task.id}>
                  <span className="talk-platform">{PLATFORM_LABEL[task.platform] ?? task.platform}</span>
                  <span>{task.status !== 'POSTED' ? 'Posted by hand' : task.postedBy === 'AGENT' ? 'Posted by the review agent' : 'Posted'}:</span> <span className="talk-recent-text">{task.draft}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </details>
  );
}
