'use client';

// <CarrierDocumentUploadDialog> — «Dodaj dokument: {document}» (docs/14
// §19.9.3): one missing company document of the carrier card, uploaded right
// from its «Brakujące dokumenty» row. `<Dialog>` `max-w-md` on the §19.4 C.7
// recipe (`RejectDocumentDialog`): await the request, close on success, stay
// open — with the file, the date and the register choice kept — on failure.
//
//   insurance / registry_ceidg / registry_krs / registry_foreign / cabotage_de_insurance
//     → one <FileWithExpiry> of the fixed category (the date follows
//       `DOCUMENT_EXPIRY_RULE.carrier`: OCP and kabotaż DE dated, the
//       registers not), `POST /carriers/:id/attachments`
//       (`carrier_documents.add`). `registry_foreign` shows the D4 line
//       «Niemcy · HRB 19445, …» under the carrier's name (§19.18.4);
//   registry_unset («Wybierz rejestr»)
//     → the CEIDG / KRS / Zagraniczny radiogroup of the carrier form (§19.2,
//       §19.18.2), nothing pre-selected, then — in a <RevealInset> — for
//       «Zagraniczny» «Kraj rejestru» + «Nazwa i numer rejestru», and the file
//       of the chosen kind; sent as ONE `PATCH /carriers/:id` multipart
//       `registryKind` (+ `registryCountry` + `registryDetails`) + `registry`
//       (`carriers.write`) — the api wants the file in the same request as
//       the kind (`carrier-document-rules.ts`).
//
// A staff upload is `approved` at once, so the item leaves
// `CarrierDto.missingDocuments` with the refetch the mutation hooks trigger.
//
// Errors (§19.9.5, §19.18.2): 422 `CARRIER_DOCUMENT_REQUIRED` /
// `CARRIER_REGISTRY_KIND_MISMATCH` on the file, 422 `DOCUMENT_EXPIRY_*` on the
// date, 422 `CARRIER_REGISTRY_DETAILS_REQUIRED` on the register field(s) empty
// here (both filled → the problem detail verbatim), 422
// `CARRIER_REGISTRY_DETAILS_NOT_ALLOWED` and anything else → a `role="alert"`
// line above the footer (`common.errorGeneric` without a detail). Toast only
// on success. While the request runs «Zapisz» spins and nothing closes the
// dialog (Anuluj, ×, Esc, the overlay).
//
// Initial focus (§19.9.6): the file strip; for `registry_unset` the first
// register option. <DialogContent> focuses its first focusable on open (here
// the hidden file input); this component's own effect runs after the child's
// and moves focus to the right control — the dialog stays mounted while closed
// so both effects fire on the `open` flip. After a refusal: the first wrong
// control in the order radiogroup → Kraj → Nazwa i numer → file.

import { Loader2 } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useId, useMemo, useState } from 'react';
import { toast } from 'sonner';
import {
  CARRIER_REGISTRY_DETAILS_MAX,
  CARRIER_REGISTRY_KINDS,
  type CarrierDto,
  type CarrierMissingDocument,
  type CarrierRegistryKind,
} from '@magguarantee/shared';

import { FileWithExpiry } from '@/components/forms/FileWithExpiry';
import {
  pickNewFiles,
  slotExpiryIssue,
  slotExpiryPart,
} from '@/components/forms/fileWithExpiryState';
import { FormField, FormLabel, FormMessage } from '@/components/forms/Form';
import { RevealInset } from '@/components/forms/RevealInset';
import { Button } from '@/components/ui/Button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/Dialog';
import type { FileUploadItem, FileUploadLabels } from '@/components/ui/FileUpload';
import { Input } from '@/components/ui/Input';
import {
  registryDetailsFormIssues,
  registryDetailsWire,
  type RegistryDetailsIssue,
} from '@/lib/carriers/carrierForm';
import { registryKindLabelKey } from '@/lib/carriers/carrierFormDocuments';
import { formatRegistryForeign } from '@/lib/carriers/registryCountries';
import {
  carrierDocumentRequiredProblem,
  documentExpiryProblem,
  isRegistryKindMismatch,
  problemDetail,
  registryDetailsProblem,
} from '@/lib/documents/documentProblems';
import { useUpdateCarrier, useUploadCarrierAttachment } from '@/lib/hooks/useCarriers';
import { SUPPRESS_GLOBAL_ERROR } from '@/lib/query/globalErrors';
import { cn } from '@/lib/utils';

