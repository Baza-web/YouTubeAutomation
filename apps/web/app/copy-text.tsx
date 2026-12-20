'use client';

import { useState } from 'react';

/**
 * Copies the text in the textarea with the given id (so an edit the owner
 * made is what gets copied). Copying can be refused by some browsers; then
 * the text is selected instead, ready for the phone's own Copy.
 */
export function CopyText({ fieldId, label = 'Copy text' }: { fieldId: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="secondary"
      onClick={async () => {
        const field = document.getElementById(fieldId) as HTMLTextAreaElement | null;
        if (!field) return;
        try {
          await navigator.clipboard.writeText(field.value);
          setCopied(true);
          setTimeout(() => setCopied(false), 2500);
        } catch {
          field.focus();
          field.select();
        }
      }}
    >
      {copied ? 'Copied' : label}
    </button>
  );
}
