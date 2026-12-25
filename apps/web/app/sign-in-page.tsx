import { EngineLogo } from './logo';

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
        <EngineLogo size={58} />
        <div>
          <p className="signin-say">Your videos, posted for every brand</p>
          <p>It writes the captions, picks the times and books the posts. Nothing goes out until you approve it.</p>
        </div>
        <img src="/sign-in.webp" alt="" width={1200} height={630} />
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
