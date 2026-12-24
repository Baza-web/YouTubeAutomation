import { ROLE_LABEL, STAFF_ROLES, listStaff, type StaffRow } from '@baza/api';
import { requirePermission } from '../../lib/account-context';
import { MainNav } from '../main-nav';
import { SubmitButton } from '../ui';
import { changeRole, invitePerson, newLink, pausePerson, removePerson } from './actions';
import { InviteForm } from './invite-form';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Staff · Baza Content Engine' };

const DAY = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

function standing(person: StaffRow): { label: string; tone: string } {
  if (!person.active) return { label: 'Paused', tone: 'is-off' };
  if (!person.joined) return person.inviteOpen ? { label: 'Link sent, not joined yet', tone: 'is-waiting' } : { label: 'Link ran out', tone: 'is-waiting' };
  return { label: person.lastSignInAt ? `Last sign-in ${DAY.format(person.lastSignInAt)}` : 'Joined', tone: 'is-on' };
}

/** The people who can sign in to this business. Only its owner sees this page. */
export default async function StaffPage({ searchParams }: { searchParams: Promise<{ error?: string; notice?: string }> }) {
  const { error, notice } = await searchParams;
  const viewer = await requirePermission('own');
  const people = await listStaff(viewer.accountId);

  return (
    <div className="wrap staff-page">
      <MainNav />
      <header className="hero">
        <div className="hero-copy">
          <div className="eyebrow">{viewer.companyName}</div>
          <h1>
            Staff<span className="hero-dot">.</span>
          </h1>
          <p>Each person gets their own sign-in, and sees only {viewer.companyName}.</p>
        </div>
      </header>

      {error && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className="notice-banner" role="status">
          {notice}
        </div>
      )}

      <section className="card">
        <h2>Add a person</h2>
        <InviteForm action={invitePerson} button="Add and get their link" className="staff-add">
          <div>
            <label htmlFor="staff-name">Name</label>
            <input type="text" name="name" id="staff-name" maxLength={80} autoComplete="off" required />
          </div>
          <div>
            <label htmlFor="staff-email">Email they sign in with</label>
            <input type="email" name="email" id="staff-email" autoComplete="off" required />
          </div>
          <fieldset className="staff-roles">
            <legend>What they may do</legend>
            {STAFF_ROLES.map((role) => (
              <label key={role} className="mode-option">
                <input type="radio" name="role" value={role} defaultChecked={role === 'EDITOR'} />
                <span>
                  <strong>{ROLE_LABEL[role].name}</strong> {ROLE_LABEL[role].can}
                </span>
              </label>
            ))}
          </fieldset>
        </InviteForm>
      </section>

      <section className="card" style={{ marginTop: '1rem' }}>
        <h2>People ({people.length})</h2>
        {people.length === 0 ? (
          <p className="section-hint">Nobody yet. Add your first person above.</p>
        ) : (
          <ul className="staff-list">
            {people.map((person) => {
              const now = standing(person);
              const role = ROLE_LABEL[person.role as keyof typeof ROLE_LABEL]?.name ?? person.role;
              return (
                <li key={person.id}>
                  <div className="staff-who">
                    <strong>{person.name}</strong>
                    <span>{person.email}</span>
                  </div>
                  <span className="pill">{role}</span>
                  <span className={`staff-standing ${now.tone}`}>{now.label}</span>
                  <details>
                    <summary>Change</summary>
                    <div className="staff-change">
                      <form action={changeRole}>
                        <input type="hidden" name="staffId" value={person.id} />
                        <label htmlFor={`role-${person.id}`}>May do</label>
                        <select name="role" id={`role-${person.id}`} defaultValue={person.role}>
                          {STAFF_ROLES.map((option) => (
                            <option key={option} value={option}>
                              {ROLE_LABEL[option].name}
                            </option>
                          ))}
                        </select>
                        <SubmitButton pendingLabel="Saving…">Save</SubmitButton>
                      </form>
                      {person.active && (
                        <InviteForm action={newLink} button={person.joined ? 'New password link' : 'New link'} secondary>
                          <input type="hidden" name="staffId" value={person.id} />
                          <input type="hidden" name="name" value={person.name} />
                        </InviteForm>
                      )}
                      <form action={pausePerson}>
                        <input type="hidden" name="staffId" value={person.id} />
                        <input type="hidden" name="active" value={person.active ? '0' : '1'} />
                        <SubmitButton className="secondary">{person.active ? 'Pause' : 'Let back in'}</SubmitButton>
                      </form>
                      <details className="staff-remove">
                        <summary>Remove…</summary>
                        <form action={removePerson}>
                          <input type="hidden" name="staffId" value={person.id} />
                          <p>{person.name} can no longer sign in. What they did stays in the history.</p>
                          <SubmitButton className="danger">Yes, remove</SubmitButton>
                        </form>
                      </details>
                    </div>
                  </details>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
