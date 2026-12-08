/// <reference types="react-dom/canary" />
'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useFormStatus } from 'react-dom';
import { useRouter } from 'next/navigation';

/**
 * A submit button that shows it is working. Most actions on this site take
 * a few seconds (a publish, a Drive pull, a render) and the page gave no
 * sign anything had happened until it reloaded — so people pressed twice.
 * While its form is submitting the button disables itself, shows a spinner
 * and swaps to `pendingLabel`.
 */
export function SubmitButton({
  children,
  pendingLabel,
  className,
  disabled,
  ...rest
}: {
  children: ReactNode;
  pendingLabel?: string;
  className?: string;
  disabled?: boolean;
} & Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'type' | 'children' | 'className' | 'disabled'>) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      className={`${className ?? ''}${pending ? ' is-pending' : ''}`.trim() || undefined}
      disabled={disabled || pending}
      aria-busy={pending || undefined}
      {...rest}
    >
      {pending && <span className="btn-spinner" aria-hidden="true" />}
      <span className="btn-label">{pending && pendingLabel ? pendingLabel : children}</span>
    </button>
  );
}

/**
 * Re-reads the page from the server every `everyMs` while `active`, so a
 * clip that is loading in the background (the refill after a reject) shows
 * up on its own instead of needing a manual reload. Stops after `maxTimes`
 * and whenever the tab is hidden; router.refresh() keeps scroll position,
 * typed-in fields and a playing video as they are.
 */
export function AutoRefresh({ active, everyMs = 20_000, maxTimes = 9 }: { active: boolean; everyMs?: number; maxTimes?: number }) {
  const router = useRouter();
  const count = useRef(0);
  useEffect(() => {
    if (!active) {
      count.current = 0;
      return;
    }
    const timer = setInterval(() => {
      if (document.hidden) return;
      if (count.current >= maxTimes) {
        clearInterval(timer);
        return;
      }
      count.current += 1;
      router.refresh();
    }, everyMs);
    return () => clearInterval(timer);
  }, [active, everyMs, maxTimes, router]);
  return null;
}

/**
 * A link shown as selectable text with a Copy button. Copying can be
 * refused by some browsers, so the text itself is always there to select.
 */
export function CopyLink({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  return (
    <div className="copy-link">
      <input ref={field} readOnly value={url} aria-label="Sign-in link" onFocus={(event) => event.currentTarget.select()} />
      <button
        type="button"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(url);
            setCopied(true);
            setTimeout(() => setCopied(false), 2500);
          } catch {
            field.current?.focus();
            field.current?.select();
          }
        }}
      >
        {copied ? 'Copied' : 'Copy link'}
      </button>
    </div>
  );
}
