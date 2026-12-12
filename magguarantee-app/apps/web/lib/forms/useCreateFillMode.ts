'use client';

// React glue of «Tryb uzupełniania danych» in a create form (docs/14
// §19.12.1, §19.12.5). One call per form dialog:
//
//   const fill = useCreateFillMode({ open, isEdit, onTurnedOn, onStrictRecheck });
//   fill.fillMode   — create AND the LIVE mode is on (D8: unknown / failed → off);
//   fill.notice     — 'notice' while on, 'turnedOff' once it went off during
//                     THIS open (never for an edit, never when it was never on);
//   fill.markSubmit — call right before the create mutation: remembers that
//                     this save went out in the mode;
//   fill.recheckAfterRefusal(err) — the create's `onError` asks first: a
//                     400 / 422 of a save sent in the mode re-reads the mode;
//                     still on → `false` (a real error of a typed value, the
//                     form handles it as usual); now off → `true` and, once
//                     the form re-rendered strict, `onStrictRecheck` runs
//                     (`form.trigger()`, the file checks, focus — the form's
//                     own submit checks without the submit).
//
// `onTurnedOn` — the mode came on while the form was OPEN (not: opened in the
// mode): the form drops the errors the strict check showed for keys that are
// optional now, and un-answers a pre-selected «Certyfikat L».

import { useCallback, useEffect, useRef, useState } from 'react';

import { isFillModeRecheckStatus } from '@/lib/api/problemCode';
import { useDataFillMode } from '@/lib/hooks/useDataFillMode';

import type { DataFillModeNoticeVariant } from '@/components/forms/DataFillModeNotice';

export interface CreateFillModeOptions {
  open: boolean;
  isEdit: boolean;
  /** The mode came on while this create form was open. */
  onTurnedOn?: () => void;
  /** A save refused in the mode found the mode off — validate strictly now. */
  onStrictRecheck?: () => void;
}

export interface CreateFillModeHandle {
  fillMode: boolean;
  notice: DataFillModeNoticeVariant | null;
  markSubmit: () => void;
  recheckAfterRefusal: (err: unknown) => Promise<boolean>;
}

export function useCreateFillMode({
  open,
  isEdit,
  onTurnedOn,
  onStrictRecheck,
}: CreateFillModeOptions): CreateFillModeHandle {
  const { active, refresh } = useDataFillMode();
  const fillMode = !isEdit && active;

  const [wasOn, setWasOn] = useState(false);
  const [recheck, setRecheck] = useState(false);
  const submittedInMode = useRef(false);
  const last = useRef({ open: false, fillMode: false });
  const onTurnedOnRef = useRef(onTurnedOn);
  onTurnedOnRef.current = onTurnedOn;
  const onStrictRecheckRef = useRef(onStrictRecheck);
  onStrictRecheckRef.current = onStrictRecheck;

  useEffect(() => {
    const prev = last.current;
    last.current = { open, fillMode };
    if (!open) {
      setWasOn(false);
      setRecheck(false);
      submittedInMode.current = false;
      return;
    }
    if (fillMode) setWasOn(true);
    // On while OPEN — opening in the mode is the seed's job, not this.
    if (prev.open && fillMode && !prev.fillMode) onTurnedOnRef.current?.();
  }, [open, fillMode]);

  // After the refusal found the mode off: wait for the strict render (the
  // resolver RHF reads is the one of the latest render), then check.
  useEffect(() => {
    if (!recheck || fillMode) return;
    setRecheck(false);
    onStrictRecheckRef.current?.();
  }, [recheck, fillMode]);

  const markSubmit = useCallback(() => {
    submittedInMode.current = fillMode;
  }, [fillMode]);

  const recheckAfterRefusal = useCallback(
    async (err: unknown): Promise<boolean> => {
      if (!submittedInMode.current || !isFillModeRecheckStatus(err)) return false;
      submittedInMode.current = false;
      if (await refresh()) return false;
      setRecheck(true);
      return true;
    },
    [refresh],
  );

  const notice: DataFillModeNoticeVariant | null = fillMode
    ? 'notice'
    : !isEdit && wasOn
      ? 'turnedOff'
      : null;

  return { fillMode, notice, markSubmit, recheckAfterRefusal };
}
