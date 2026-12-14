import {
  AD_PLATFORMS,
  asObject,
  asStringArray,
  campaignIdea,
  can,
  checkCampaign,
  getCampaign,
  listAdAccounts,
  listApprovals,
  listCampaigns,
  listCreatives,
  type ValidationIssue,
} from '@baza/api/advertisements';
import {
  archiveCampaignAction,
  createCampaignAction,
  decideApprovalAction,
  launchCampaignAction,
  submitCampaignAction,
  updateCampaignAction,
} from './actions';
import { Back, StatusTag, adHref, day, money, type BrandLite } from './ads-ui';
import type { SectionProps } from './sections-core';
import { SubmitButton } from '../ui';

const EDITABLE = ['DRAFT', 'VALIDATION_REQUIRED', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED'];

type CampaignRow = Awaited<ReturnType<typeof getCampaign>>;
type Idea = Awaited<ReturnType<typeof campaignIdea>>;

function CampaignForm({
  brandId,
  back,
  accounts,
  creatives,
  campaign,
  idea,
}: {
  brandId: string;
  back: string;
  accounts: Awaited<ReturnType<typeof listAdAccounts>>;
  creatives: Awaited<ReturnType<typeof listCreatives>>;
  campaign?: CampaignRow;
  /** A campaign idea from the brainstormer: only prefills the form; a person still checks and saves it. */
  idea?: Idea | null;
}) {
  const platform = campaign?.platform ?? accounts[0]?.platform ?? 'META';
  const spec = AD_PLATFORMS[platform as keyof typeof AD_PLATFORMS] ?? AD_PLATFORMS.META;
  const ideaDetails = asObject(idea?.details);
  const audience = asObject(campaign?.audience ?? ideaDetails.audience);
  const ideaObjective = (spec.objectives as readonly string[]).includes(String(ideaDetails.objective)) ? String(ideaDetails.objective) : undefined;
  const checkedPlacements = asStringArray(campaign?.placements ?? ideaDetails.placements);
  return (
    <form action={campaign ? updateCampaignAction : createCampaignAction} className="form-grid">
      <Back value={back} />
      <input type="hidden" name="brandId" value={brandId} />
      {campaign && <input type="hidden" name="id" value={campaign.id} />}
      {idea && !campaign && <input type="hidden" name="ideaId" value={idea.id} />}
      <label>
        Ad account
        <select name="adAccountId" required defaultValue={campaign?.adAccountId ?? ''}>
          <option value="" disabled>
            Choose…
          </option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id} disabled={a.status === 'DISABLED'}>
              {a.name} · {a.platform} · {a.currency}
            </option>
          ))}
        </select>
      </label>
      <label>
        Campaign name
        <input type="text" name="name" required defaultValue={campaign?.name ?? idea?.title} />
      </label>
      <label>
        Objective
        <select name="objective" defaultValue={campaign?.objective ?? ideaObjective ?? spec.objectives[0]}>
          {spec.objectives.map((o) => (
            <option key={o} value={o}>
              {o.replace(/_/g, ' ').toLowerCase()}
            </option>
          ))}
        </select>
      </label>
      <label>
        Creative
        <select name="creativeId" defaultValue={campaign?.creativeId ?? ''}>
          <option value="">None yet</option>
          {creatives.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name} · {c.platform}
            </option>
          ))}
        </select>
      </label>
      <label>
        Countries (two-letter codes)
        <input type="text" name="countries" placeholder="LK, AE, GB" defaultValue={asStringArray(audience.countries).join(', ')} />
      </label>
      <label>
        Age from / to
        <span className="ads-pair">
          <input type="number" name="ageMin" min={13} max={65} defaultValue={audience.ageMin as number | undefined} aria-label="Age from" />
          <input type="number" name="ageMax" min={13} max={65} defaultValue={audience.ageMax as number | undefined} aria-label="Age to" />
        </span>
      </label>
      <label>
        Daily limit
        <input type="text" name="daily" required inputMode="decimal" defaultValue={campaign ? (campaign.dailyBudgetCents / 100).toFixed(2) : ''} />
      </label>
      <label>
        Total budget
        <input type="text" name="total" required inputMode="decimal" defaultValue={campaign ? (campaign.totalBudgetCents / 100).toFixed(2) : ''} />
      </label>
      <label>
        Start
        <input type="date" name="startAt" defaultValue={campaign?.startAt ? day(campaign.startAt) : ''} />
      </label>
      <label>
        End
        <input type="date" name="endAt" defaultValue={campaign?.endAt ? day(campaign.endAt) : ''} />
      </label>
      <fieldset className="ads-wide ads-checks">
        <legend>Placements (none = automatic)</legend>
        {spec.placements.map((p) => (
          <label key={p} className="ads-check">
            <input type="checkbox" name="placements" value={p} defaultChecked={checkedPlacements.includes(p)} /> {p.replace(/_/g, ' ').toLowerCase()}
          </label>
        ))}
      </fieldset>
      <p className="section-hint ads-wide">
        Amounts are in the ad account’s currency. {campaign?.approvedHash ? 'Saving any change cancels the current approval.' : ''}
        {idea && !campaign && typeof ideaDetails.budgetNote === 'string' && ideaDetails.budgetNote
          ? ` The idea suggested: ${ideaDetails.budgetNote}. That is only a suggestion; you set the amounts, and they need approval.`
          : ''}
      </p>
      <SubmitButton pendingLabel="Saving…">{campaign ? 'Save changes' : 'Save draft'}</SubmitButton>
    </form>
  );
}

