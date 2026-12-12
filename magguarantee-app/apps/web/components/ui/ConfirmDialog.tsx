'use client';

// <ConfirmDialog> — the bare (no-reason) confirm variant of the destructive-
// confirm family (docs/14-design-system.md §7.1(a), §7.7.4). A centered
// <Dialog> with danger framing for irreversible actions that DON'T need a
// free-form justification (vs <ConfirmDeleteWithReasonDialog> which does).
//
// Behaviour mirrors the reason variant: `await onConfirm()`, close on resolve,
// stay OPEN on reject so the parent can surface an error toast and the user can
// retry. The confirm button is `<Button variant="destructive">`.
//
// Additive slots (Teams T2, docs/14 §7.9.20 B / G — both default to the old
// behaviour): `details` — computed consequences under the body (a list of the
// vehicles a save moves, a count, its skeleton or error); `confirmDisabled` —
// keeps the confirm button off until those consequences are known.

import { useState, type ReactNode } from 'react';

import { Button } from '@/components/ui/Button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/Dialog';

export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  body: string;
  /**
   * Extra content under `body` — a consequence the dialog computed (list,
   * count, its loading skeleton or `role="alert"` error). Not part of the
   * dialog's accessible description: give an error `role="alert"`.
   */
  details?: ReactNode;
  /** Confirm button label, e.g. «Wyczyść». */
  confirmLabel: string;
  cancelLabel: string;
  /** Keeps the confirm button disabled (e.g. while `details` is still loading). */
  confirmDisabled?: boolean;
  /**
   * Runs the action. Awaited — the dialog closes on resolve and stays open on
   * reject (parent toasts). May be sync or async.
   */
  onConfirm: () => void | Promise<void>;
}

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  body,
  details,
  confirmLabel,
  cancelLabel,
  confirmDisabled = false,
  onConfirm,
}: ConfirmDialogProps) {
  const [busy, setBusy] = useState(false);

  const handleConfirm = async () => {
    setBusy(true);
    try {
      await onConfirm();
      onOpenChange(false);
    } catch {
      // Stay open; parent surfaces the error toast so the user can retry.
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{body}</DialogDescription>
          {details ? <div className="mt-2">{details}</div> : null}
        </DialogHeader>
        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => onOpenChange(false)}
            disabled={busy}
          >
            {cancelLabel}
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            onClick={handleConfirm}
            disabled={busy || confirmDisabled}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
