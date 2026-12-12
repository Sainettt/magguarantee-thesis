'use client';

// Create / edit dialog for a driver — centered <FormDialog> (docs/14 §13.1,
// §13.5). Replaces the legacy right-side DriverSheet. Sections top-to-bottom:
// Dane osobowe · Kontakt · Narodowość i języki · ADR · Notatki.
//
// The phone-prefix selector is INDEPENDENT of Narodowość (§13.5): it drives the
// <MaskedPhoneInput> `country` format hints only; the ADR checkbox reveals a
// classes multi-select (min. 1) + the required świadectwo as a
// <FileWithExpiry> pair (docs/14 §13.2.5): the file and the «Ważny do» date of
// the NEW file (`adrExpiresAt`, rule `required`), disabled until a file is
// picked.
//
// POST/PATCH are multipart/form-data (the ADR świadectwo is a scanned file).
// Files (and the date of the new one) live in component `useState`, handed to
// the mutation separately.
//
// STORED FILES (docs/14 §13.2.6, customer decisions 2026-11-04 / 2026-11-12):
// removing a stored świadectwo needs `carrier_documents.delete` (admin and
// opiekun by role since 2026-11-12; the api scopes the opiekun to his own
// carriers). Without it (a staff member whose `.delete` was revoked) the slot
// runs `keepExisting` (no «×» on the stored chip, «Dodaj nowy plik» adds the
// new świadectwo next to it) and `removeAttachmentIds` is never sent (the api
// would answer 403 `ATTACHMENT_REMOVE_FORBIDDEN`).
//
// LOCKED CARRIER (docs/14 §19.9.2, 2026-11-12): `lockedCarrier` — a single
// create for one carrier from the carrier card's «Brak: Kierowca» chip:
// read-only «Przewoźnik», title «Nowy kierowca — {carrier}», no stepper,
// «Anuluj / Zapisz», no session draft; `onCompleted` replaces `onClose` after
// the save. Modes: `lib/forms/fleetFormMode.ts`.
//
// «DO UZUPEŁNIENIA» (docs/14 §19.10, docs/36 §3.1 p. 12, decisions 9 / 15): a
// key of `driver.pendingFields` (`phone`, `idDocumentNumber`, `nationality`,
// `languages`, `licenseExpiry`) opens EMPTY — blank inputs, «Wybierz…», no
// language chips, a blank date — with the badge after its label while it
// stays empty. The edit validates with the create rules, so
// `tolerateEmptyKeys` lets a still-empty MARKED key pass and keeps it out of
// the body (`languages: []` would be a 400); a driver without marks validates
// like the create, a `NULL` licence expiry included (decision 15). An answer is
// sent even when it equals the placeholder (`OTHER`) — it clears the mark.
//
// JUMP TO THE FIELD (docs/14 §19.11.7): each marked key's field wrapper is a
// `data-pending-anchor`; `focusPendingField` (edit only) opens the form
// scrolled to that field — or the first one — focused and ringed
// (`lib/forms/usePendingJump.ts`). «Języki» is focused on the <MultiSelect>
// trigger, which a focus does not open.
//
// NON-FIELD MARK `adrCertificateFile` (docs/37 §4.5–4.7, docs/14 §19.12.4):
// ADR ticked without an approved świadectwo. The edit shows the SOLID badge
// after the slot label while the slot holds no new file, the slot is its jump
// anchor (the pick button) and — by the MARK, not by the mode — the file is
// not required while it stands (the ADR classes stay required; a new file
// still needs its date).
//
// «TRYB UZUPEŁNIANIA DANYCH» (docs/14 §19.12.3, §19.12.5): a CREATE while the
// live mode is on validates with the api's relaxed schema: carrier, first and
// last name keep their `*` (and the ADR classes — data under a checkbox); the
// identity document, licence expiry, phone, nationality («Wybierz…»),
// languages and the świadectwo slot lose it and show the PREVIEW badge while
// empty. The footer counts the preview badges; the mode going off mid-form
// makes the form strict on the spot; a 400 / 422 of a save sent in the mode
// re-reads the mode first.

import { zodResolver } from '@hookform/resolvers/zod';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { toast } from 'sonner';
import {
  CreateDriverSchema,
  DriverLanguageSchema,
  DriverNationalitySchema,
  AdrClassSchema,
  EXTRA_PHONE_COUNTRIES,
  expiryRuleFor,
  type CreateDriverDto,
  type DriverAttachmentDto,
  type DriverDto,
  type DriverPendableField,
  type PhoneCountryCode,
  type UpdateDriverDto,
} from '@magguarantee/shared';