import {
  documentUploadCategory,
  documentUploadLabelKey,
  documentUploadRule,
  missingDocumentAction,
  registryFileLabelKey,
} from './missingDocuments';
import { RegistryCountrySelect } from './RegistryCountrySelect';

export interface CarrierDocumentUploadDialogProps {
  /** The carrier of the card; `null` (or no `item`) = closed. */
  carrier: CarrierDto | null;
  /** The missing document to add; `null` = closed. */
  item: CarrierMissingDocument | null;
  /** «Anuluj», ×, Esc, the overlay — back to the card unchanged. */
  onClose: () => void;
  /** The upload went through — back to the refreshed card. */
  onSaved: () => void;
}

export function CarrierDocumentUploadDialog({
  carrier,
  item,
  onClose,
  onSaved,
}: CarrierDocumentUploadDialogProps) {
  const t = useTranslations('carriers');
  const tCommon = useTranslations('common');
  const tFile = useTranslations('fileUpload');
  const tExpiry = useTranslations('fileUpload.expiry');
  const locale = useLocale();
  const baseId = useId();
  const slotId = `${baseId}-doc`;
  const fileId = `${slotId}-file`;
  const dateId = `${slotId}-expiresAt`;
  const radioId = (kind: CarrierRegistryKind) => `${baseId}-registry-${kind}`;
  const registryLabelId = `${baseId}-registry-label`;
  const registryHintId = `${baseId}-registry-hint`;
  const countryId = `${baseId}-registry-country`;
  const detailsId = `${baseId}-registry-details`;
  const detailsHintId = `${detailsId}-hint`;
  const submitId = `${baseId}-submit`;

  const open = carrier !== null && item !== null;

  const [files, setFiles] = useState<FileUploadItem[]>([]);
  const [expiresAt, setExpiresAt] = useState('');
  const [registryKind, setRegistryKind] = useState<CarrierRegistryKind | null>(null);
  const [country, setCountry] = useState('');
  const [details, setDetails] = useState('');
  const [fileError, setFileError] = useState<string | undefined>(undefined);
  const [dateError, setDateError] = useState<string | undefined>(undefined);
  const [registryError, setRegistryError] = useState<string | undefined>(undefined);
  const [countryError, setCountryError] = useState<string | undefined>(undefined);
  const [detailsError, setDetailsError] = useState<string | undefined>(undefined);
  const [formError, setFormError] = useState<string | null>(null);

  // A fresh slate for every opening (another carrier / item, or the same one
  // again) — adjusted during render, so the previous session never flashes.
  const sessionKey = open ? `${carrier.id}:${item}` : null;
  const [session, setSession] = useState<string | null>(null);
  if (sessionKey !== session) {
    setSession(sessionKey);
    if (sessionKey !== null) {
      setFiles([]);
      setExpiresAt('');
      setRegistryKind(null);
      setCountry('');
      setDetails('');
      setFileError(undefined);
      setDateError(undefined);
      setRegistryError(undefined);
      setCountryError(undefined);
      setDetailsError(undefined);
      setFormError(null);
    }
  }

  const uploadM = useUploadCarrierAttachment({ meta: SUPPRESS_GLOBAL_ERROR });
  const updateM = useUpdateCarrier({ meta: SUPPRESS_GLOBAL_ERROR });
  const submitting = uploadM.isPending || updateM.isPending;

  const choosesRegistry = item !== null && missingDocumentAction(item).kind === 'chooseRegistry';
  const rule = item ? documentUploadRule(item, registryKind) : 'none';

  // §19.9.6 — the file strip, or the first register option. Runs on the open
  // flip and on another item only (`initialFocusId` follows the item).
  const initialFocusId = choosesRegistry ? radioId(CARRIER_REGISTRY_KINDS[0]) : fileId;
  useEffect(() => {
    if (!open) return;
    document.getElementById(initialFocusId)?.focus();
  }, [open, sessionKey, initialFocusId]);

  // Focus after a refusal goes to the control it is about. Deferred until the
  // request has settled: while it runs the controls are disabled and a
  // disabled control cannot take focus.
  const [focusTarget, setFocusTarget] = useState<string | null>(null);
  useEffect(() => {
    if (focusTarget === null || submitting) return;
    document.getElementById(focusTarget)?.focus();
    setFocusTarget(null);
  }, [focusTarget, submitting]);

  const fileLabels = useMemo<FileUploadLabels>(
    () => ({
      prompt: tFile('prompt'),
      promptCompact: tFile('promptCompact'),
      constraints: tFile('constraints'),
      errTooLarge: tFile('errTooLarge'),
      errWrongType: tFile('errWrongType'),
      errUploadFailed: tFile('errUploadFailed'),
      retry: tFile('retry'),
      dropzoneAria: tFile('dropzoneAria'),
      removeAria: (name: string) => tFile('removeAria', { name }),
      change: tFile('change'),
    }),
    [tFile],
  );

  if (!open) {
    // Keep <Dialog> mounted (closed) so its focus effect fires on the open flip.
    return (
      <Dialog open={false} onOpenChange={() => undefined}>
        <DialogContent />
      </Dialog>
    );
  }

  const documentName = t(`documents.${documentUploadLabelKey(item)}`);
  const kindLabel = (kind: CarrierRegistryKind) => t(`documents.${registryKindLabelKey(kind)}`);
  const fileLabel =
    choosesRegistry && registryKind !== null
      ? t(`documents.${registryFileLabelKey(registryKind)}`)
      : documentName;
  const category = documentUploadCategory(item, registryKind);
  // §19.18.4 — the D4 line of the carrier's foreign register, under its name.
  const foreignLine =
    item === 'registry_foreign'
      ? formatRegistryForeign(carrier.registryCountry, carrier.registryDetails, locale)
      : '';

  const countryMessage = (): string => t('documents.registryCountryRequired');
  const detailsMessage = (issue: RegistryDetailsIssue): string =>
    issue === 'tooLong' ? t('documents.registryDetailsTooLong') : t('documents.registryDetailsRequired');

  /** The «file missing» message of the slot (the carrier form's wording; `{kind}` = the code). */
  const requiredMessage = (): string => {
    switch (category) {
      case 'insurance':
        return t('documents.required.insurance');
      case 'cabotage_de_insurance':
        return t('documents.required.cabotage');
      default:
        // A register — the ICU `select` of the kind code (§19.18.7 D6). Before
        // a choice it is unreachable: the register is checked first.
        return t('documents.required.registry', { kind: category ?? 'other' });
    }
  };

  const handleOpenChange = (next: boolean) => {
    // Nothing closes the dialog while the request runs (§19.9.5).
    if (!next && !submitting) onClose();
  };

  const clearErrors = () => {
    setFileError(undefined);
    setDateError(undefined);
    setCountryError(undefined);
    setDetailsError(undefined);
    setFormError(null);
  };

  /** The register fields' check of «Zagraniczny» (the form's rules). */
  const registryValues = () => ({ registryKind, registryCountry: country, registryDetails: details });

  const applyError = (err: unknown) => {
    if (carrierDocumentRequiredProblem(err)) {
      setFileError(requiredMessage());
      setFocusTarget(fileId);
      return;
    }
    if (isRegistryKindMismatch(err)) {
      setFileError(t('documents.registryKindMismatch'));
      setFocusTarget(fileId);
      return;
    }
    const expiry = documentExpiryProblem(err);
    if (expiry) {
      setDateError(
        expiry.code === 'DOCUMENT_EXPIRY_REQUIRED' ? tExpiry('required') : tExpiry('pickFileFirst'),
      );
      setFocusTarget(dateId);
      return;
    }
    const registryProblem = registryDetailsProblem(err);
    if (registryProblem === 'required') {
      // On the field(s) empty here; both filled here → the api's detail.
      const issues = registryDetailsFormIssues(registryValues());
      const countryEmpty = issues.registryCountry === 'required';
      const detailsEmpty = issues.registryDetails === 'required';
      if (countryEmpty) setCountryError(countryMessage());
      if (detailsEmpty) setDetailsError(detailsMessage('required'));
      if (countryEmpty || detailsEmpty) {
        setFocusTarget(countryEmpty ? countryId : detailsId);
        return;
      }
      setFormError(problemDetail(err) ?? tCommon('errorGeneric'));
      setFocusTarget(submitId);
      return;
    }
    if (registryProblem === 'notAllowed') {
      // A desync, never the user's input (§19.18.0 D7) — the form-level line.
      setFormError(t('documents.registryDetailsNotAllowed'));
      setFocusTarget(submitId);
      return;
    }
    setFormError(problemDetail(err) ?? tCommon('errorGeneric'));
    // The alert is announced (`role="alert"`); focus waits on «Zapisz» for a retry.
    setFocusTarget(submitId);
  };

  const onSubmit = async () => {
    if (submitting) return;
    clearErrors();
    setRegistryError(undefined);

    if (choosesRegistry && registryKind === null) {
      setRegistryError(t('documents.registryRequired'));
      setFocusTarget(radioId(CARRIER_REGISTRY_KINDS[0]));
      return;
    }
    // Every gap at once; focus on the first: Kraj → Nazwa i numer → file.
    const order: string[] = [];
    if (choosesRegistry) {
      const issues = registryDetailsFormIssues(registryValues());
      if (issues.registryCountry) {
        setCountryError(countryMessage());
        order.push(countryId);
      }
      if (issues.registryDetails) {
        setDetailsError(detailsMessage(issues.registryDetails));
        order.push(detailsId);
      }
    }
    const file = pickNewFiles(files)[0];
    if (!file || category === null) {
      setFileError(requiredMessage());
      order.push(fileId);
    } else if (slotExpiryIssue({ rule, files, expiresAt }) !== null) {
      setDateError(tExpiry('required'));
      order.push(dateId);
    }
    if (order.length > 0) {
      setFocusTarget(order[0] ?? fileId);
      return;
    }
    if (!file || category === null) return; // unreachable — pushed `fileId` above

    try {
      if (choosesRegistry && registryKind !== null) {
        await updateM.mutateAsync({
          id: carrier.id,
          // The country / line ride only with «Zagraniczny» (§19.18.2).
          body: { registryKind, ...registryDetailsWire(registryValues()) },
          files: { registry: file },
        });
      } else {
        await uploadM.mutateAsync({
          carrierId: carrier.id,
          category,
          file,
          expiresAt: slotExpiryPart({ rule, files, expiresAt }) ?? null,
        });
      }
      toast.success(t('documentUpload.success'));
      onSaved();
    } catch (err) {
      applyError(err);
    }
  };

  const slot = (
    <FileWithExpiry
      id={slotId}
      fileLabel={fileLabel}
      fileRequired
      rule={rule}
      files={files}
      onFilesChange={(items) => {
        setFiles(items);
        setFileError(undefined);
        setDateError(undefined);
        setFormError(null);
      }}
      fileLabels={fileLabels}
      fileInvalid={Boolean(fileError)}
      fileError={fileError}
      expiresAt={expiresAt}
      onExpiresAtChange={(v) => {
        setExpiresAt(v);
        setDateError(undefined);
      }}
      expiryError={dateError}
      disabled={submitting}
    />
  );

  // «Zagraniczny» — Kraj → Nazwa i numer, above the file (§19.18.2 D2).
  const foreignFields = (
    <>
      <FormField
        label={t('documents.registryCountry')}
        required
        error={countryError}
        errorId={`${countryId}-error`}
        htmlFor={countryId}
      >
        {/* docs/41 stage 5a — a <SearchSelect>; the errors clear on a pick only. */}
        <RegistryCountrySelect
          id={countryId}
          className="w-full sm:max-w-xs"
          value={country}
          disabled={submitting}
          invalid={Boolean(countryError)}
          describedBy={countryError ? `${countryId}-error` : undefined}
          onChange={(code) => {
            setCountry(code);
            setCountryError(undefined);
            setFormError(null);
          }}
        />
      </FormField>
      <FormField
        label={t('documents.registryDetails')}
        required
        error={detailsError}
        htmlFor={detailsId}
        description={<span id={detailsHintId}>{t('documents.registryDetailsHint')}</span>}
      >
        <Input
          id={detailsId}
          value={details}
          maxLength={CARRIER_REGISTRY_DETAILS_MAX}
          autoComplete="off"
          placeholder={t('documents.registryDetailsPlaceholder')}
          disabled={submitting}
          aria-invalid={detailsError ? true : undefined}
          aria-describedby={detailsError ? undefined : detailsHintId}
          onChange={(e) => {
            setDetails(e.target.value);
            setDetailsError(undefined);
            setFormError(null);
          }}
        />
      </FormField>
    </>
  );

  return (
    <Dialog open onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-md">
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            // The dialog is portalled, but React events still bubble through
            // the component tree — keep the submit away from any outer form.
            e.stopPropagation();
            void onSubmit();
          }}
        >
          <DialogHeader>
            <DialogTitle className="break-words">
              {t('documentUpload.title', { document: documentName })}
            </DialogTitle>
            <DialogDescription className="break-words">
              {carrier.name ?? carrier.login}
            </DialogDescription>
            {foreignLine !== '' && (
              <p className="break-words text-xs text-text-sub">{foreignLine}</p>
            )}
          </DialogHeader>

          <div className="space-y-4">
            {choosesRegistry ? (
              <div className="space-y-2">
                <FormLabel id={registryLabelId} required>
                  {t('documents.registry')}
                </FormLabel>
                <div
                  role="radiogroup"
                  aria-labelledby={registryLabelId}
                  aria-describedby={registryHintId}
                  aria-invalid={registryError ? true : undefined}
                  className="grid gap-2 sm:grid-cols-3"
                >
                  {CARRIER_REGISTRY_KINDS.map((kind) => (
                    <label
                      key={kind}
                      className={cn(
                        'relative flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm max-sm:min-h-11',
                        'focus-within:ring-[3px] focus-within:ring-brand/25',
                        registryKind === kind
                          ? 'border-brand/60 bg-brand-50/40 font-semibold text-text dark:bg-brand/10'
                          : 'border-border text-text-sub hover:bg-input',
                        registryError && registryKind !== kind && 'border-danger',
                        submitting && 'cursor-not-allowed opacity-70',
                      )}
                    >
                      <input
                        id={radioId(kind)}
                        type="radio"
                        name={`${baseId}-registryKind`}
                        value={kind}
                        className="sr-only"
                        checked={registryKind === kind}
                        disabled={submitting}
                        onChange={() => {
                          setRegistryKind(kind);
                          setRegistryError(undefined);
                          // A staged file belongs to the kind it was picked for;
                          // the country / line are kept (back on «Zagraniczny»
                          // they are still there).
                          if (registryKind !== kind) setFiles([]);
                          clearErrors();
                        }}
                      />
                      {kindLabel(kind)}
                    </label>
                  ))}
                </div>
                <p id={registryHintId} className="text-xs text-text-sub">
                  {t('documents.registryHint')}
                </p>
                {registryError && <FormMessage>{registryError}</FormMessage>}
                {registryKind !== null && (
                  <RevealInset className={registryKind === 'foreign' ? 'space-y-4' : undefined}>
                    {registryKind === 'foreign' && foreignFields}
                    {slot}
                  </RevealInset>
                )}
              </div>
            ) : (
              slot
            )}

            {formError && (
              <p role="alert" className="break-words text-sm text-danger-dark dark:text-danger">
                {formError}
              </p>
            )}
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => handleOpenChange(false)}
              disabled={submitting}
            >
              {tCommon('cancel')}
            </Button>
            <Button
              id={submitId}
              type="submit"
              size="sm"
              aria-busy={submitting || undefined}
              disabled={submitting}
            >
              {submitting && (
                <Loader2 size={14} className="animate-spin motion-reduce:animate-none" aria-hidden />
              )}
              {submitting ? tCommon('saving') : tCommon('save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