function Issues({ issues }: { issues: ValidationIssue[] }) {
  if (issues.length === 0) return <p className="section-hint">No problems found.</p>;
  return (
    <ul className="ads-list">
      {issues.map((i, n) => (
        <li key={n}>
          <StatusTag status={i.severity === 'error' ? 'REJECTED' : 'PENDING'} label={i.severity === 'error' ? 'must fix' : 'before launch'} /> {i.message}
        </li>
      ))}
    </ul>
  );
}

export async function CampaignsSection({ actor, brands, brandId, back, sp }: SectionProps) {
  if (sp.campaign) return <CampaignDetail actor={actor} brands={brands} id={sp.campaign} back={back} />;
  const campaigns = await listCampaigns(actor, { brandId: brandId ?? undefined });
  const canEdit = can(actor, 'campaigns.edit');
  const [accounts, creatives] = brandId && canEdit ? await Promise.all([listAdAccounts(actor, brandId), listCreatives(actor, brandId)]) : [[], []];
  // An idea id in the address only prefills the form, and only for an idea of this brand.
  const idea = brandId && canEdit && sp.idea ? await campaignIdea(actor, sp.idea).catch(() => null) : null;
  const ideaForBrand = idea && idea.brandId === brandId ? idea : null;
  const ideaInfo = asObject(ideaForBrand?.details);
  return (
    <>
      {ideaForBrand && (
        <section className="card ads-idea-start" id="new-campaign">
          <p className="eyebrow">Starting from an AI campaign idea</p>
          <h2>{ideaForBrand.title}</h2>
          {typeof ideaInfo.angle === 'string' && ideaInfo.angle && (
            <p>
              <strong>Angle:</strong> {ideaInfo.angle}
            </p>
          )}
          <p className="section-hint">
            {ideaForBrand.body} The form below is filled in from the idea. Check every field and set the budget yourself; saving makes a draft, which still needs approval
            by someone other than you.
          </p>
        </section>
      )}
      <section className="card">
        <h2>Campaigns</h2>
        {campaigns.length === 0 ? (
          <p className="section-hint">No campaigns yet.</p>
        ) : (
          <div className="ads-table">
            <table>
              <thead>
                <tr>
                  <th>Campaign</th>
                  <th>Brand</th>
                  <th>Status</th>
                  <th>Total</th>
                  <th>Dates</th>
                </tr>
              </thead>
              <tbody>
                {campaigns.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <a href={adHref('campaigns', { brand: brandId, campaign: c.id })}>{c.name}</a>
                      {c.createdByAi && <span className="tag">AI draft</span>}
                    </td>
                    <td>{brands.find((b) => b.id === c.brandId)?.name}</td>
                    <td>
                      <StatusTag status={c.status} />
                    </td>
                    <td>{money(c.totalBudgetCents, c.currency)}</td>
                    <td>
                      {day(c.startAt)} → {day(c.endAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {canEdit &&
        (brandId ? (
          <section className="card">
            <h2>New campaign</h2>
            {accounts.length === 0 ? (
              <p className="section-hint">
                This brand has no ad account yet. <a href={adHref('accounts', { brand: brandId })}>Add one</a> first.
              </p>
            ) : (
              <>
                <p className="section-hint">
                  Saved as a draft. Nothing is sent to any platform. When it is ready, send it for approval; someone other than you approves it.
                </p>
                <CampaignForm brandId={brandId} back={back} accounts={accounts} creatives={creatives} idea={ideaForBrand} />
              </>
            )}
          </section>
        ) : (
          <section className="card">
            <p className="section-hint">Pick a brand above to start a new campaign.</p>
          </section>
        ))}
    </>
  );
}

async function CampaignDetail({ actor, brands, id, back }: { actor: SectionProps['actor']; brands: BrandLite[]; id: string; back: string }) {
  let c: CampaignRow;
  try {
    c = await getCampaign(actor, id);
  } catch {
    return (
      <section className="card empty-state">
        <p>That campaign was not found.</p>
      </section>
    );
  }
  const issues = await checkCampaign(actor, id);
  const canEdit = can(actor, 'campaigns.edit') && EDITABLE.includes(c.status) && !c.remoteCampaignId;
  const [accounts, creatives] = canEdit ? await Promise.all([listAdAccounts(actor, c.brandId), listCreatives(actor, c.brandId)]) : [[], []];
  const approvals = await listApprovals(actor, { brandId: c.brandId });
  const mine = approvals.filter((a) => a.subjectId === c.id);
  const audience = asObject(c.audience);
  return (
    <>
      <p>
        <a className="pill" href={adHref('campaigns', { brand: c.brandId })}>
          ← All campaigns
        </a>
      </p>
      <section className="card">
        <div className="ads-row-head">
          <h2>{c.name}</h2>
          <StatusTag status={c.status} />
          {c.createdByAi && <span className="tag">AI draft</span>}
          <span className="tag">version {c.configVersion}</span>
        </div>
        <dl className="ads-dl">
          <dt>Brand</dt>
          <dd>{brands.find((b) => b.id === c.brandId)?.name}</dd>
          <dt>Ad account</dt>
          <dd>
            {c.adAccount.name} · {c.adAccount.platform} <StatusTag status={c.adAccount.status} />
          </dd>
          <dt>Objective</dt>
          <dd>{c.objective.toLowerCase()}</dd>
          <dt>Creative</dt>
          <dd>{c.creative?.name ?? '–'}</dd>
          <dt>Audience</dt>
          <dd>
            {asStringArray(audience.countries).join(', ') || 'No countries'}
            {audience.ageMin || audience.ageMax ? ` · age ${audience.ageMin ?? 18}–${audience.ageMax ?? 65}` : ''}
          </dd>
          <dt>Budget</dt>
          <dd>
            {money(c.dailyBudgetCents, c.currency)} a day, {money(c.totalBudgetCents, c.currency)} in total · counts against {c.budgetPeriod}
          </dd>
          <dt>Dates</dt>
          <dd>
            {day(c.startAt)} → {day(c.endAt)}
          </dd>
          <dt>Approval</dt>
          <dd>{c.approvedHash && c.approvedHash === c.configHash ? `Approved for version ${c.approvedVersion}.` : 'Not approved in its current form.'}</dd>
          <dt>On the platform</dt>
          <dd>{c.remoteCampaignId ?? 'Not created. Nothing has been sent.'}</dd>
        </dl>
      </section>
      <section className="card">
        <h2>Checks</h2>
        <Issues issues={issues} />
        <div className="ads-actions">
          {can(actor, 'campaigns.edit') && ['DRAFT', 'VALIDATION_REQUIRED', 'REJECTED'].includes(c.status) && (
            <form action={submitCampaignAction}>
              <Back value={back} />
              <input type="hidden" name="id" value={c.id} />
              <SubmitButton pendingLabel="Sending…">Send for approval</SubmitButton>
            </form>
          )}
          {can(actor, 'campaigns.launch') && c.status === 'APPROVED' && (
            <form action={launchCampaignAction}>
              <Back value={back} />
              <input type="hidden" name="id" value={c.id} />
              <SubmitButton pendingLabel="Checking…">Create on platform (paused)</SubmitButton>
            </form>
          )}
          {can(actor, 'campaigns.edit') && !c.remoteCampaignId && c.status !== 'ARCHIVED' && (
            <form action={archiveCampaignAction}>
              <Back value={back} />
              <input type="hidden" name="id" value={c.id} />
              <SubmitButton className="secondary">Archive</SubmitButton>
            </form>
          )}
        </div>
        {c.status === 'APPROVED' && (
          <p className="section-hint">
            Creating campaigns on Meta is built in Phase 1. Until then the button runs every check and stops: nothing is sent and nothing is spent.
          </p>
        )}
      </section>
      {canEdit && (
        <section className="card">
          <details className="ads-more">
            <summary>Edit campaign</summary>
            <CampaignForm brandId={c.brandId} back={back} accounts={accounts} creatives={creatives} campaign={c} />
          </details>
        </section>
      )}
      {mine.length > 0 && (
        <section className="card">
          <h2>Approval history</h2>
          <ul className="ads-list">
            {mine.map((a) => (
              <li key={a.id}>
                <StatusTag status={a.status} /> version {a.configVersion} · asked by {a.requestedBy}
                {a.requestedByAi ? ' (AI)' : ''} on {day(a.createdAt)}
                {a.decidedBy ? ` · ${a.status.toLowerCase()} by ${a.decidedBy}` : ''}
                {a.decisionNote ? ` · “${a.decisionNote}”` : ''}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

// ── Approvals ───────────────────────────────────────────────────────────
const KIND_LABEL: Record<string, string> = {
  CAMPAIGN_LAUNCH: 'Campaign',
  BUDGET: 'Budget increase',
  CREATIVE: 'Creative',
  RECOMMENDATION: 'AI recommendation',
};

function Snapshot({ kind, snapshot }: { kind: string; snapshot: Record<string, unknown> }) {
  if (kind === 'BUDGET') {
    const s = snapshot as { level?: string; period?: string; platform?: string | null; currency?: string; approvedCents?: number; requestedCents?: number };
    return (
      <p className="section-hint">
        {s.level === 'ORG' ? 'Account-wide limit' : s.level === 'BRAND' ? 'Brand budget' : `${s.platform} allocation`} for {s.period}: from{' '}
        {money(s.approvedCents ?? 0, s.currency ?? 'USD')} to <strong>{money(s.requestedCents ?? 0, s.currency ?? 'USD')}</strong>
      </p>
    );
  }
  if (kind === 'CAMPAIGN_LAUNCH') {
    const s = snapshot as {
      name?: string;
      objective?: string;
      currency?: string;
      dailyBudgetCents?: number;
      totalBudgetCents?: number;
      startAt?: string | null;
      endAt?: string | null;
      adAccount?: { name?: string; externalAccountId?: string };
      creative?: { name?: string; existingPost?: boolean; primaryText?: string; destinationUrl?: string | null } | null;
      warnings?: string[];
      createdByAi?: boolean;
    };
    return (
      <dl className="ads-dl">
        <dt>Campaign</dt>
        <dd>
          {s.name} · {s.objective?.toLowerCase()} {s.createdByAi && <span className="tag">AI draft</span>}
        </dd>
        <dt>Ad account</dt>
        <dd>
          {s.adAccount?.name} ({s.adAccount?.externalAccountId})
        </dd>
        <dt>Money</dt>
        <dd>
          {money(s.dailyBudgetCents ?? 0, s.currency ?? 'USD')} a day, <strong>{money(s.totalBudgetCents ?? 0, s.currency ?? 'USD')} in total</strong>
        </dd>
        <dt>Dates</dt>
        <dd>
          {day(s.startAt)} → {day(s.endAt)}
        </dd>
        <dt>Creative</dt>
        <dd>
          {s.creative?.name ?? '–'}
          {s.creative?.existingPost ? ' (existing post, unchanged)' : s.creative?.primaryText ? `: “${s.creative.primaryText.slice(0, 120)}”` : ''}
        </dd>
        {s.creative?.destinationUrl && (
          <>
            <dt>Goes to</dt>
            <dd className="ads-ellipsis">{s.creative.destinationUrl}</dd>
          </>
        )}
        {s.warnings && s.warnings.length > 0 && (
          <>
            <dt>Notes</dt>
            <dd>{s.warnings.join(' ')}</dd>
          </>
        )}
      </dl>
    );
  }
  if (kind === 'RECOMMENDATION') {
    const s = snapshot as { issue?: string; action?: string; confidence?: string; risks?: string | null; evidence?: { type: string; id: string }[] };
    return (
      <dl className="ads-dl">
        <dt>Issue</dt>
        <dd>{s.issue}</dd>
        <dt>Suggests</dt>
        <dd>{s.action}</dd>
        <dt>Confidence</dt>
        <dd>{s.confidence?.toLowerCase()}</dd>
        {s.risks && (
          <>
            <dt>Risks</dt>
            <dd>{s.risks}</dd>
          </>
        )}
        <dt>Based on</dt>
        <dd>{(s.evidence ?? []).map((e) => `${e.type} ${e.id.slice(-6)}`).join(', ')}</dd>
      </dl>
    );
  }
  return null;
}

export async function ApprovalsSection({ actor, brands, brandId, back, sp }: SectionProps) {
  const status = sp.status === 'all' ? undefined : 'PENDING';
  const rows = await listApprovals(actor, { brandId: brandId ?? undefined, status });
  return (
    <>
      <nav className="ads-subtabs">
        <a href={adHref('approvals', { brand: brandId })} className={status ? 'is-current' : undefined}>
          Waiting
        </a>
        <a href={adHref('approvals', { brand: brandId, status: 'all' })} className={!status ? 'is-current' : undefined}>
          History
        </a>
      </nav>
      {rows.length === 0 ? (
        <section className="card empty-state">
          <p>{status ? 'Nothing is waiting for approval.' : 'No approvals yet.'}</p>
        </section>
      ) : (
        rows.map((r) => {
          const self = r.requestedBy === actor.id;
          return (
            <section className="card" key={r.id}>
              <div className="ads-row-head">
                <h2>{KIND_LABEL[r.kind] ?? r.kind}</h2>
                <StatusTag status={r.status} />
                <span className="tag">{r.brandId ? brands.find((b) => b.id === r.brandId)?.name : 'All brands'}</span>
              </div>
              <p className="section-hint">
                Asked by {r.requestedBy}
                {r.requestedByAi ? ' (AI)' : ''} on {day(r.createdAt)} · version {r.configVersion}
                {r.decidedBy ? ` · ${r.status.toLowerCase()} by ${r.decidedBy}${r.decisionNote ? `: “${r.decisionNote}”` : ''}` : ''}
              </p>
              <Snapshot kind={r.kind} snapshot={(r.snapshot ?? {}) as Record<string, unknown>} />
              {r.kind === 'CAMPAIGN_LAUNCH' && (
                <p>
                  <a href={adHref('campaigns', { brand: r.brandId, campaign: r.subjectId })}>Open the campaign →</a>
                </p>
              )}
              {r.status === 'PENDING' && (
                <div className="ads-decide">
                  {self && <p className="section-hint">You asked for this one, so normally someone else approves it.</p>}
                  <form action={decideApprovalAction} className="form-row">
                    <Back value={back} />
                    <input type="hidden" name="id" value={r.id} />
                    <input type="text" name="note" placeholder="Note (needed to reject)" aria-label="Note" />
                    <SubmitButton name="decision" value="APPROVED" pendingLabel="Saving…">
                      Approve
                    </SubmitButton>
                    <SubmitButton name="decision" value="REJECTED" className="secondary" pendingLabel="Saving…">
                      Reject
                    </SubmitButton>
                  </form>
                </div>
              )}
            </section>
          );
        })
      )}
    </>
  );
}
