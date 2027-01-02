import { AD_AGENT_INFO, agentBrandSettings, agentOverview, asObject, asStringArray, brandAgentBoard, can, type AdAgent, type InsightSource } from '@baza/api/advertisements';
import { agentSettingsAction, decideInsightAction, runAgentAction } from './actions';
import { Back, StatusTag, adHref, day } from './ads-ui';
import type { SectionProps } from './sections-core';
import { SubmitButton } from '../ui';
import { Icon } from '../icons';
import { OpenCards } from '../open-cards';

/**
 * The AI agents: an ad-account reviewer, a performance coach (on the numbers
 * synced from Meta), a best-practices researcher, a competitor scout and a
 * campaign brainstormer, per brand. They write
 * advice only. A campaign idea can prefill a draft, which a person checks
 * and saves and which then goes through the normal approval.
 */

const usd = (cents: number) => `USD ${(cents / 100).toFixed(2)}`;

function when(d: Date | null | undefined): string {
  if (!d) return 'never';
  const mins = Math.round((Date.now() - new Date(d).getTime()) / 60_000);
  if (mins < 2) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  if (mins < 48 * 60) return `${Math.round(mins / 60)} h ago`;
  return day(d);
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

function objectiveLabel(v: unknown): string {
  if (typeof v !== 'string' || !v) return 'N/A';
  const t = v.replace(/^OUTCOME_/, '').replace(/_/g, ' ').toLowerCase();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

function Sources({ sources }: { sources: InsightSource[] }) {
  const links = sources.filter((s) => typeof s.url === 'string' && /^https?:\/\//.test(s.url));
  const facts = sources.filter((s) => s.fact);
  if (!links.length && !facts.length) return null;
  return (
    <div className="ads-sources">
      {links.length > 0 && (
        <p>
          <span className="ads-muted">Sources: </span>
          {links.map((s, i) => (
            <span key={s.url}>
              {i > 0 && ' · '}
              <a href={s.url} target="_blank" rel="noopener noreferrer nofollow">
                {hostOf(s.url!)}
              </a>
            </span>
          ))}
        </p>
      )}
      {facts.length > 0 && (
        <details>
          <summary>What this is based on ({facts.length})</summary>
          <ul className="ads-list">
            {facts.map((s, i) => (
              <li key={i}>{s.fact}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function priorityTone(p: string) {
  return p === 'HIGH' ? 'FAILED' : p === 'LOW' ? 'DISABLED' : 'PENDING';
}

export async function AgentsSection(props: SectionProps) {
  return props.brandId ? <BrandAgents {...props} brandId={props.brandId} /> : <AgentsOverview {...props} />;
}

async function AgentsOverview({ actor }: SectionProps) {
  const o = await agentOverview(actor);
  return (
    <>
      <section className="card">
        <h2>Brands</h2>
        <div className="ads-table">
          <table>
            <thead>
              <tr>
                <th>Brand</th>
                {(Object.keys(AD_AGENT_INFO) as AdAgent[]).map((a) => (
                  <th key={a}>{AD_AGENT_INFO[a].label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {o.brands.map((b) => (
                <tr key={b.id}>
                  <td>
                    <a href={adHref('agents', { brand: b.id })}>{b.name}</a>
                    {!b.enabled && <span className="tag">off</span>}
                  </td>
                  {b.agents.map((a) => (
                    <td key={a.agent}>
                      {a.last ? (
                        <>
                          <StatusTag status={a.last.status} /> <span className="ads-muted">{when(a.last.startedAt)}</span>
                        </>
                      ) : (
                        <span className="ads-muted">not run yet</span>
                      )}
                      {a.unread > 0 && <span className="tag">{a.unread} new</span>}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section className="card">
        <h2>Your advertising helpers</h2>
        <p className="section-hint">
          Five AI agents look after each brand. They only give advice: they cannot approve, launch or pause anything, change a budget or spend money. You decide
          what to use. Each brand is refreshed about every {o.intervalDays} days, the performance coach every {o.perfIntervalDays} days once a brand has numbers
          synced from Meta (see Running ads), or press “Run now” on a brand.
        </p>
        <div className="ads-agent-grid">
          {(Object.keys(AD_AGENT_INFO) as AdAgent[]).map((a) => (
            <details key={a} className="ads-agent-tile">
              <summary>
                <strong>{AD_AGENT_INFO[a].label}</strong>
                <Icon name="chevron" size={14} className="fold-chevron" />
              </summary>
              <span>{AD_AGENT_INFO[a].what}</span>
              {AD_AGENT_INFO[a].usesWeb && <span className="tag">searches the web</span>}
            </details>
          ))}
        </div>
        <p className="section-hint">
          Last 30 days: {o.runs30d} run{o.runs30d === 1 ? '' : 's'}, about {usd(o.cost30dCents)} of AI use (an estimate from list prices). Today: {o.runsToday} of{' '}
          {o.dailyLimit} runs allowed.
        </p>
        {!o.aiAvailable && <p className="section-hint">No AI key is set on this server, so only the built-in checks of the account reviewer and the performance coach can run.</p>}
      </section>
    </>
  );
}

async function BrandAgents({ actor, brands, brandId, back }: SectionProps & { brandId: string }) {
  const [board, settings] = await Promise.all([brandAgentBoard(actor, brandId), agentBrandSettings(actor, brandId)]);
  const name = brands.find((b) => b.id === brandId)?.name ?? 'This brand';
  const canRun = can(actor, 'ai.recommend');
  const canSet = can(actor, 'settings.manage');
  return (
    <>
      <OpenCards />
      {board.map(({ agent, info, runs, insights }) => {
        const last = runs[0];
        const fresh = insights.filter((i) => i.status === 'NEW').length;
        return (
          <details className="card fold-card" key={agent} id={agent.toLowerCase()}>
            <summary className="ads-row-head fold-line">
              <h2>{info.label}</h2>
              {last && <StatusTag status={last.status} />}
              <span className="ads-muted">{last ? when(last.startedAt) : 'not run yet'}</span>
              {fresh > 0 && <span className="fold-pill">{fresh} new</span>}
              <Icon name="chevron" size={14} className="fold-chevron" />
            </summary>
            <p className="section-hint">
              {info.what} {info.usesWeb && <span className="tag">searches the web</span>}
            </p>
            <p className="ads-muted ads-run-line">
              {last
                ? `Last run ${when(last.startedAt)} (${last.trigger === 'MANUAL' ? 'asked by a person' : 'on schedule'}). ${last.note ?? ''}${last.costCents ? ` About ${usd(last.costCents)}.` : ''}`
                : 'Not run yet.'}
            </p>
            {canRun && (
              <form action={runAgentAction} className="ads-actions">
                <Back value={`${back}#${agent.toLowerCase()}`} />
                <input type="hidden" name="brandId" value={brandId} />
                <input type="hidden" name="agent" value={agent} />
                <SubmitButton className="secondary" pendingLabel={info.usesWeb ? 'Researching… (up to 2 minutes)' : 'Working…'} disabled={last?.status === 'RUNNING'}>
                  Run now
                </SubmitButton>
              </form>
            )}
            {insights.length === 0 ? (
              <p className="section-hint">Nothing yet.</p>
            ) : (
              <ul className="ads-insights">
                {insights.map((i) => {
                  const d = asObject(i.details);
                  const aud = asObject(d.audience);
                  return (
                    <li key={i.id} className={`ads-insight${i.status === 'SAVED' ? ' is-saved' : ''}`}>
                      <div className="ads-row-head">
                        <h3>{i.title}</h3>
                        <StatusTag status={priorityTone(i.priority)} label={i.priority.toLowerCase()} />
                        {i.status === 'SAVED' && <StatusTag status="APPROVED" label="kept" />}
                        {i.status === 'USED' && <StatusTag status="ARCHIVED" label="draft made" />}
                        {d.fromAppChecks === true && <span className="tag">app check</span>}
                      </div>
                      {typeof d.angle === 'string' && d.angle && (
                        <p>
                          <strong>Angle:</strong> {d.angle}
                        </p>
                      )}
                      <p>{i.body}</p>
                      {typeof d.opportunity === 'string' && d.opportunity && (
                        <p>
                          <strong>Room for {name}:</strong> {d.opportunity}
                        </p>
                      )}
                      {i.kind === 'CAMPAIGN_IDEA' && (
                        <dl className="ads-dl">
                          <dt>Objective</dt>
                          <dd>{objectiveLabel(d.objective)}</dd>
                          <dt>Who</dt>
                          <dd>
                            {asStringArray(aud.countries).join(', ') || 'Any country'} · ages {String(aud.ageMin ?? 18)}–{String(aud.ageMax ?? 65)}
                            {asStringArray(aud.interests).length ? ` · ${asStringArray(aud.interests).join(', ')}` : ''}
                          </dd>
                          <dt>Where</dt>
                          <dd>{asStringArray(d.placements).map((p) => p.replace(/_/g, ' ').toLowerCase()).join(', ') || 'automatic'}</dd>
                          <dt>Content</dt>
                          <dd>{asStringArray(d.assetNames).join(', ') || 'None picked yet: make or pick content for it'}</dd>
                          <dt>Test budget</dt>
                          <dd>{typeof d.budgetNote === 'string' && d.budgetNote ? `${d.budgetNote} (suggestion only)` : 'N/A'}</dd>
                          {typeof d.risks === 'string' && d.risks && (
                            <>
                              <dt>Watch out</dt>
                              <dd>{d.risks}</dd>
                            </>
                          )}
                        </dl>
                      )}
                      <Sources sources={(i.sources as unknown as InsightSource[]) ?? []} />
                      <div className="ads-actions">
                        {i.kind === 'CAMPAIGN_IDEA' && i.status !== 'USED' && can(actor, 'campaigns.edit') && (
                          <a className="pill ads-pill-strong" href={`${adHref('campaigns', { brand: brandId, idea: i.id })}#new-campaign`}>
                            Start a draft from this
                          </a>
                        )}
                        {i.status !== 'USED' && (
                          <form action={decideInsightAction}>
                            <Back value={`${back}#${agent.toLowerCase()}`} />
                            <input type="hidden" name="id" value={i.id} />
                            <input type="hidden" name="decision" value={i.status === 'SAVED' ? 'NEW' : 'SAVED'} />
                            <SubmitButton className="secondary">{i.status === 'SAVED' ? 'Unkeep' : 'Keep'}</SubmitButton>
                          </form>
                        )}
                        <form action={decideInsightAction}>
                          <Back value={`${back}#${agent.toLowerCase()}`} />
                          <input type="hidden" name="id" value={i.id} />
                          <input type="hidden" name="decision" value="DISMISSED" />
                          <SubmitButton className="secondary">Dismiss</SubmitButton>
                        </form>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </details>
        );
      })}

      <section className="card">
        <div className="ads-row-head">
          <h2>What the agents should know about {name}</h2>
          {!settings.enabled && <StatusTag status="DISABLED" label="paused" />}
        </div>
        <p className="section-hint">
          Advice only. Nothing here changes a campaign, a budget or an approval. Research items link to the pages they came from; account advice shows the records it is
          based on. Anything without a source is thrown away.
        </p>
        {canSet && (
          <form action={agentSettingsAction} className="form-grid">
            <Back value={back} />
            <input type="hidden" name="brandId" value={brandId} />
            <label className="ads-wide">
              Notes for the agents (markets, products, goals)
              <textarea name="focus" rows={2} maxLength={1000} defaultValue={settings.focus} placeholder="e.g. Sri Lanka and UAE buyers, bridal season, certified sapphires" />
            </label>
            <label className="ads-check">
              <input type="checkbox" name="enabled" defaultChecked={settings.enabled} /> Run on the schedule
            </label>
            <SubmitButton className="secondary" pendingLabel="Saving…">
              Save
            </SubmitButton>
          </form>
        )}
      </section>
    </>
  );
}