import { CarrierSelect } from '@/components/carriers/CarrierSelect';
import { PendingDataBadge } from '@/components/fleet/PendingDataBadge';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox';
import {
  type FileUploadItem,
  type FileUploadLabels,
} from '@/components/ui/FileUpload';
import { Input } from '@/components/ui/Input';
import { MultiSelect } from '@/components/ui/MultiSelect';
import { SearchSelect, type SearchSelectOption } from '@/components/ui/SearchSelect';
import { Textarea } from '@/components/ui/Textarea';
import { EntityAlreadyExistsNotice } from '@/components/carrier-onboarding/EntityAlreadyExistsNotice';
import { TemporaryPasswordRow } from '@/components/carrier-onboarding/TemporaryPasswordRow';
import { WizardStepper } from '@/components/carrier-onboarding/WizardStepper';
import { CountrySelect } from '@/components/forms/CountrySelect';
import {
  FormField,
  FormGrid,
  FormItem,
  FormLabel,
  FormMessage,
  FormSection,
} from '@/components/forms/Form';
import {
  FormDialog,
  FormDialogBody,
  FormDialogDescription,
  FormDialogFooter,
  FormDialogHeader,
  FormDialogTitle,
} from '@/components/forms/FormDialog';
import { RevealInset } from '@/components/forms/RevealInset';
import { ActiveStatusRow } from '@/components/forms/ActiveStatusRow';
import { DataFillModeNotice } from '@/components/forms/DataFillModeNotice';
import { DataFillModeSummary } from '@/components/forms/DataFillModeSummary';
import { FileWithExpiry } from '@/components/forms/FileWithExpiry';
import {
  hasAnyFile,
  hasNewFile,
  pickNewFiles,
  slotExpiryIssue,
  slotExpiryPart,
} from '@/components/forms/fileWithExpiryState';
import { MaskedPhoneInput } from '@/components/forms/MaskedPhoneInput';
import {
  documentExpiryProblem,
  isAttachmentRemoveForbidden,
} from '@/lib/documents/documentProblems';
import { collectRemovedIds } from '@/lib/documents/removedAttachments';
import {
  fleetFormCarrierField,
  fleetFormCarrierLabel,
  fleetFormDraftEnabled,
  fleetFormMode,
  fleetFormPresetCarrierId,
  fleetFormShowsClear,
  type LockedCarrier,
} from '@/lib/forms/fleetFormMode';
import {
  createFieldRequired,
  driverFillModeFormSchema,
  fileSlotTolerated,
  fillModePreviewKeys,
  fillModeRelaxedKeys,
} from '@/lib/forms/fillMode';
import { joinDescribedBy } from '@/lib/forms/describedBy';
import { onInvalidToast } from '@/lib/forms/onInvalidToast';
import {
  DRIVER_EDIT_STAND_INS,
  PENDING_FORM_EMPTY,
  pendingBadgeShown,
  pendingFieldKeysOf,
  pendingKeysOf,
  seedPendingEmpty,
  tolerateEmptyKeys,
} from '@/lib/forms/pendingFields';
import { pendingAnchorFor, type PendingJumpRequest } from '@/lib/forms/pendingJump';
import { useCreateFillMode } from '@/lib/forms/useCreateFillMode';
import { usePendingJump } from '@/lib/forms/usePendingJump';
import { useCan } from '@/lib/hooks/useCan';
import { useCreateDriver, useUpdateDriver } from '@/lib/hooks/useDrivers';
import { useFormDraft } from '@/lib/hooks/useFormDraft';
import { useReseedOnOpen } from '@/lib/hooks/useReseedOnOpen';
import { countryOption } from '@/lib/search/options/countryOption';

const DRAFT_KEY = 'draft:drivers:new';

/** Expiry rule of the świadectwo ADR (`DOCUMENT_EXPIRY_RULE.driver.adr`). */
const ADR_RULE = expiryRuleFor('driver', 'adr');

const EMPTY_DEFAULTS: CreateDriverDto = {
  carrierId: '' as unknown as string,
  firstName: '',
  lastName: '',
  phone: '',
  phone2: '',
  email: '',
  idDocumentNumber: '',
  licenseExpiry: '',
  notes: '',
  active: true,
  // Enum sentinel — empty string trips DriverNationalitySchema on submit.
  nationality: '' as unknown as CreateDriverDto['nationality'],
  languages: [],
  adr: false,
  adrClasses: [],
};

interface Props {
  open: boolean;
  driver: DriverDto | null;
  onClose: () => void;
  mode?: 'standalone' | 'wizard';
  /** Standalone create for ONE carrier (docs/14 §19.9.2) — read-only carrier, no draft. */
  lockedCarrier?: LockedCarrier | null;
  wizardCarrierId?: string;
  wizardCarrierLabel?: string;
  wizardTempPassword?: string | null;
  /** After a successful create: the wizard's next step, or — when given
   *  outside the wizard — called after the toast instead of `onClose`. */
  onCompleted?: (created: DriverDto) => void;
  onSkip?: () => void;
  onExit?: () => void;
  wizardCurrentStep?: 1 | 2 | 3 | 4;
  wizardCompletedSteps?: number[];
  wizardSkippedSteps?: number[];
  wizardEntityAlreadyExists?: boolean;
  /**
   * Edit only (create ignores it) — open on a «Do uzupełnienia» field: its
   * key, or `'first'` for the first marked field in form order (docs/14
   * §19.11.7). A key without a field on screen behaves as `'first'`; no
   * marked field at all — the form opens as without the prop.
   */
  focusPendingField?: PendingJumpRequest;
}

