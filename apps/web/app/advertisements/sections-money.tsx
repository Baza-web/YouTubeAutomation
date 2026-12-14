import {
  AD_PLATFORMS,
  AD_PLATFORM_KEYS,
  LEAD_STAGES,
  budgetAlerts,
  budgetSummary,
  can,
  getAdSettings,
  getLead,
  isPeriod,
  listAdAccounts,
  listCampaigns,
  listInvoices,
  listLeads,
  listRecommendations,
  periodOf,
  reconciliation,
  seesAllBrands,
} from '@baza/api/advertisements';
import { assignLeadAction, captureLeadAction, leadNoteAction, leadStageAction, recordInvoiceAction, recordSpendAction, setBudgetAction } from './actions';
import { Back, NA, StatusTag, adHref, day, money, type BrandLite } from './ads-ui';
import type { SectionProps } from './sections-core';
import { SubmitButton } from '../ui';

function periodFrom(sp: Record<string, string | undefined>) {
  return sp.period && isPeriod(sp.period) ? sp.period : periodOf(new Date());
}

function shiftPeriod(period: string, by: number) {
  const d = new Date(`${period}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + by);
  return periodOf(d);
}

function PeriodNav({ section, brandId, period }: { section: 'budgets' | 'billing'; brandId: string | null; period: string }) {
  return (
    <nav className="ads-subtabs" aria-label="Month">
      <a href={adHref(section, { brand: brandId, period: shiftPeriod(period, -1) })}>← {shiftPeriod(period, -1)}</a>
      <a className="is-current" aria-current="page" href={adHref(section, { brand: brandId, period })}>
        {period}
      </a>
      <a href={adHref(section, { brand: brandId, period: shiftPeriod(period, 1) })}>{shiftPeriod(period, 1)} →</a>
    </nav>
  );
}

const nameOf = (brands: BrandLite[], id: string | null) => (id ? brands.find((b) => b.id === id)?.name ?? '–' : 'Account-wide');

// ── Budgets ─────────────────────────────────────────────────────────────
export async function BudgetsSection({ actor, brands, brandId, back, sp }: SectionProps) {
  const period = periodFrom(sp);
  const lines = await budgetSummary(actor, period, brandId ?? undefined);
  const alerts = await budgetAlerts(actor, period);
  const canRequest = can(actor, 'budgets.request');
  return (
    <>
      <PeriodNav section="budgets" brandId={brandId} period={period} />
      <section className="card">
        <h2>Budgets for {period}</h2>
        <p className="section-hint">
          Account-wide limit → brand budget → platform allocation → campaigns. Each level can only be approved within the level above it.
          Spend is what has been recorded; until something is recorded it shows N/A.
        </p>
        {lines.length === 0 ? (
          <p className="section-hint">No budgets for this month yet.</p>
        ) : (
          <div className="ads-table">
            <table>
              <thead>
                <tr>
                  <th>Level</th>
                  <th>Planned</th>
                  <th>Requested</th>
                  <th>Approved</th>
                  <th>Committed</th>
                  <th>Spent</th>
                  <th>Left</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((l) => (
                  <tr key={l.id}>
                    <td>
                      {l.level === 'ORG' ? 'Account-wide' : nameOf(brands, l.brandId)}
                      {l.platform ? ` · ${l.platform}` : ''}
                      {l.pendingApproval && <StatusTag status="PENDING" label="waiting" />}
                    </td>
                    <td>{money(l.planned, l.currency)}</td>
                    <td>{money(l.requested, l.currency)}</td>
                    <td>{money(l.approved, l.currency)}</td>
                    <td>{money(l.committed, l.currency)}</td>
                    <td>{l.spent === null ? <NA /> : money(l.spent, l.currency)}</td>
                    <td>{money(l.remaining, l.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {alerts.length > 0 && (
          <ul className="ads-list">
            {alerts.map((a) => (
              <li key={a.budgetId}>
                <StatusTag status={a.overspent ? 'MISMATCH' : 'PENDING'} label={`${a.percent}% spent`} /> {nameOf(brands, a.brandId)}
                {a.platform ? ` · ${a.platform}` : ''}
              </li>
            ))}
          </ul>
        )}
      </section>
      {canRequest && (
        <section className="card">
          <h2>Set a budget</h2>
          <p className="section-hint">
            Lowering takes effect at once (never below what is already given out). Raising waits in Approvals until someone else approves it.
            Money is never moved between brands.
          </p>
          <form action={setBudgetAction} className="form-grid">
            <Back value={back} />
            <input type="hidden" name="period" value={period} />
            <label>
              Level
              <select name="level" defaultValue={brandId ? 'BRAND' : seesAllBrands(actor) ? 'ORG' : 'BRAND'}>
                {seesAllBrands(actor) && <option value="ORG">Account-wide limit</option>}
                <option value="BRAND">Brand budget</option>
                <option value="PLATFORM">Platform allocation</option>
              </select>
            </label>
            <label>
              Brand (not for account-wide)
              <select name="brandId" defaultValue={brandId ?? ''}>
                <option value="">–</option>
                {brands.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Platform (allocation only)
              <select name="platform" defaultValue="">
                <option value="">–</option>
                {AD_PLATFORM_KEYS.map((p) => (
                  <option key={p} value={p}>
                    {AD_PLATFORMS[p].label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Currency
              <input type="text" name="currency" defaultValue="USD" maxLength={3} required />
            </label>
            <label>
              Planned (optional)
              <input type="text" name="planned" inputMode="decimal" />
            </label>
            <label>
              Requested
              <input type="text" name="requested" inputMode="decimal" required />
            </label>
            <SubmitButton pendingLabel="Saving…">Save budget</SubmitButton>
          </form>
        </section>
      )}
    </>
  );
}

// ── Billing & spend ─────────────────────────────────────────────────────
export async function BillingSection({ actor, brands, brandId, back, sp }: SectionProps) {
  const period = periodFrom(sp);
  const lines = await reconciliation(actor, period, brandId ?? undefined);
  const canRecord = can(actor, 'finance.record');
  const accounts = canRecord ? (await listAdAccounts(actor, brandId ?? undefined)).filter((a) => a.brandId) : [];
  const invoices = brandId ? await listInvoices(actor, brandId) : [];
  return (
    <>
      <PeriodNav section="billing" brandId={brandId} period={period} />
      <section className="card">
        <h2>Spend against invoices, {period}</h2>
        <p className="section-hint">
          Spend and invoices are kept apart and never edited. A correction is a new entry with its own reference, so every difference stays visible.
        </p>
        {lines.length === 0 ? (
          <p className="section-hint">No ad accounts{brandId ? ' for this brand' : ''}.</p>
        ) : (
          <div className="ads-table">
            <table>
              <thead>
                <tr>
                  <th>Ad account</th>
                  <th>Brand</th>
                  <th>Spent</th>
                  <th>Invoiced</th>
                  <th>Difference</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((l) => (
                  <tr key={l.adAccountId}>
                    <td>{l.adAccountName}</td>
                    <td>{nameOf(brands, l.brandId)}</td>
                    <td>{l.spentCents === null ? <NA /> : money(l.spentCents, l.currency)}</td>
                    <td>{l.billedCents === null ? <NA /> : money(l.billedCents, l.currency)}</td>
                    <td>{l.differenceCents === null ? <NA /> : money(l.differenceCents, l.currency)}</td>
                    <td>
                      <StatusTag status={l.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {canRecord && accounts.length > 0 && (
        <div className="ads-cards">
          <section className="card">
            <h2>Record spend</h2>
            <p className="section-hint">From the platform’s own report. Phase 1 reads it automatically.</p>
            <form action={recordSpendAction} className="form-grid">
              <Back value={back} />
              <label>
                Ad account
                <select name="adAccountId" required>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} · {a.currency}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Day
                <input type="date" name="day" required />
              </label>
              <label>
                Amount
                <input type="text" name="amount" inputMode="decimal" required />
              </label>
              <label>
                Currency
                <input type="text" name="currency" defaultValue={accounts[0]!.currency} maxLength={3} required />
              </label>
              <label className="ads-wide">
                Reference (where the figure comes from)
                <input type="text" name="reference" required placeholder="Ads Manager export, 14 Dec" />
              </label>
              <SubmitButton pendingLabel="Saving…">Record spend</SubmitButton>
            </form>
          </section>
          <section className="card">
            <h2>Record an invoice</h2>
            <form action={recordInvoiceAction} className="form-grid">
              <Back value={back} />
              <input type="hidden" name="period" value={period} />
              <label>
                Ad account
                <select name="adAccountId" required>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} · {a.currency}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Invoice or receipt number
                <input type="text" name="invoiceRef" required />
              </label>
              <label>
                Amount (before tax)
                <input type="text" name="amount" inputMode="decimal" required />
              </label>
              <label>
                Tax
                <input type="text" name="tax" inputMode="decimal" />
              </label>
              <label>
                Currency
                <input type="text" name="currency" defaultValue={accounts[0]!.currency} maxLength={3} required />
              </label>
              <SubmitButton pendingLabel="Saving…">Record invoice</SubmitButton>
            </form>
          </section>
        </div>
      )}
      {invoices.length > 0 && (
        <section className="card">
          <h2>Invoices</h2>
          <ul className="ads-list">
            {invoices.map((i) => (
              <li key={i.id}>
                {i.period} · <span className="ads-mono">{i.invoiceRef}</span> · {money(i.amountCents, i.currency)}
                {i.taxCents ? ` + ${money(i.taxCents, i.currency)} tax` : ''}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

// ── Leads ───────────────────────────────────────────────────────────────
export async function LeadsSection({ actor, brands, brandId, back, sp }: SectionProps) {
  if (!can(actor, 'leads.view')) return <section className="card empty-state"><p>Leads are not available to your role.</p></section>;
  if (sp.lead) return <LeadDetail actor={actor} brands={brands} id={sp.lead} back={back} />;
  const stage = sp.stage && (LEAD_STAGES as readonly string[]).includes(sp.stage) ? sp.stage : undefined;
  const leads = await listLeads(actor, { brandId: brandId ?? undefined, stage });
  const campaigns = brandId && can(actor, 'leads.edit') ? await listCampaigns(actor, { brandId }) : [];
  return (
    <>
      <nav className="ads-subtabs" aria-label="Stage">
        <a href={adHref('leads', { brand: brandId })} className={!stage ? 'is-current' : undefined}>
          All
        </a>
        {LEAD_STAGES.map((s) => (
          <a key={s} href={adHref('leads', { brand: brandId, stage: s })} className={stage === s ? 'is-current' : undefined}>
            {s.replace(/_/g, ' ').toLowerCase()}
          </a>
        ))}
      </nav>
      <section className="card">
        <h2>Leads</h2>
        {leads.length === 0 ? (
          <p className="section-hint">No leads{stage ? ' at this stage' : ''} yet.</p>
        ) : (
          <div className="ads-table">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Contact</th>
                  <th>Brand</th>
                  <th>From</th>
                  <th>Stage</th>
                  <th>With</th>
                </tr>
              </thead>
              <tbody>
                {leads.map((l) => (
                  <tr key={l.id}>
                    <td>
                      <a href={adHref('leads', { brand: brandId, lead: l.id })}>{l.name ?? 'No name'}</a>
                      {l.duplicateOfId && <span className="tag">repeat</span>}
                    </td>
                    <td className="ads-mono">{l.phone ?? l.email ?? '–'}</td>
                    <td>{nameOf(brands, l.brandId)}</td>
                    <td>{l.sourcePlatform.replace(/_/g, ' ').toLowerCase()}</td>
                    <td>
                      <StatusTag status={l.stage} />
                    </td>
                    <td>{l.assignedTo ?? '–'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {leads.some((l) => l.masked) && <p className="section-hint">Phone numbers and emails are hidden for your role.</p>}
      </section>
      {can(actor, 'leads.edit') &&
        (brandId ? (
          <section className="card">
            <h2>Add a lead by hand</h2>
            <p className="section-hint">For enquiries by phone, WhatsApp or in the shop. Ad platform leads arrive automatically from Phase 1.</p>
            <form action={captureLeadAction} className="form-grid">
              <Back value={back} />
              <input type="hidden" name="brandId" value={brandId} />
              <label>
                Name
                <input type="text" name="name" />
              </label>
              <label>
                Phone
                <input type="text" name="phone" inputMode="tel" />
              </label>
              <label>
                Email
                <input type="text" name="email" inputMode="email" />
              </label>
              <label>
                Country
                <input type="text" name="country" />
              </label>
              <label>
                Came from
                <select name="sourcePlatform" defaultValue="MANUAL">
                  {['MANUAL', 'WHATSAPP', 'MESSENGER', 'INSTAGRAM_DM', 'WEBSITE', 'PHONE', 'SHOP'].map((s) => (
                    <option key={s} value={s}>
                      {s.replace(/_/g, ' ').toLowerCase()}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Campaign (if known)
                <select name="campaignId" defaultValue="">
                  <option value="">–</option>
                  {campaigns.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
              <SubmitButton pendingLabel="Saving…">Save lead</SubmitButton>
            </form>
          </section>
        ) : (
          <section className="card">
            <p className="section-hint">Pick a brand above to add a lead.</p>
          </section>
        ))}
    </>
  );
}

async function LeadDetail({ actor, brands, id, back }: { actor: SectionProps['actor']; brands: BrandLite[]; id: string; back: string }) {
  let lead: Awaited<ReturnType<typeof getLead>>;
  try {
    lead = await getLead(actor, id);
  } catch {
    return (
      <section className="card empty-state">
        <p>That lead was not found.</p>
      </section>
    );
  }
  const settings = await getAdSettings(actor);
  const canEdit = can(actor, 'leads.edit');
  return (
    <>
      <p>
        <a className="pill" href={adHref('leads', { brand: lead.brandId })}>
          ← All leads
        </a>
      </p>
      <section className="card">
        <div className="ads-row-head">
          <h2>{lead.name ?? 'No name'}</h2>
          <StatusTag status={lead.stage} />
          {lead.duplicateOfId && (
            <a className="tag" href={adHref('leads', { brand: lead.brandId, lead: lead.duplicateOfId })}>
              same contact as an earlier lead
            </a>
          )}
        </div>
        <dl className="ads-dl">
          <dt>Brand</dt>
          <dd>{nameOf(brands, lead.brandId)}</dd>
          <dt>Phone</dt>
          <dd className="ads-mono">{lead.phone ?? '–'}</dd>
          <dt>Email</dt>
          <dd className="ads-mono">{lead.email ?? '–'}</dd>
          <dt>Came from</dt>
          <dd>{lead.sourcePlatform.replace(/_/g, ' ').toLowerCase()}</dd>
          <dt>With</dt>
          <dd>{lead.assignedTo ?? 'Nobody yet'}</dd>
          <dt>Sale</dt>
          <dd>{lead.saleValueCents != null && lead.currency ? money(lead.saleValueCents, lead.currency) : '–'}</dd>
        </dl>
      </section>
      {canEdit && (
        <div className="ads-cards">
          <section className="card">
            <h2>Stage</h2>
            <form action={leadStageAction} className="form-grid">
              <Back value={back} />
              <input type="hidden" name="id" value={lead.id} />
              <label>
                Stage
                <select name="stage" defaultValue={lead.stage}>
                  {LEAD_STAGES.map((s) => (
                    <option key={s} value={s}>
                      {s.replace(/_/g, ' ').toLowerCase()}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Sale value (when converted)
                <input type="text" name="saleValue" inputMode="decimal" />
              </label>
              <label>
                Currency
                <input type="text" name="currency" maxLength={3} placeholder="USD" />
              </label>
              <label className="ads-wide">
                Note
                <input type="text" name="note" />
              </label>
              <SubmitButton pendingLabel="Saving…">Update stage</SubmitButton>
            </form>
          </section>
          <section className="card">
            <h2>Assign</h2>
            <form action={assignLeadAction} className="form-row">
              <Back value={back} />
              <input type="hidden" name="id" value={lead.id} />
              <select name="assignee" defaultValue={lead.assignedTo ?? ''} aria-label="Salesperson">
                <option value="">Nobody</option>
                {[...new Set([...settings.leadAssignees, ...(lead.assignedTo ? [lead.assignedTo] : [])])].map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
              <SubmitButton className="secondary">Assign</SubmitButton>
            </form>
            <h2 className="ads-gap">Note</h2>
            <form action={leadNoteAction} className="form-row">
              <Back value={back} />
              <input type="hidden" name="id" value={lead.id} />
              <input type="text" name="note" required aria-label="Note" />
              <SubmitButton className="secondary">Add note</SubmitButton>
            </form>
          </section>
        </div>
      )}
      <section className="card">
        <h2>History</h2>
        <ul className="ads-list">
          {lead.activities.map((a) => (
            <li key={a.id}>
              {a.createdAt.toISOString().replace('T', ' ').slice(0, 16)} · {a.actor} · {a.action.replace('stage:', 'stage → ').toLowerCase()}
              {a.detail ? ` · ${a.detail}` : ''}
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

// ── Recommendations ─────────────────────────────────────────────────────
export async function RecommendationsSection({ actor, brands, brandId }: SectionProps) {
  const recs = await listRecommendations(actor, brandId ?? undefined);
  return (
    <>
      <section className="card">
        <h2>How recommendations work</h2>
        <p className="section-hint">
          A recommendation is advice only. It has to point at real records of the same brand (a campaign, recorded spend, a lead),
          otherwise it is refused. Accepting one in Approvals changes nothing by itself. For research, competitor notes and campaign ideas, see AI agents.
        </p>
      </section>
      {recs.length === 0 ? (
        <section className="card empty-state">
          <p>No recommendations yet.</p>
        </section>
      ) : (
        recs.map((r) => (
          <section className="card" key={r.id}>
            <div className="ads-row-head">
              <h2>{r.issue}</h2>
              <StatusTag status={r.status} />
              <span className="tag">{r.confidence.toLowerCase()} confidence</span>
            </div>
            <dl className="ads-dl">
              <dt>Brand</dt>
              <dd>{nameOf(brands, r.brandId)}</dd>
              <dt>Suggests</dt>
              <dd>{r.action}</dd>
              {r.risks && (
                <>
                  <dt>Risks</dt>
                  <dd>{r.risks}</dd>
                </>
              )}
              <dt>Made</dt>
              <dd>
                {day(r.createdAt)} by {r.createdBy}
              </dd>
            </dl>
          </section>
        ))
      )}
    </>
  );
}
