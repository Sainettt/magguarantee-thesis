'use client';

// «Tak / Nie» as a radio group (docs/14 §19.10.2) — a yes / no question that
// may be UNANSWERED, which a checkbox cannot show (its «off» reads as «Nie»).
// First used for «Certyfikat L»: create starts on «Nie», edit on the stored
// answer, an import placeholder on nothing selected. Since 2026-11-23 a thin
// wrapper over <ChoiceRadioGroup> (docs/14 §19.15.2 — one copy of the option
// recipe); the API is unchanged.

import { forwardRef } from 'react';

import { ChoiceRadioGroup } from './ChoiceRadioGroup';

interface Props {
  /** Radio `name` (one group per form). */
  name: string;
  /** The id of the visible label element. */
  labelledBy: string;
  describedBy?: string;
  /** `undefined` = no answer — neither tile selected. */
  value: boolean | undefined;
  onChange: (value: boolean) => void;
  onBlur?: () => void;
  yesLabel: string;
  noLabel: string;
  invalid?: boolean;
  disabled?: boolean;
}

/**
 * The forwarded ref lands on the «Tak» radio — RHF's `setFocus` target. The
 * same radio carries `data-jump-target` (docs/14 §19.11.7): the jump to a
 * «Do uzupełnienia» field skips controls inside a `<label>`, and both radios
 * sit in their option labels. Inert outside a `data-pending-anchor`.
 */
export const YesNoRadioGroup = forwardRef<HTMLInputElement, Props>(function YesNoRadioGroup(
  { name, labelledBy, describedBy, value, onChange, onBlur, yesLabel, noLabel, invalid, disabled },
  ref,
) {
  return (
    <ChoiceRadioGroup<boolean>
      ref={ref}
      name={name}
      options={[
        { value: true, label: yesLabel },
        { value: false, label: noLabel },
      ]}
      value={value}
      onChange={onChange}
      onBlur={onBlur}
      labelledBy={labelledBy}
      describedBy={describedBy}
      invalid={invalid}
      disabled={disabled}
      jumpTarget={true}
      className="inline-grid grid-cols-2"
    />
  );
});