type FormValues = CreateDriverDto;

export function DriverFormDialog({
  open,
  driver,
  onClose,
  mode = 'standalone',
  lockedCarrier,
  wizardCarrierId,
  wizardCarrierLabel,
  wizardTempPassword,
  onCompleted,
  onSkip,
  onExit,
  wizardCurrentStep,
  wizardCompletedSteps,
  wizardSkippedSteps,
  wizardEntityAlreadyExists,
  focusPendingField,
}: Props) {
  const t = useTranslations('drivers');
  const tVehicles = useTranslations('vehicles');
  const tCommon = useTranslations('common');
  const tWizard = useTranslations();
  const tFile = useTranslations('fileUpload');
  const tMulti = useTranslations('multiSelect');
  const tCountry = useTranslations('forms.country');
  const tSearch = useTranslations('searchSelect');
  const isEdit = driver !== null;
  const isWizard = mode === 'wizard';
  const formMode = fleetFormMode({ isEdit, mode, lockedCarrier });
  const isLocked = formMode === 'lockedCarrier';
  const carrierField = fleetFormCarrierField(formMode);
  const draftEnabled = fleetFormDraftEnabled(formMode);
  const presetCarrierId = fleetFormPresetCarrierId({ mode: formMode, wizardCarrierId, lockedCarrier });
  // §13.2.6 — only a holder of `carrier_documents.delete` (admin, opiekun)
  // removes or replaces the stored świadectwo; anybody else adds a new one
  // next to it.
  const canRemoveExisting = useCan('carrier_documents.delete');

  // §19.10 — the marks of THIS driver (edit only) = what the edit may leave
  // empty (decisions 9 / 15); nothing else is spared the create rules.
  const pending = isEdit && driver ? pendingKeysOf('driver', driver.pendingFields) : [];
  // Only the FIELD marks hold a value the edit may leave empty.
  const toleratedFields = isEdit && driver ? pendingFieldKeysOf('driver', driver.pendingFields) : [];
  // §19.11.7 — the jump anchors (the record's marks, not the values) and the jump.
  const anchorFor = pendingAnchorFor(pending);
  const pendingJump = usePendingJump(open, isEdit ? focusPendingField : undefined);

  // §19.12 — «Tryb uzupełniania danych»: a create follows the LIVE mode (D8).
  const fill = useCreateFillMode({
    open,
    isEdit,
    onTurnedOn: () => {
      // §19.12.5 — the strict check's errors of now-optional keys go.
      form.clearErrors(fillModeRelaxedKeys('driver') as (keyof FormValues)[]);
      setAdrInvalid(false);
      setAttachmentError(null);
    },
    onStrictRecheck: () => void strictRecheck(),
  });
  const fillMode = fill.fillMode;

  const form = useForm<FormValues>({
    // A create in the data-fill mode validates with the api's relaxed schema.
    resolver: tolerateEmptyKeys(
      zodResolver(!isEdit && fillMode ? driverFillModeFormSchema : CreateDriverSchema) as never,
      toleratedFields,
      DRIVER_EDIT_STAND_INS,
    ),
    defaultValues: { ...EMPTY_DEFAULTS },
  });

  const [adrFiles, setAdrFiles] = useState<FileUploadItem[]>([]);
  // «Ważny do» of the NEW świadectwo (§13.2.5) — cleared with the file.
  const [adrDate, setAdrDate] = useState('');
  const [adrDateError, setAdrDateError] = useState<string | undefined>(undefined);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [adrInvalid, setAdrInvalid] = useState(false);

  // Phone-prefix — UI-only, INDEPENDENT of Narodowość (§13.5). Drives the
  // <MaskedPhoneInput> format hints only; never persisted, never submitted.
  const [phonePrefix, setPhonePrefix] = useState<PhoneCountryCode | ''>('');

  const draft = useFormDraft(form, DRAFT_KEY, {
    enabled: draftEnabled,
  });

  // Seed on open / another driver (or preset carrier) only — a live refetch of
  // the same driver must not wipe the typed fields or staged files (docs/35 п. 30).
  useReseedOnOpen(open, [driver?.id ?? null, formMode, presetCarrierId ?? null], () => {
    setAttachmentError(null);
    setAdrInvalid(false);
    setAdrDate('');
    setAdrDateError(undefined);
    setPhonePrefix('');
    if (isEdit && driver) {
      // §19.10.2 — a marked key opens empty (never `OTHER` / `[]` / `''` as an answer).
      const marks = pendingKeysOf('driver', driver.pendingFields);
      form.reset(seedPendingEmpty<FormValues>({
        carrierId: driver.carrierId,
        firstName: driver.firstName,
        lastName: driver.lastName,
        phone: driver.phone ?? '',
        phone2: driver.phone2 ?? '',
        email: driver.email ?? '',
        idDocumentNumber: driver.idDocumentNumber ?? '',
        licenseExpiry: driver.licenseExpiry ?? '',
        notes: driver.notes ?? '',
        active: driver.active,
        nationality: driver.nationality,
        languages: driver.languages ?? [],
        adr: driver.adr ?? false,
        adrClasses: driver.adrClasses ?? [],
      }, marks, PENDING_FORM_EMPTY.driver));
      setAdrFiles(attachmentsToItems(driver.attachments ?? []));
    } else {
      form.reset({
        ...EMPTY_DEFAULTS,
        ...(presetCarrierId ? { carrierId: presetCarrierId } : {}),
      });
      setAdrFiles([]);
      // A no-op unless the draft is on (standalone create only).
      draft.hydrate();
    }
  });

  const createM = useCreateDriver({
    onSuccess: (created) => {
      // Only the free create owns the draft — a locked / wizard save must not
      // wipe a draft the operator keeps on the drivers page.
      if (draftEnabled) draft.clear();
      form.reset({ ...EMPTY_DEFAULTS });
      setAdrFiles([]);
      setAdrDate('');
      if (isWizard) {
        onCompleted?.(created);
        return;
      }
      toast.success(tCommon('saved'));
      if (onCompleted) onCompleted(created);
      else onClose();
    },
    onError: (err) => void handleSubmitError(err),
  });
  const updateM = useUpdateDriver({
    onSuccess: () => {
      toast.success(tCommon('saved'));
      onClose();
    },
    onError: (err) => void handleSubmitError(err),
  });

  async function handleSubmitError(err: unknown) {
    // §19.12.5 — a create sent in the data-fill mode re-reads the mode first:
    // if it went off, the strict check takes over (`strictRecheck`).
    if (await fill.recheckAfterRefusal(err)) return;
    const violations = extractViolations(err);
    if (violations.length > 0) {
      setAttachmentError(violations.join(' · '));
      return;
    }
    // 403 ATTACHMENT_REMOVE_FORBIDDEN — `.delete` was taken away mid-session
    // (the form never sends removals without it). Nothing was written; the
    // dialog stays open.
    if (isAttachmentRemoveForbidden(err)) {
      setAttachmentError(tFile('removeForbidden'));
      return;
    }
    // 422 DOCUMENT_EXPIRY_REQUIRED / _NOT_ALLOWED (`field: 'adrExpiresAt'`).
    const expiry = documentExpiryProblem(err);
    if (expiry) {
      const message =
        expiry.code === 'DOCUMENT_EXPIRY_REQUIRED'
          ? tFile('expiry.required')
          : tFile('expiry.pickFileFirst');
      setAdrDateError(message);
      setAttachmentError(message);
      return;
    }
    toast.error(tCommon('errorGeneric'));
  }

  const setAdrBucket = useCallback((items: FileUploadItem[]) => {
    setAdrFiles(items);
    setAttachmentError(null);
    setAdrInvalid(false);
    setAdrDateError(undefined);
  }, []);

  // §19.12.3 / §19.12.4 — the świadectwo may stay out: a create in the
  // data-fill mode (the mark will say so), an edit while `adrCertificateFile`
  // stands.
  const adrFileTolerated = fillMode || fileSlotTolerated(pending, 'adrCertificateFile');
  const invalidToast = onInvalidToast(form.setFocus, tCommon('validationFailedToast'));

  // §19.12.5 — the mode was found off after a refused save: the submit's own
  // checks (fields + the ADR slot), without the submit.
  async function strictRecheck() {
    const valid = await form.trigger();
    const fileMissing =
      form.getValues('adr') === true && !hasAnyFile(adrFiles) && !adrFileTolerated;
    if (fileMissing) {
      setAdrInvalid(true);
      setAttachmentError(tFile('required.adr'));
    }
    if (!valid) invalidToast(form.formState.errors);
    else if (fileMissing) toast.error(tCommon('validationFailedToast'));
  }

  const onSubmit = form.handleSubmit(
    (values) => {
      const adrOnNow = values.adr === true;
      const fileMissing = adrOnNow && !hasAnyFile(adrFiles) && !adrFileTolerated;
      // A new świadectwo needs its date (§13.2.5).
      const dateMissing =
        adrOnNow &&
        slotExpiryIssue({ rule: ADR_RULE, files: adrFiles, expiresAt: adrDate }) !== null;
      if (fileMissing || dateMissing) {
        setAdrInvalid(fileMissing);
        setAdrDateError(dateMissing ? tFile('expiry.required') : undefined);
        setAttachmentError(
          fileMissing ? tFile('required.adr') : tFile('expiry.required'),
        );
        return;
      }
      setAttachmentError(null);
      setAdrInvalid(false);
      setAdrDateError(undefined);

      const cleaned: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(values)) {
        if (Array.isArray(v)) {
          cleaned[k] = v;
          continue;
        }
        if (v === '' || v === undefined) continue;
        cleaned[k] = v;
      }
      cleaned.adr = values.adr === true;

      // An unticked ADR hides its slot — a file staged there is not sent. The
      // date rides only with the new file (the api refuses it otherwise).
      const newFiles = adrOnNow ? pickNewFiles(adrFiles) : [];
      const adrExpiresAt = adrOnNow
        ? slotExpiryPart({ rule: ADR_RULE, files: adrFiles, expiresAt: adrDate })
        : undefined;
      if (adrExpiresAt) cleaned.adrExpiresAt = adrExpiresAt;

      if (isEdit && driver) {
        const { carrierId: _carrierId, ...rest } = cleaned;
        void _carrierId;
        // Always `[]` without `carrier_documents.delete` (§13.2.6).
        const removeAttachmentIds = collectRemovedIds(
          driver.attachments ?? [],
          [adrFiles],
          canRemoveExisting,
        );
        const body: Record<string, unknown> = { ...rest };
        if (removeAttachmentIds.length > 0) {
          body.removeAttachmentIds = removeAttachmentIds;
        }
        updateM.mutate({
          id: driver.id,
          body: body as UpdateDriverDto,
          files: { adr: newFiles },
        });
      } else {
        fill.markSubmit();
        createM.mutate({
          body: cleaned as CreateDriverDto,
          files: { adr: newFiles },
        });
      }
    },
    invalidToast,
  );

  const submitting = createM.isPending || updateM.isPending;
  const errs = form.formState.errors;
  const adrOn = form.watch('adr') === true;
  const activeOn = form.watch('active') === true;
  // §19.12.3 (D6) — a create in the data-fill mode: the PREVIEW badge on every
  // empty optional field and on the świadectwo slot — exactly the marks the
  // api will write for these values and the file the save carries.
  const previewDriverKeys = fillMode
    ? fillModePreviewKeys(
        'driver',
        form.watch() as Record<string, unknown>,
        adrOn && pickNewFiles(adrFiles).length > 0 ? ['adr'] : [],
      )
    : [];
  const previewKeys: readonly string[] = previewDriverKeys;
  // The `*` of a field: create in the mode → only outside the optional keys.
  const req = (key: string) => createFieldRequired('driver', key, fillMode);
  // §19.10.1 — the «Do uzupełnienia» badge of a marked field, while it is
  // empty (edit); §19.12.3 — the preview badge (create in the mode).
  const shown = (key: DriverPendableField) =>
    isEdit ? pendingBadgeShown(pending, key, form.watch(key)) : previewKeys.includes(key);
  const phonePending = shown('phone');
  const idDocumentPending = shown('idDocumentNumber');
  const licenseExpiryPending = shown('licenseExpiry');
  const nationalityPending = shown('nationality');
  const languagesPending = shown('languages');
  // §19.12.4 — `adrCertificateFile`: edit while the mark stands and no new
  // file is in the slot; create — the preview.
  const adrFileBadge = isEdit
    ? pending.includes('adrCertificateFile') && !hasNewFile(adrFiles)
    : previewKeys.includes('adrCertificateFile');
  const badge = (show: boolean, id: string) =>
    show ? (
      <PendingDataBadge id={id} preview={!isEdit} className="ml-1.5 align-middle" />
    ) : undefined;

  useEffect(() => {
    if (!adrOn) form.setValue('adrClasses', []);
  }, [adrOn, form]);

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

  // docs/41 stage 5a — «Narodowość»: the enum's own labels; the code
  // («BY», «UA», «RUS») is searched too (a hidden keyword, §26.7).
  const nationalityOptions = useMemo<SearchSelectOption[]>(
    () =>
      DriverNationalitySchema.options.map((n) => {
        const label = t(`nationalityOptions.${n}`);
        // «Inne» is no country — no code to search by.
        return n === 'OTHER' ? { value: n, label } : countryOption({ code: n, label });
      }),
    [t],
  );
  const langOptions = useMemo(
    () =>
      DriverLanguageSchema.options.map((l) => ({
        value: l,
        label: t(`languageOptions.${l}`),
      })),
    [t],
  );
  const adrOptions = useMemo(
    () =>
      AdrClassSchema.options.map((c) => ({
        value: c,
        label: tCommon('adrClassOption', { n: c }),
      })),
    [tCommon],
  );

  const handleClose = () => {
    if (isWizard) onExit?.();
    else onClose();
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => !o && handleClose()}
      onOpenAutoFocus={pendingJump.onOpenAutoFocus}
    >
      <form ref={pendingJump.formRef} onSubmit={onSubmit} className="flex min-h-0 flex-1 flex-col">
        <FormDialogHeader>
          <FormDialogTitle>
            {isWizard
              ? tWizard('wizard.header.title', { n: wizardCurrentStep ?? 4 })
              : isEdit
                ? t('editDriver')
                : isLocked
                  ? t('newDriverForCarrier', { carrier: lockedCarrier?.name ?? '' })
                  : t('newDriver')}
          </FormDialogTitle>
          <FormDialogDescription>
            {isEdit && driver ? `${driver.firstName} ${driver.lastName}` : null}
          </FormDialogDescription>
          {isWizard && (
            <WizardStepper
              currentStep={wizardCurrentStep ?? 4}
              completedSteps={wizardCompletedSteps ?? []}
              skippedSteps={wizardSkippedSteps ?? []}
            />
          )}
          {isWizard && wizardTempPassword && (
            <TemporaryPasswordRow
              password={wizardTempPassword}
              className="-mx-6 mt-3"
            />
          )}
        </FormDialogHeader>

        <FormDialogBody>
          {/* §19.12.3 / §19.12.5 — first in the body; cannot be hidden. */}
          {fill.notice && <DataFillModeNotice variant={fill.notice} entity="driver" />}
          {isWizard && wizardEntityAlreadyExists && (
            <EntityAlreadyExistsNotice
              message={tWizard('wizard.entityAlreadyExists.driver')}
              dismissLabel={tCommon('clear')}
            />
          )}
          <div className="space-y-6">
            {/* ── Dane osobowe ── */}
            <FormSection title={t('sections.personalData')}>
              {carrierField !== 'none' && (
                <FormField
                  label={t('fields.carrier')}
                  required
                  error={errs.carrierId?.message}
                  errorId="driver-carrierId-error"
                  htmlFor="driver-carrierId"
                  className="md:col-span-2"
                >
                  {carrierField === 'readonly' ? (
                    <Input
                      id="driver-carrierId"
                      value={fleetFormCarrierLabel({
                        mode: formMode,
                        wizardCarrierLabel,
                        lockedCarrier,
                      })}
                      readOnly
                      disabled
                      aria-readonly="true"
                    />
                  ) : (
                    // docs/41 stage 4 — every live carrier of the scope, searched in the list.
                    <Controller
                      control={form.control}
                      name="carrierId"
                      render={({ field }) => (
                        <CarrierSelect
                          ref={field.ref}
                          id="driver-carrierId"
                          value={field.value ?? ''}
                          onChange={field.onChange}
                          onBlur={field.onBlur}
                          invalid={Boolean(errs.carrierId)}
                          describedBy={errs.carrierId?.message ? 'driver-carrierId-error' : undefined}
                        />
                      )}
                    />
                  )}
                </FormField>
              )}
              <FormGrid cols={2}>
                <FormField
                  label={t('fields.firstName')}
                  required
                  error={errs.firstName?.message}
                  htmlFor="driver-firstName"
                >
                  <Input id="driver-firstName" {...form.register('firstName')} />
                </FormField>
                <FormField
                  label={t('fields.lastName')}
                  required
                  error={errs.lastName?.message}
                  htmlFor="driver-lastName"
                >
                  <Input id="driver-lastName" {...form.register('lastName')} />
                </FormField>
                <FormField
                  label={t('fields.idDocumentNumber')}
                  required={req('idDocumentNumber')}
                  error={errs.idDocumentNumber?.message}
                  htmlFor="driver-idDocumentNumber"
                  labelAdornment={badge(idDocumentPending, 'driver-idDocumentNumber-pending')}
                  pendingAnchor={anchorFor('idDocumentNumber')}
                >
                  <Input
                    id="driver-idDocumentNumber"
                    aria-describedby={
                      idDocumentPending ? 'driver-idDocumentNumber-pending' : undefined
                    }
                    {...form.register('idDocumentNumber')}
                  />
                </FormField>
                <FormField
                  label={t('fields.licenseExpiry')}
                  required={req('licenseExpiry')}
                  error={errs.licenseExpiry?.message}
                  htmlFor="driver-licenseExpiry"
                  labelAdornment={badge(licenseExpiryPending, 'driver-licenseExpiry-pending')}
                  pendingAnchor={anchorFor('licenseExpiry')}
                >
                  <Input
                    id="driver-licenseExpiry"
                    type="date"
                    aria-describedby={
                      licenseExpiryPending ? 'driver-licenseExpiry-pending' : undefined
                    }
                    {...form.register('licenseExpiry')}
                  />
                </FormField>
              </FormGrid>
            </FormSection>

            {/* ── Kontakt ── (phone prefix independent of Narodowość) */}
            <FormSection title={t('sections.contact')}>
              <FormGrid cols={2}>
                <FormField
                  label={t('phonePrefixLabel')}
                  description={tCountry('driverDescription')}
                  htmlFor="driver-phonePrefix"
                  className="md:col-span-2"
                >
                  <CountrySelect
                    id="driver-phonePrefix"
                    value={phonePrefix}
                    // 2026-11-23 — Ukraina / Białoruś too (docs/14 §6.1.1).
                    extraCountries={EXTRA_PHONE_COUNTRIES}
                    // Optional: «Wybierz kraj» stays a row that clears it (SS3).
                    allowEmpty
                    onChange={(code) => setPhonePrefix(code as PhoneCountryCode | '')}
                  />
                </FormField>
                <FormField
                  label={t('fields.phone')}
                  required={req('phone')}
                  error={errs.phone?.message}
                  htmlFor="driver-phone"
                  labelAdornment={badge(phonePending, 'driver-phone-pending')}
                  pendingAnchor={anchorFor('phone')}
                >
                  <Controller
                    control={form.control}
                    name="phone"
                    render={({ field }) => (
                      <MaskedPhoneInput
                        id="driver-phone"
                        aria-describedby={phonePending ? 'driver-phone-pending' : undefined}
                        country={phonePrefix}
                        value={field.value ?? ''}
                        onChange={field.onChange}
                        onBlur={field.onBlur}
                        ref={field.ref}
                      />
                    )}
                  />
                </FormField>
                <FormField
                  label={t('fields.phone2')}
                  error={errs.phone2?.message}
                  htmlFor="driver-phone2"
                >
                  <Controller
                    control={form.control}
                    name="phone2"
                    render={({ field }) => (
                      <MaskedPhoneInput
                        id="driver-phone2"
                        country={phonePrefix}
                        value={field.value ?? ''}
                        onChange={field.onChange}
                        onBlur={field.onBlur}
                        ref={field.ref}
                      />
                    )}
                  />
                </FormField>
                <FormField
                  label={t('fields.email')}
                  error={errs.email?.message}
                  htmlFor="driver-email"
                >
                  <Input
                    id="driver-email"
                    type="email"
                    {...form.register('email')}
                  />
                </FormField>
              </FormGrid>
            </FormSection>

            {/* ── Narodowość i języki ── */}
            <FormSection title={t('sections.nationalityLangs')}>
              <FormGrid cols={2}>
                <FormField
                  label={t('fields.nationality')}
                  required={req('nationality')}
                  error={errs.nationality?.message}
                  errorId="driver-nationality-error"
                  htmlFor="driver-nationality"
                  labelAdornment={badge(nationalityPending, 'driver-nationality-pending')}
                  pendingAnchor={anchorFor('nationality')}
                >
                  {/* docs/41 stage 5a — §19.10.2 «Wybierz…» is the empty trigger
                      until a nationality is picked (never a row). */}
                  <Controller
                    control={form.control}
                    name="nationality"
                    render={({ field }) => (
                      <SearchSelect
                        ref={field.ref}
                        id="driver-nationality"
                        value={field.value ?? ''}
                        onChange={field.onChange}
                        onBlur={field.onBlur}
                        options={nationalityOptions}
                        placeholder={tVehicles('fields.choosePlaceholder')}
                        searchPlaceholder={tSearch('countrySearch')}
                        invalid={Boolean(errs.nationality)}
                        describedBy={joinDescribedBy(
                          errs.nationality?.message ? 'driver-nationality-error' : undefined,
                          nationalityPending ? 'driver-nationality-pending' : undefined,
                        )}
                      />
                    )}
                  />
                </FormField>
                <FormField
                  label={t('fields.languages')}
                  required={req('languages')}
                  error={errs.languages?.message}
                  htmlFor="driver-languages"
                  labelAdornment={badge(languagesPending, 'driver-languages-pending')}
                  pendingAnchor={anchorFor('languages')}
                >
                  <Controller
                    control={form.control}
                    name="languages"
                    render={({ field }) => (
                      <MultiSelect
                        id="driver-languages"
                        describedBy={languagesPending ? 'driver-languages-pending' : undefined}
                        options={langOptions}
                        value={field.value ?? []}
                        onChange={field.onChange}
                        onBlur={field.onBlur}
                        sort={false}
                        placeholder={tMulti('langPlaceholder')}
                        searchPlaceholder={tMulti('searchPlaceholder')}
                        emptyText={tMulti('noResults')}
                        removeAriaLabel={(l) => tMulti('removeAria', { name: l })}
                      />
                    )}
                  />
                </FormField>
              </FormGrid>
            </FormSection>

            {/* ── ADR ── */}
            <FormSection title={t('sections.adr')}>
              <label className="flex items-center gap-2 text-sm text-text">
                <Checkbox {...form.register('adr')} />
                {t('fields.adr')}
              </label>
              {adrOn && (
                <RevealInset>
                  <FormItem>
                    <FormLabel htmlFor="driver-adrClasses" required>
                      {t('fields.adrClasses')}
                    </FormLabel>
                    <Controller
                      control={form.control}
                      name="adrClasses"
                      render={({ field }) => (
                        <MultiSelect
                          id="driver-adrClasses"
                          options={adrOptions}
                          value={field.value ?? []}
                          onChange={field.onChange}
                          onBlur={field.onBlur}
                          sort={false}
                          placeholder={tMulti('adrPlaceholder')}
                          searchPlaceholder={tMulti('searchPlaceholder')}
                          emptyText={tMulti('noResults')}
                          removeAriaLabel={(l) => tMulti('removeAria', { name: l })}
                        />
                      )}
                    />
                    {errs.adrClasses?.message && (
                      <FormMessage>{errs.adrClasses.message}</FormMessage>
                    )}
                  </FormItem>
                  <FileWithExpiry
                    id="driver-adr"
                    fileLabel={tFile('fields.adr')}
                    fileRequired={!adrFileTolerated}
                    // §19.12.4 — `adrCertificateFile`: the slot is its jump anchor.
                    pendingAnchor={anchorFor('adrCertificateFile')}
                    fileLabelAdornment={badge(adrFileBadge, 'driver-adr-pending')}
                    fileDescribedBy={adrFileBadge ? 'driver-adr-pending' : undefined}
                    rule={ADR_RULE}
                    files={adrFiles}
                    onFilesChange={setAdrBucket}
                    fileLabels={fileLabels}
                    fileInvalid={adrInvalid}
                    fileError={adrInvalid ? tFile('required.adr') : undefined}
                    fileDescription={tFile('fields.adrHint')}
                    expiresAt={adrDate}
                    onExpiresAtChange={(v) => {
                      setAdrDate(v);
                      setAdrDateError(undefined);
                    }}
                    expiryError={adrDateError}
                    keepExisting={!canRemoveExisting}
                  />
                </RevealInset>
              )}
            </FormSection>

            {/* ── Notatki ── */}
            <FormSection title={t('sections.notesSection')}>
              <FormField
                label={t('fields.notes')}
                error={errs.notes?.message}
                htmlFor="driver-notes"
                className="md:col-span-2"
              >
                <Textarea id="driver-notes" rows={3} {...form.register('notes')} />
              </FormField>
            </FormSection>

            {/* ── Aktywny — distinguished status row, body bottom (§13.2.4) ── */}
            <ActiveStatusRow
              label={t('fields.active')}
              consequence={tWizard('formActive.driverConsequence')}
              activeBadgeLabel={tCommon('active')}
              inactiveBadgeLabel={tCommon('inactive')}
              checked={activeOn}
              checkboxProps={form.register('active')}
            />
          </div>
        </FormDialogBody>

        <FormDialogFooter>
          {attachmentError ? (
            <p className="mr-auto text-sm text-danger" role="alert">
              {attachmentError}
            </p>
          ) : (
            // §19.12.3 (D7) — the count of preview badges; a validation line wins.
            fillMode && <DataFillModeSummary entity="driver" keys={previewDriverKeys} />
          )}
          {isWizard ? (
            <>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => onExit?.()}
                disabled={submitting}
              >
                {tWizard('wizard.action.exit')}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onSkip?.()}
                disabled={submitting}
              >
                {tWizard('wizard.action.skip')}
              </Button>
              <Button type="submit" size="sm" disabled={submitting}>
                {submitting
                  ? tCommon('saving')
                  : tWizard('wizard.action.saveAndContinue')}
              </Button>
            </>
          ) : (
            <>
              {fleetFormShowsClear(formMode) && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    draft.clear();
                    form.reset({ ...EMPTY_DEFAULTS });
                    setAdrFiles([]);
                    setAdrDate('');
                    setAdrDateError(undefined);
                    setAttachmentError(null);
                    setAdrInvalid(false);
                    setPhonePrefix('');
                  }}
                  disabled={submitting}
                >
                  {tCommon('clear')}
                </Button>
              )}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={onClose}
                disabled={submitting}
              >
                {tCommon('cancel')}
              </Button>
              <Button type="submit" size="sm" disabled={submitting}>
                {submitting ? tCommon('saving') : tCommon('save')}
              </Button>
            </>
          )}
        </FormDialogFooter>
      </form>
    </FormDialog>
  );
}

// ─── Attachment helpers ──────────────────────────────────

function attachmentsToItems(
  attachments: DriverAttachmentDto[],
): FileUploadItem[] {
  return attachments
    .filter((att) => att.category === 'adr')
    .map((att) => ({
      kind: 'existing' as const,
      id: att.id,
      fileName: att.fileName,
      size: att.size,
      mimeType: att.mimeType,
    }));
}


function extractViolations(err: unknown): string[] {
  if (err && typeof err === 'object' && 'data' in err) {
    const data = (err as { data?: unknown }).data;
    if (data && typeof data === 'object' && 'violations' in data) {
      const v = (data as { violations?: unknown }).violations;
      if (Array.isArray(v)) {
        return v.filter((x): x is string => typeof x === 'string');
      }
    }
  }
  return [];
}
