'use client';

// docs/14 §19.4 C.7 — «Odrzucić dokument?». The verifier rejects one pending
// file with a required reason; the carrier reads it in the «Dokumenty» tab and
// gets it by e-mail (docs/22 §7). Recipe §17.5.5 / §7.10.2: `max-w-md`,
// `await` the request, close on success, stay open on failure.
//
// Answers (`verificationDecisionError`):
//   200                 → toast «Odrzucono: {document}», close; the queue drops
//                         the row (`useRejectDocument` updates the cache).
//   409 / 404 (stale)   → `role="alert"` above the footer, the primary goes,
//                         «Anuluj» becomes «Zamknij», the queue is refreshed.
//   422 (reason)        → under the field (the form refuses < 3 first).
//   network / 5xx       → `common.errorGeneric` toast; the dialog stays open
//                         with the text kept and focus back in the field.
//
// While the request runs the field is `readOnly` (not `disabled`): a disabled
// control drops focus, and the hand-rolled <Dialog> would not get it back.

import { zodResolver } from '@hookform/resolvers/zod';
import { useTranslations } from 'next-intl';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import type { DocumentVerificationItem } from '@magguarantee/shared';

import { FormDescription, FormItem, FormLabel, FormMessage } from '@/components/forms/Form';
import { Button } from '@/components/ui/Button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/Dialog';
import { Textarea } from '@/components/ui/Textarea';
import {
  DOCUMENT_REJECT_REASON_MAX,
  rejectReasonFormSchema,
  verificationDecisionError,
  type RejectReasonFormValues,
} from '@/lib/documents/verificationDecision';
import { verificationItemKey } from '@/lib/documents/verificationQueue';
import {
  useInvalidateVerificationViews,
  useRejectDocument,
} from '@/lib/hooks/useDocumentVerification';
import { useDocumentVerificationLabels } from '@/lib/hooks/useDocumentVerificationLabels';

export interface RejectDocumentDialogProps {
  /** The file to reject; `null` = closed. */
  item: DocumentVerificationItem | null;
  onOpenChange: (open: boolean) => void;
  /**
   * The file left (or is about to leave) the queue — rejected now, or decided
   * by someone else (409). The page moves focus on once its row is gone (C.6).
   */
  onDecided?: (item: DocumentVerificationItem) => void;
}

export default function RejectDocumentDialog({
  item,
  onOpenChange,
  onDecided,
}: RejectDocumentDialogProps) {
  const t = useTranslations('documentVerification');
  const tCommon = useTranslations('common');
  const labels = useDocumentVerificationLabels();
  const open = item !== null;

  const fieldId = useId();
  const hintId = `${fieldId}-hint`;

  const schema = useMemo(
    () => rejectReasonFormSchema({ tooShort: t('reject.reasonTooShort') }),
    [t],
  );
  const form = useForm<RejectReasonFormValues>({
    resolver: zodResolver(schema),
    mode: 'onChange',
    defaultValues: { reason: '' },
  });

  // 409 «already decided / deleted» — the dialog then only informs.
  const [stale, setStale] = useState(false);
  const itemKey = item ? verificationItemKey(item) : null;
  useEffect(() => {
    if (!itemKey) return;
    form.reset({ reason: '' });
    setStale(false);
  }, [itemKey, form]);

  const rejectM = useRejectDocument();
  const invalidate = useInvalidateVerificationViews();
  const submitting = rejectM.isPending;

  // After a 409 the primary disappears — give focus to «Zamknij» instead of
  // letting it fall to <body>.
  const closeRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (stale && !submitting) closeRef.current?.focus();
  }, [stale, submitting]);

  const onSubmit = form.handleSubmit(async ({ reason }) => {
    if (!item) return;
    try {
      await rejectM.mutateAsync({ item, reason: reason.trim() });
      toast.success(t('rejectedToast', { document: labels.document(item) }));
      onDecided?.(item);
      onOpenChange(false);
    } catch (err) {
      const kind = verificationDecisionError(err);
      if (kind === 'stale') {
        invalidate(item);
        onDecided?.(item);
        setStale(true);
        return;
      }
      if (kind === 'reasonTooShort') {
        form.setError('reason', { message: t('reject.reasonTooShort') }, { shouldFocus: true });
        return;
      }
      toast.error(tCommon('errorGeneric'));
      form.setFocus('reason');
    }
  });

  const error = form.formState.errors.reason?.message;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <form
          noValidate
          onSubmit={(e) => {
            // The dialog is portalled, but React events still bubble through
            // the component tree — keep the submit away from any outer form.
            e.stopPropagation();
            void onSubmit(e);
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('reject.title')}</DialogTitle>
            <DialogDescription className="break-words">
              {item
                ? t('reject.description', {
                    carrier: labels.carrier(item),
                    document: labels.document(item),
                    fileName: item.fileName,
                  })
                : null}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <FormItem>
              <FormLabel htmlFor={fieldId} required>
                {t('reject.reasonLabel')}
              </FormLabel>
              <Textarea
                id={fieldId}
                rows={3}
                maxLength={DOCUMENT_REJECT_REASON_MAX}
                autoFocus
                aria-required
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? undefined : hintId}
                readOnly={submitting}
                disabled={stale}
                {...form.register('reason')}
              />
              {error ? (
                <FormMessage>{error}</FormMessage>
              ) : (
                <FormDescription id={hintId}>{t('reject.reasonHint')}</FormDescription>
              )}
            </FormItem>

            {stale && (
              <p role="alert" className="text-sm text-danger-dark dark:text-danger">
                {t('errors.stale')}
              </p>
            )}
          </div>

          <DialogFooter>
            <Button
              ref={closeRef}
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => onOpenChange(false)}
              disabled={submitting}
            >
              {stale ? tCommon('close') : tCommon('cancel')}
            </Button>
            {!stale && (
              <Button
                type="submit"
                variant="destructive"
                size="sm"
                aria-busy={submitting || undefined}
                disabled={submitting || !form.formState.isValid}
              >
                {submitting ? tCommon('saving') : t('reject.confirm')}
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export { RejectDocumentDialog };
