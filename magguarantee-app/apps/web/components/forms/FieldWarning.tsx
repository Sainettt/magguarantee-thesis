// docs/14 §13.2.3 / §22.4 — the soft, NON-blocking warning under a form field:
// `flex items-start gap-1.5 text-xs text-warning-dark dark:text-warning` +
// <AlertTriangle size={14}>. Not an RHF error, not `aria-invalid`, never stops
// the submit.
//
// The `role="status"` / `aria-live="polite"` region is ALWAYS mounted (empty
// while there is nothing to say), so a warning that appears as the user edits
// the field is announced; `[&:not(:empty)]:mt-1.5` keeps the empty region
// from adding space. The control points at it with `aria-describedby={id}`
// while a warning is shown.

import { AlertTriangle } from 'lucide-react';
import type { ReactNode } from 'react';

export interface FieldWarningProps {
  /** Target of the control's `aria-describedby`. */
  id: string;
  /** The warning; `null` / `undefined` renders the empty live region. */
  message?: ReactNode;
  /** Optional quieter second line (`text-text-sub`). */
  hint?: ReactNode;
}

export function FieldWarning({ id, message, hint }: FieldWarningProps) {
  return (
    <div
      id={id}
      role="status"
      aria-live="polite"
      className="[&:not(:empty)]:mt-1.5"
    >
      {message ? (
        <p className="flex items-start gap-1.5 text-xs text-warning-dark dark:text-warning">
          <AlertTriangle size={14} className="mt-px shrink-0" aria-hidden="true" />
          <span>
            {message}
            {hint ? (
              <span className="mt-0.5 block text-text-sub">{hint}</span>
            ) : null}
          </span>
        </p>
      ) : null}
    </div>
  );
}
