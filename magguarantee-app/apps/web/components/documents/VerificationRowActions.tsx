'use client';

// docs/14 §19.4 C.6 / C.9 — the three actions of one queue row, in the §17.5.3
// order: [↗ Otwórz — ghost] [Odrzuć — outline] [Zatwierdź — default].
//
//   * «Otwórz» — icon-only below `lg` (the label is `hidden lg:inline`); the
//     `<Loader2>` replaces the icon while the bytes load. Not `disabled` while
//     loading (a disabled button drops keyboard focus) — a second click is
//     ignored by the caller instead.
//   * «Odrzuć» / «Zatwierdź» keep their text at every width (the decision must
//     read unambiguously); both are `disabled` while a decision on the row is in
//     flight; «Zatwierdź» shows the `<Loader2>` in place of its icon.
//   * Below `sm` every button is ≥ 44 px tall, «Otwórz» also ≥ 44 px wide.
//   * `aria-label`s carry the row context («Zatwierdź: Umowa GPS (Ciągnik …),
//     Trans-Pol»); each starts with the visible text (WCAG 2.5.3).

import { Check, ExternalLink, Loader2, X } from 'lucide-react';

import { Button } from '@/components/ui/Button';

export interface VerificationRowActionsProps {
  labels: {
    open: string;
    openAria: string;
    reject: string;
    rejectAria: string;
    approve: string;
    approveAria: string;
  };
  /** The file is being fetched for «Otwórz». */
  opening: boolean;
  /** An approve or reject request of this row is in flight. */
  deciding: boolean;
  /** The approve request of this row is in flight (spinner on «Zatwierdź»). */
  approving: boolean;
  onOpen: () => void;
  onReject: () => void;
  onApprove: () => void;
  /** The view moves focus here when the previous row leaves (C.6). */
  openRef: (el: HTMLButtonElement | null) => void;
  /** …and back here after a failed approve. */
  approveRef: (el: HTMLButtonElement | null) => void;
}

export default function VerificationRowActions({
  labels,
  opening,
  deciding,
  approving,
  onOpen,
  onReject,
  onApprove,
  openRef,
  approveRef,
}: VerificationRowActionsProps) {
  return (
    <div className="flex items-center justify-end gap-1.5">
      <Button
        ref={openRef}
        type="button"
        variant="ghost"
        size="sm"
        aria-label={labels.openAria}
        aria-busy={opening || undefined}
        onClick={onOpen}
        className="max-sm:min-h-11 max-sm:min-w-11"
      >
        {opening ? (
          <Loader2 size={14} className="shrink-0 animate-spin" aria-hidden />
        ) : (
          <ExternalLink size={14} className="shrink-0" aria-hidden />
        )}
        <span className="hidden lg:inline">{labels.open}</span>
      </Button>
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-label={labels.rejectAria}
        disabled={deciding}
        onClick={onReject}
        className="max-sm:min-h-11"
      >
        <X size={14} className="shrink-0" aria-hidden />
        {labels.reject}
      </Button>
      <Button
        ref={approveRef}
        type="button"
        size="sm"
        aria-label={labels.approveAria}
        aria-busy={approving || undefined}
        disabled={deciding}
        onClick={onApprove}
        className="max-sm:min-h-11"
      >
        {approving ? (
          <Loader2 size={14} className="shrink-0 animate-spin" aria-hidden />
        ) : (
          <Check size={14} className="shrink-0" aria-hidden />
        )}
        {labels.approve}
      </Button>
    </div>
  );
}

export { VerificationRowActions };
