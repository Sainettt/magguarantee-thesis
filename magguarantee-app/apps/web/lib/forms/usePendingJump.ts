'use client';

// React glue of the jump to a «Do uzupełnienia» field (docs/14 §19.11.7,
// `pendingJump.ts`). One call per edit form:
//
//   const pendingJump = usePendingJump(open, isEdit ? focusPendingField : undefined);
//   <FormDialog … onOpenAutoFocus={pendingJump.onOpenAutoFocus}>
//     <form ref={pendingJump.formRef} …>
//
// - `onOpenAutoFocus` — `undefined` without a request, so the dialog focuses
//   exactly as before; with one, it holds the dialog's first-field focus when
//   an anchor is there (`shouldHoldOpenAutoFocus`).
// - The jump runs from the form's own `open` effect, not from the dialog's
//   autofocus: the hand-rolled `DialogContent` skips its autofocus when it was
//   mounted already open (its portal waits for `mounted`), and the jump must
//   not hinge on that.
// - The request is read once, when the dialog opens. A host that changes it
//   while the form is open does not re-jump under the user's typing.

import { useCallback, useEffect, useRef, type RefObject } from 'react';

import {
  browserPendingJumpEnv,
  schedulePendingJump,
  shouldHoldOpenAutoFocus,
  type PendingJumpRequest,
} from './pendingJump';

export interface PendingJumpHandle {
  /** On the `<form>` — the scope the anchors are looked up in. */
  formRef: RefObject<HTMLFormElement | null>;
  /** For `<FormDialog onOpenAutoFocus>`; `undefined` without a request. */
  onOpenAutoFocus: ((event: Event) => void) | undefined;
}

export function usePendingJump(
  open: boolean,
  request: PendingJumpRequest | undefined,
): PendingJumpHandle {
  const formRef = useRef<HTMLFormElement | null>(null);
  const requestRef = useRef(request);
  requestRef.current = request;

  useEffect(() => {
    if (!open) return;
    const requested = requestRef.current;
    if (requested === undefined) return;
    return schedulePendingJump(() => formRef.current, requested, browserPendingJumpEnv(window));
  }, [open]);

  const holdAutoFocus = useCallback((event: Event) => {
    if (shouldHoldOpenAutoFocus(formRef.current, requestRef.current)) event.preventDefault();
  }, []);

  return {
    formRef,
    onOpenAutoFocus: request === undefined ? undefined : holdAutoFocus,
  };
}
