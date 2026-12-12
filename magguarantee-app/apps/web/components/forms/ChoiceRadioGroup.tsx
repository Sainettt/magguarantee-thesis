'use client';

// A one-of-N choice as option tiles over `sr-only` radios (docs/14 §19.10.2,
// §19.15.2) — the recipe of the registry radio group (§19.2), shared by every
// fleet form question that may be UNANSWERED (a checkbox cannot show that):
// «Certyfikat L» and «Maty» through <YesNoRadioGroup>, the trailer
// «Certyfikat XL» (Brak / Jest, ważny / Jest, nieważny) directly.
//
// The selected tile looks the same whatever the option means (§19.15.0 D3):
// the meaning of an answer is carried by the cards, never by a red tile in a
// form. Arrows, Space and focus are the native radios' (`focus-within` rings
// the tile); below `sm` every tile is ≥ 44 px high.

import { forwardRef, type ForwardedRef, type ReactElement, type ReactNode, type Ref } from 'react';

import { cn } from '@/lib/utils';

export type ChoiceValue = string | boolean;

export interface ChoiceRadioOption<T extends ChoiceValue> {
  value: T;
  label: ReactNode;
}

export interface ChoiceRadioGroupProps<T extends ChoiceValue> {
  /** Radio `name` (one group per form). */
  name: string;
  /** The tiles, in screen order. */
  options: readonly ChoiceRadioOption<T>[];
  /** `undefined` = no answer — no tile selected. */
  value: T | undefined;
  onChange: (value: T) => void;
  onBlur?: () => void;
  /** The id of the visible label element. */
  labelledBy: string;
  describedBy?: string;
  invalid?: boolean;
  disabled?: boolean;
  /**
   * The option whose radio carries `data-jump-target` (docs/14 §19.11.7): the
   * jump to a «Do uzupełnienia» field skips controls inside a `<label>`, and
   * every radio sits in its option label. Inert outside a `data-pending-anchor`.
   */
  jumpTarget?: T;
  /**
   * The grid of the tiles (the root always has `gap-2`). Default: one row of
   * equal tiles (`inline-grid grid-flow-col auto-cols-fr`).
   */
  className?: string;
}

function ChoiceRadioGroupInner<T extends ChoiceValue>(
  {
    name,
    options,
    value,
    onChange,
    onBlur,
    labelledBy,
    describedBy,
    invalid,
    disabled,
    jumpTarget,
    className,
  }: ChoiceRadioGroupProps<T>,
  ref: ForwardedRef<HTMLInputElement>,
) {
  return (
    <div
      role="radiogroup"
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      aria-invalid={invalid || undefined}
      className={cn('gap-2', className ?? 'inline-grid auto-cols-fr grid-flow-col')}
    >
      {options.map((option, index) => {
        const selected = value === option.value;
        return (
          <label
            key={String(option.value)}
            className={cn(
              'relative flex cursor-pointer items-center justify-center rounded-lg border px-4 py-2 text-sm',
              'focus-within:ring-[3px] focus-within:ring-brand/25 max-sm:min-h-11',
              selected
                ? 'border-brand/60 bg-brand-50/40 font-semibold text-text dark:bg-brand/10'
                : 'border-border text-text-sub hover:bg-input',
              invalid && !selected && 'border-danger',
              disabled && 'cursor-not-allowed opacity-60',
            )}
          >
            <input
              ref={index === 0 ? ref : undefined}
              data-jump-target={jumpTarget !== undefined && option.value === jumpTarget ? '' : undefined}
              type="radio"
              name={name}
              className="sr-only"
              checked={selected}
              disabled={disabled}
              onChange={() => onChange(option.value)}
              onBlur={onBlur}
            />
            {option.label}
          </label>
        );
      })}
    </div>
  );
}

/**
 * The forwarded ref lands on the FIRST option's radio — RHF's `setFocus`
 * target («Tak» of a Tak / Nie group, «Brak» of «Certyfikat XL»).
 */
export const ChoiceRadioGroup = forwardRef(ChoiceRadioGroupInner) as <T extends ChoiceValue>(
  props: ChoiceRadioGroupProps<T> & { ref?: Ref<HTMLInputElement> },
) => ReactElement;
