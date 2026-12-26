import { EngineLogo } from './logo';
import { YES_CARDS, cardImage } from './yes-deck';

/** The sign-in page of a business and of the owner: what this is on one side, the form on the other. */
export function SignInPage({ action, title, lead, error, notice, children, after }: {
  action: (data: FormData) => void | Promise<void>;
  title: string;
  lead: string;
  error?: string;
  notice?: string;
  children?: React.ReactNode;
  after?: React.ReactNode;
}) {
  return (
    <main className="signin">
      <div className="signin-side">
        <a href="/" aria-label="Baza Content Engine, front page">
          <EngineLogo size={58} />
        </a>
        <div>
          <p className="signin-say">
            <b>
              Say <span>yes</span>.
            </b>{' '}
            <b>It gets posted.</b>
          </p>
          <p>It writes the captions, picks the times and books the posts. You approve each video first, unless you choose Auto Post for a brand.</p>
        </div>
        {/* The same three sample videos as on the front page. Decoration here, so not read out. */}
        <div className="signin-deck" aria-hidden="true">
          {[...YES_CARDS].reverse().map((card) => (
            <img key={card.id} src={cardImage(card)} alt="" width={600} height={720} />
          ))}
          <b>Yes</b>
        </div>
      </div>
      <div className="signin-form">
        <h1>{title}</h1>
        <p>{lead}</p>
        {error && <div className="error-banner" role="alert">{error}</div>}
        {notice && <div className="notice-banner" role="status">{notice}</div>}
        <form action={action}>
          {children}
          <label htmlFor="email">Email</label>
          <input type="email" name="email" id="email" autoComplete="username" required autoFocus />
          <label htmlFor="password">Password</label>
          <input type="password" name="password" id="password" autoComplete="current-password" required />
          <button type="submit">Log in</button>
        </form>
        {after}
      </div>
    </main>
  );
}
