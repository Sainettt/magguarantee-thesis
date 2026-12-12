'use client';

// The decimal km field (docs/14 §23.2) — one implementation for the km-cell
// editor and the verifier's mileage in ClaimModal (fact 5). A TEXT input with
// `inputMode="decimal"`; the typed text is the field's own state, the parent
// owns the NUMBER:
//   • `value` — the parsed km, `undefined` when empty, `NaN` while the text is
//     invalid (the parent can block a save on it; NaN is never sent);
//   • `onValueChange` — fired when the typed text stands for another value;
//   • an outside change of `value` (form reset, «Zastosuj») re-seeds the text;
//     `resetKey` re-seeds it (and the touched flag) for a new record.
// After blur a valid value is normalised to `632,7` (no grouping in the field).
// Error texts: `weryfikator.km.modal.kmRequired` / `.input.*` (§23.7).

import { useTranslations } from 'next-intl';
import { useState, type ChangeEvent } from 'react';
import { DAILY_KM_MAX } from '@magguarantee/shared';

import { formatKm } from '@/lib/format/numbers';
import {
  formatKmInput,
  kmInputValue,
  kmInputVisibleError,
  parseKmInput,
  sameKmValue,
  type KmInputError,
  type KmInputParse,
} from '@/lib/format/kmInput';

interface Options {
  value: number | undefined;
  onValueChange: (value: number | undefined) => void;
  /** Upper bound; default the daily-km maximum 999 999,9. */
  max?: number;
  /** Empty is an error («Podaj km») once touched. */
  required?: boolean;
  /** Show the current error even before blur (e.g. the form refused a save). */
  forceShowError?: boolean;
  /** A new record (another cell) — re-seed the text and forget «touched». */
  resetKey?: unknown;
}

export interface KmTextField {
  parsed: KmInputParse;
  /** The error to render now, `null` = none. */
  error: KmInputError | null;
  /** Its localised text, `null` = none. */
  message: string | null;
  /** Spread onto `<Input>`. */
  inputProps: {
    type: 'text';
    inputMode: 'decimal';
    autoComplete: 'off';
    value: string;
    onChange: (e: ChangeEvent<HTMLInputElement>) => void;
    onBlur: () => void;
    'aria-invalid': boolean;
  };
  /** Mark the field touched (a save attempt) so its error shows. */
  touch: () => void;
}

export function useKmTextField({
  value,
  onValueChange,
  max = DAILY_KM_MAX,
  required = false,
  forceShowError = false,
  resetKey,
}: Options): KmTextField {
  const t = useTranslations('weryfikator.km');
  const [text, setText] = useState(() => formatKmInput(value));
  const [touched, setTouched] = useState(false);
  const [synced, setSynced] = useState<{ value: number | undefined; key: unknown }>(
    () => ({ value, key: resetKey }),
  );

  // Adjust the text to an OUTSIDE change during render (React's «storing
  // information from previous renders» pattern — no effect, no flash). A
  // change that came from typing already matches the text and is left alone.
  if (resetKey !== synced.key) {
    setSynced({ value, key: resetKey });
    setText(formatKmInput(value));
    setTouched(false);
  } else if (!sameKmValue(value, synced.value)) {
    setSynced({ value, key: resetKey });
    if (!sameKmValue(value, kmInputValue(text, { max }))) {
      setText(formatKmInput(value));
    }
  }

  const parsed = parseKmInput(text, { max });
  const error = kmInputVisibleError(text, parsed, {
    touched: touched || forceShowError,
    required,
  });

  let message: string | null = null;
  if (error === 'empty') message = t('modal.kmRequired');
  else if (error === 'format') message = t('input.format');
  else if (error === 'decimals') message = t('input.decimals');
  else if (error === 'max') message = t('input.max', { max: formatKm(max) });

  return {
    parsed,
    error,
    message,
    inputProps: {
      type: 'text',
      inputMode: 'decimal',
      autoComplete: 'off',
      value: text,
      onChange: (e) => {
        const next = e.target.value;
        setText(next);
        const nextValue = kmInputValue(next, { max });
        if (!sameKmValue(nextValue, value)) onValueChange(nextValue);
      },
      onBlur: () => {
        setTouched(true);
        if (parsed.ok) setText(formatKmInput(parsed.value));
      },
      'aria-invalid': error != null,
    },
    touch: () => setTouched(true),
  };
}
