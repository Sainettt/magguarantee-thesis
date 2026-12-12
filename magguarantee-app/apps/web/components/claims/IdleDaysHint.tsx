'use client';

// «Przewoźnik nie jeździł N dni (…)» — the informational note under the
// verifier's `hoursAdjusted` input in ClaimModal (docs/14 §20.8, docs/31 §5.6).
//
// Presentational only: WHICH idle days (source per mode, hiding rules) and
// WHAT the action area shows are decided by the pure helpers in
// `lib/claims/idleDaysHint.ts`; the parent owns the form and passes
// `onApply`, which REPLACES `hoursAdjusted` with the api's `suggestedHours`.
//
// Tone is informational (`bg-input`, the board's `idle` glyph), not a warning:
// it is a fact for the verifier's decision, not an error. Only the «Zastąpi
// bieżącą wartość» line is warning-toned — it announces an overwrite.
//
// a11y:
//  - `role="note"`; line 1 carries `titleId` so the input can point
//    `aria-describedby` at it;
//  - the applied state keeps the SAME button, `aria-disabled` instead of
//    `disabled`: a `disabled` button drops the keyboard focus to <body> the
//    moment it is clicked, `aria-disabled` keeps it in place and still reads
//    as unavailable;
//  - the «Zapisz weryfikację, aby zastosować.» line sits in a polite live
//    region so the click is announced; the replace warning is NOT live (it
//    tracks every keystroke in the input) — it is the button's description.

import { Check, ParkingSquare } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useId } from 'react';
import type { ClaimBoardIdleDays } from '@magguarantee/shared';

import { Button } from '@/components/ui/Button';
import { idleHintText, type IdleApplyState } from '@/lib/claims/idleDaysHint';
import { cn } from '@/lib/utils';

export interface IdleDaysHintProps {
  idle: Pick<ClaimBoardIdleDays, 'count' | 'dates'>;
  /** The action area — `{ kind: 'none' }` renders the text lines only. */
  apply: IdleApplyState;
  /** Called with the api's `suggestedHours` on «Wstaw korektę». */
  onApply?: (hours: number) => void;
  /** `id` of line 1 (for the input's `aria-describedby`). */
  titleId?: string;
  className?: string;
}

export default function IdleDaysHint({
  idle,
  apply,
  onApply,
  titleId,
  className,
}: IdleDaysHintProps) {
  const t = useTranslations('employee.claims.modal.unified.idleHint');
  const replacesId = useId();

  const text = idleHintText(idle, t);
  const applied = apply.kind === 'applied';
  const replaces = apply.kind === 'apply' ? apply.replaces : null;

  return (
    <div
      role="note"
      className={cn(
        'rounded-md border border-border bg-input px-3 py-2 text-sm',
        className,
      )}
    >
      <div className="flex items-start gap-2">
        <ParkingSquare
          size={14}
          aria-hidden
          className="mt-[3px] shrink-0 text-text-sub"
        />
        <div className="min-w-0 flex-1">
          <p id={titleId} className="font-medium text-text">
            {text.title}
          </p>
          <p className="mt-0.5 text-xs text-text-sub">{text.source}</p>
          {text.saturday && (
            <p className="mt-0.5 text-xs text-text-sub">{text.saturday}</p>
          )}

          {apply.kind !== 'none' && (
            <div className="mt-2 flex flex-col items-end gap-1 text-right">
              {replaces !== null && (
                <p
                  id={replacesId}
                  className="text-xs text-warning-dark dark:text-warning"
                >
                  {t('replaces', { h: replaces })}
                </p>
              )}
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-disabled={applied || undefined}
                aria-describedby={replaces !== null ? replacesId : undefined}
                className="pointer-coarse:min-h-[44px] aria-disabled:cursor-not-allowed aria-disabled:opacity-70 aria-disabled:hover:bg-transparent"
                onClick={() => {
                  if (apply.kind === 'apply') onApply?.(apply.hours);
                }}
              >
                {applied ? (
                  <>
                    <Check size={14} aria-hidden className="shrink-0" />
                    {t('applied')}
                  </>
                ) : (
                  t('apply', { n: apply.weekdays })
                )}
              </Button>
              <div aria-live="polite">
                {applied && apply.unsaved && (
                  <p className="text-xs text-text-sub">{t('appliedNote')}</p>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
