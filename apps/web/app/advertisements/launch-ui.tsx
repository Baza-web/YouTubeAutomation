import type { LaunchView } from '@baza/api/advertisements';
import { launchCampaignAction } from './actions';
import { Back } from './ads-ui';
import { SubmitButton } from '../ui';

/**
 * The last step for an approved ad: create it on Meta, paused. Shows the
 * steps as they are done and, if it stopped part-way, a button that carries
 * on from there. Turning the ad on is always done by a person in Ads Manager.
 */
export function LaunchPanel({
  campaign,
  launch,
  canLaunch,
  back,
}: {
  campaign: { id: string; status: string; platform: string };
  launch: LaunchView | null;
  canLaunch: boolean;
  back: string;
}) {
  if (campaign.platform !== 'META') return null;
  if (!launch) {
    if (campaign.status !== 'APPROVED') return null;
    return (
      <div className="adl-panel">
        <p className="ads-muted">
          Approved. The last step makes it on the brand&apos;s Meta ad account <strong>paused</strong>: campaign, ad set, photo or video, and ad. Nothing runs or
          spends until someone turns it on in Meta Ads Manager, and Meta can never spend more than the approved total.
        </p>
        {canLaunch ? (
          <LaunchButton id={campaign.id} back={back} label="Create on Meta (paused)" />
        ) : (
          <p className="ads-muted">Someone who can launch campaigns does this step.</p>
        )}
      </div>
    );
  }

  const button =
    launch.status === 'WAITING_MEDIA' ? 'Continue' : launch.status === 'FAILED' ? 'Try again' : launch.status === 'CHECK_NEEDED' ? 'Check again' : null;
  return (
    <div className="adl-panel">
      <ol className="adl-steps" aria-label="Creating on Meta">
        {launch.steps.map((s) => (
          <li key={s.key} className={s.done ? 'is-done' : s.current ? 'is-current' : ''}>
            <span aria-hidden="true">{s.done ? '✓' : s.current ? '•' : '○'}</span> {s.label}
          </li>
        ))}
      </ol>
      {launch.status === 'DONE' && (
        <p className="notice-banner adl-banner" role="status">
          Made on Meta, paused. Nothing runs and nothing is spent until someone turns it on in Ads Manager.
        </p>
      )}
      {launch.status === 'RUNNING' && <p className="ads-muted">Being created now. Reload this page in a minute.</p>}
      {launch.note && launch.status !== 'DONE' && (
        <p className={`${launch.status === 'WAITING_MEDIA' ? 'info-banner' : 'error-banner'} adl-banner`} role="status">
          {launch.note}
        </p>
      )}
      <div className="ads-actions">
        {launch.adsManagerUrl && (
          <a className="button secondary" href={launch.adsManagerUrl} target="_blank" rel="noopener noreferrer">
            Open in Meta Ads Manager
          </a>
        )}
        {button && canLaunch && <LaunchButton id={campaign.id} back={back} label={button} />}
      </div>
      {launch.status === 'FAILED' && (
        <p className="ads-muted">Trying again carries on from the step that stopped. Anything already made on Meta is found again, never made twice.</p>
      )}
    </div>
  );
}

function LaunchButton({ id, back, label }: { id: string; back: string; label: string }) {
  return (
    <form action={launchCampaignAction}>
      <Back value={back} />
      <input type="hidden" name="id" value={id} />
      <SubmitButton pendingLabel="Working with Meta… (up to a minute)">{label}</SubmitButton>
    </form>
  );
}
