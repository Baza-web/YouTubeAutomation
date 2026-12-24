'use client';

import { useActionState, type ReactNode } from 'react';
import { CopyLink, SubmitButton } from '../ui';

export interface InviteState {
  link?: string;
  name?: string;
  error?: string;
  /** Said instead of a link when there is nobody to send one to yet. */
  done?: string;
}

/** A form that answers with a one-time link, shown here once and nowhere else. */
export function InviteForm({
  action,
  children,
  button,
  className,
  secondary = false,
}: {
  action: (before: InviteState, formData: FormData) => Promise<InviteState>;
  children: ReactNode;
  button: string;
  className?: string;
  secondary?: boolean;
}) {
  const [state, run] = useActionState(action, {});
  return (
    <div className="invite">
      <form action={run} className={className}>
        {children}
        <SubmitButton className={secondary ? 'secondary' : undefined} pendingLabel="Making the link…">
          {button}
        </SubmitButton>
      </form>
      {state.error && (
        <p className="error-banner" role="alert">
          {state.error}
        </p>
      )}
      {state.done && (
        <p className="notice-banner" role="status">
          {state.done}
        </p>
      )}
      {state.link && (
        <div className="invite-link" role="status">
          <strong>Send this link to {state.name || 'them'}</strong>
          <CopyLink url={state.link} />
          <p>
            They open it and choose their own password. It works once, for 7 days, and is shown only now. Send it
            privately: whoever opens it first gets the sign-in.
          </p>
        </div>
      )}
    </div>
  );
}
