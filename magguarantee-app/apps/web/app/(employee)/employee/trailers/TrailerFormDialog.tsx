'use client';

// Create / edit dialog for a trailer — centered <FormDialog> (docs/14 §13.1,
// §13.4). Replaces the legacy right-side TrailerSheet. Sections top-to-bottom:
// Dane podstawowe · Dach · Wyposażenie · Certyfikat XL · Notatki.
//
// Conditional sub-blocks use <RevealInset>; the XL-cert upload is a
// <FileWithExpiry> slot with rule `none` (docs/14 §13.2.5, PDF only): the
// compact file strip alone — the certificate has no date since 2026-11-23
// (`DOCUMENT_EXPIRY_RULE.trailer.cert_xl`). Belts / mats / beams reveal a count input
// inside a RevealInset — required and ≥ 1 (trailerCountsRefine); 1 or 2 SAVES
// and shows the red «Brakuje N do wymaganych 3» hint under the input (docs/37
// §5.3, docs/14 §13.4.1; was a hard «≥ 3» until 2026-11-20). The
// sliding-roof checkbox reveals the Edscha flag. `airSuspension` was removed.
//
// Trailer create/edit is `multipart/form-data` now (the XL cert is a scanned
// file). Files live in component `useState`, handed to the mutation separately.
//
// «CERTYFIKAT XL» (docs/14 §19.15, owner decisions 2026-11-23): a radio group
// «Brak» / «Jest, ważny» / «Jest, nieważny» (<ChoiceRadioGroup>) over the pair
// `certXl` + `certXlValid` (`lib/trailers/certXlChoice.ts`). Create starts on
// «Brak» (in the data-fill mode on no option), edit on the stored state; a
// stored «Jest» without an answer opens on no option. Both «Jest» reveal the
// PDF slot — required for both, the same slot (switching between them keeps
// the picked file); «Brak» hides it and a staged file is not sent. A strict
// form without an option shows `certXl.chooseError` under the group — nothing
// is assumed. The form never switches the option by itself (D6). The 422
// `TRAILER_CERT_XL_VALID_*` refusals land on the group.
//
// STORED FILES (docs/14 §13.2.6, customer decisions 2026-11-04 / 2026-11-12):
// removing a stored certificate needs `carrier_documents.delete` (admin and
// opiekun by role since 2026-11-12; the api scopes the opiekun to his own
// carriers). Without it (a staff member whose `.delete` was revoked) the slot
// runs `keepExisting` (no «×» on the stored chip, «Dodaj nowy plik» adds the
// new certificate next to it) and `removeAttachmentIds` is never sent (the api
// would answer 403 `ATTACHMENT_REMOVE_FORBIDDEN`).
//
// LOCKED CARRIER (docs/14 §19.9.2, 2026-11-12): `lockedCarrier` — a single
// create for one carrier from the carrier card's «Brak: Naczepa» chip:
// read-only «Przewoźnik», title «Nowa naczepa — {carrier}», no stepper,
// «Anuluj / Zapisz», no session draft; `onCompleted` replaces `onClose` after
// the save. Modes: `lib/forms/fleetFormMode.ts`.
//
// «DO UZUPEŁNIENIA» (docs/14 §19.10, docs/36 §3.1 p. 12, decision 9): a key of
// `trailer.pendingFields` (`trailerTypeId`, `sideClearance`) opens EMPTY —
// «Wybierz…», a blank number (never the placeholder type / `0`) — with the
// badge after its label while it stays empty. The edit validates with the
// partial update schema, so it saves without it, and an empty key never
// reaches the body; a picked type / a typed `0` is sent and clears the mark.
//
// JUMP TO THE FIELD (docs/14 §19.11.7): each marked key's field wrapper is a
// `data-pending-anchor`; `focusPendingField` (edit only) opens the form
// scrolled to that field — or the first one — focused and ringed
// (`lib/forms/usePendingJump.ts`).
//
// NON-FIELD MARK `certXlFile` (docs/37 §4.5–4.7, docs/14 §19.12.4): «Certyfikat
// XL» «Jest» (ważny or nieważny) without an approved certificate. The edit
// shows the SOLID badge after the slot label while the slot holds no new file,
// the slot is its jump anchor (the pick button) and — by the MARK, not by the
// mode — the file is not required while it stands.
//
// «TRYB UZUPEŁNIANIA DANYCH» (docs/14 §19.12.3, §19.12.5): a CREATE while the
// live mode is on validates with the api's relaxed schema: carrier and plate
// keep their `*` (and the belts / mats / beams counts — ≥ 1, as in strict —
// edscha: data under a checkbox); «Typ naczepy» («Wybierz…»), the side clearance and the XL slot
// lose it and show the PREVIEW badge while empty; the «Certyfikat XL» group
// opens on no option and an unanswered one is not sent (§19.15.3). Without a type the api takes
// the `STD` type — none in the catalogue → 422 `TRAILER_STD_TYPE_MISSING`,
// shown under «Typ naczepy». The footer counts the preview badges; the mode
// going off mid-form makes the form strict on the spot; a 400 / 422 of a save
// sent in the mode re-reads the mode first.
//
// MATY — THE CARRIER'S FIELD (docs/38): the carrier fills them in from his
// panel; here only a holder of `fleet.carrier_fields.write` (admin, for
// corrections) gets the «Maty» cell (docs/14 §19.14.1). Without it the cell is
// gone, nothing is seeded and no mat key reaches the body (the api answers 403
// `CARRIER_OWNED_FIELD_FORBIDDEN`). With it, mats are Tak / Nie radios:
// «not filled» (`null`) opens unanswered, «Cofnij wybór» takes an accidental
// answer back, and mat keys are sent only when admin changed them — a save of
// other fields never turns «not filled» into «Nie»
// (`lib/trailers/carrierOwnedMats.ts`).

import { zodResolver } from '@hookform/resolvers/zod';
import { AlertTriangle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { toast } from 'sonner';
import {
  CreateTrailerSchema,
  MIN_SECURING_COUNT_WHEN_CHECKED,
  TRAILER_SIDE_CLEARANCE_MAX_M,
  UpdateTrailerObjectSchema,
  trailerCreateRefine,
  type CreateTrailerDto,
  type DocumentExpiryRule,
  type TrailerAttachmentDto,
  type TrailerDto,
  type UpdateTrailerDto,
} from '@magguarantee/shared';

import { CarrierSelect } from '@/components/carriers/CarrierSelect';
import { PendingDataBadge } from '@/components/fleet/PendingDataBadge';
import {
  securingCountProblem,
  securingFormHint,
} from '@/components/trailers/securingShortfallView';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox';
import {
  type FileUploadItem,
  type FileUploadLabels,
} from '@/components/ui/FileUpload';
import { Input } from '@/components/ui/Input';
import { SearchSelect, type SearchSelectOption } from '@/components/ui/SearchSelect';
import { Textarea } from '@/components/ui/Textarea';
import { EntityAlreadyExistsNotice } from '@/components/carrier-onboarding/EntityAlreadyExistsNotice';
import { TemporaryPasswordRow } from '@/components/carrier-onboarding/TemporaryPasswordRow';
import { WizardStepper } from '@/components/carrier-onboarding/WizardStepper';
import {
  FormDescription,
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
import { ChoiceRadioGroup } from '@/components/forms/ChoiceRadioGroup';
import { YesNoRadioGroup } from '@/components/forms/YesNoRadioGroup';
import {
  hasAnyFile,
  hasNewFile,
  pickNewFiles,
} from '@/components/forms/fileWithExpiryState';
import { isCarrierOwnedFieldForbidden, isTrailerStdTypeMissing } from '@/lib/api/problemCode';
import { isAttachmentRemoveForbidden } from '@/lib/documents/documentProblems';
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
  fileSlotTolerated,
  fillModePreviewKeys,
  fillModeRelaxedKeys,
  trailerFillModeFormSchema,
} from '@/lib/forms/fillMode';
import { joinDescribedBy } from '@/lib/forms/describedBy';
import { onInvalidToast } from '@/lib/forms/onInvalidToast';
import {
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
import { useFormDraft } from '@/lib/hooks/useFormDraft';
import { useReseedOnOpen } from '@/lib/hooks/useReseedOnOpen';
import { useTrailerTypes } from '@/lib/hooks/useTrailerTypes';
import { useCreateTrailer, useUpdateTrailer } from '@/lib/hooks/useTrailers';
import { matsFormSeed, trailerBodyForViewer } from '@/lib/trailers/carrierOwnedMats';
import {
  CERT_XL_CHOICES,
  certXlChoiceOf,
  certXlCreateSeed,
  certXlPairOf,
  certXlSeedOf,
  certXlValidProblemOf,
  withCertXlChoice,
  type CertXlChoice,
  type CertXlFormPair,
} from '@/lib/trailers/certXlChoice';

const DRAFT_KEY = 'draft:trailers:new';

const PDF_ACCEPT = ['application/pdf'] as const;

/**
 * The expiry rule of the certyfikat XL slot — `none`: the certificate has no
 * date since 2026-11-23 (`DOCUMENT_EXPIRY_RULE.trailer.cert_xl`, pinned by
 * `keepExistingSlot.test.ts`). A literal on purpose, as in VehicleFormDialog:
 * the form carries no date state, so a rule that ever turned dated again must
 * fail loudly (the api's 422 `DOCUMENT_EXPIRY_REQUIRED`), not render a dead field.
 */
const CERT_XL_RULE: DocumentExpiryRule = 'none';

/** `<FileWithExpiry>` date props of a rule-`none` slot — never rendered, never changed. */
const NO_DATE = { expiresAt: '', onExpiresAtChange: () => undefined } as const;

/** `trailers.certXl.*` label of each option (§19.15.6). */
const CERT_XL_LABEL_KEY: Record<CertXlChoice, 'certXl.none' | 'certXl.valid' | 'certXl.invalid'> = {
  none: 'certXl.none',
  valid: 'certXl.valid',
  invalid: 'certXl.invalid',
};

interface Props {
  open: boolean;
  trailer: TrailerDto | null;
  onClose: () => void;
  mode?: 'standalone' | 'wizard';
  /** Standalone create for ONE carrier (docs/14 §19.9.2) — read-only carrier, no draft. */
  lockedCarrier?: LockedCarrier | null;
  wizardCarrierId?: string;
  wizardCarrierLabel?: string;
  wizardTempPassword?: string | null;
  /** After a successful create: the wizard's next step, or — when given
   *  outside the wizard — called after the toast instead of `onClose`. */
  onCompleted?: (created: TrailerDto) => void;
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

type FormValues = CreateTrailerDto;

const NUMERIC_FIELDS = [
  'innerLength',
  'innerWidth',
  'innerHeight',
  'capacity',
  'sideClearance',
  'beltsCount',
  'matsCount',
  'beamsCount',
] as const;

export function TrailerFormDialog({
  open,
  trailer,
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
  const t = useTranslations('trailers');
  const tVehicles = useTranslations('vehicles');
  const tCommon = useTranslations('common');
  const tWizard = useTranslations();
  const tFile = useTranslations('fileUpload');
  const isEdit = trailer !== null;
  const isWizard = mode === 'wizard';
  const formMode = fleetFormMode({ isEdit, mode, lockedCarrier });
  const isLocked = formMode === 'lockedCarrier';
  const carrierField = fleetFormCarrierField(formMode);
  const draftEnabled = fleetFormDraftEnabled(formMode);
  const presetCarrierId = fleetFormPresetCarrierId({ mode: formMode, wizardCarrierId, lockedCarrier });
  // §13.2.6 — only a holder of `carrier_documents.delete` (admin, opiekun)
  // removes or replaces the stored certificate; anybody else adds a new one
  // next to it.
  const canRemoveExisting = useCan('carrier_documents.delete');
  // docs/38 — mats are the carrier's; among staff only admin corrects them.
  const canWriteMats = useCan('fleet.carrier_fields.write');

  // §19.10 — the marks of THIS trailer (edit only).
  const pending = isEdit && trailer ? pendingKeysOf('trailer', trailer.pendingFields) : [];
  // Only the FIELD marks hold a value the edit may leave empty.
  const toleratedFields = isEdit && trailer ? pendingFieldKeysOf('trailer', trailer.pendingFields) : [];
  // §19.11.7 — the jump anchors (the record's marks, not the values) and the jump.
  const anchorFor = pendingAnchorFor(pending);
  const pendingJump = usePendingJump(open, isEdit ? focusPendingField : undefined);

  // §19.12 — «Tryb uzupełniania danych»: a create follows the LIVE mode (D8).
  const fill = useCreateFillMode({
    open,
    isEdit,
    onTurnedOn: () => {
      // §19.12.5 — the strict check's errors of now-optional keys go (and the
      // «Certyfikat XL» group's: an unanswered one is fine in the mode).
      form.clearErrors([
        ...(fillModeRelaxedKeys('trailer') as (keyof FormValues)[]),
        'certXl',
        'certXlValid',
      ]);
      setCertXlInvalid(false);
      setAttachmentError(null);
      // §19.15.3 — a «Brak» nobody chose is no answer in the mode.
      if (form.getValues('certXl') === false && !form.getFieldState('certXl').isDirty) {
        setCertXlPair(certXlCreateSeed(true));
      }
    },
    onStrictRecheck: () => void strictRecheck(),
  });
  const fillMode = fill.fillMode;

  const form = useForm<FormValues>({
    // The edit schema is partial already; `tolerateEmptyKeys` only makes sure a
    // still-empty marked key never reaches the submit (and the body). A create
    // in the data-fill mode validates with the api's relaxed schema. Both
    // carry the «Certyfikat XL» pair rule (`trailerCreateRefine`: the form
    // holds the whole pair, the edit's included); `withCertXlChoice` adds the
    // «no option» error of a strict form (§19.15.2). RHF re-reads `resolver`
    // on every render, so it always sees the current mode.
    resolver: withCertXlChoice(
      tolerateEmptyKeys(
        zodResolver(
          isEdit
            ? UpdateTrailerObjectSchema.passthrough().superRefine(trailerCreateRefine)
            : fillMode
              ? trailerFillModeFormSchema
              : CreateTrailerSchema,
        ) as never,
        toleratedFields,
      ),
      { required: isEdit || !fillMode, message: t('certXl.chooseError') },
    ),
    defaultValues: getDefaults(false),
  });

  /** Writes the «Certyfikat XL» pair as one answer (or as none). */
  function setCertXlPair(pair: CertXlFormPair, opts?: { shouldDirty: boolean }) {
    // `null` = no answer (see `lib/trailers/certXlChoice.ts`); the DTO type
    // has no `null` for `certXl` — the resolver drops it before the schema.
    form.setValue('certXl', pair.certXl as boolean, opts);
    form.setValue('certXlValid', pair.certXlValid, opts);
  }

  const [certXlFiles, setCertXlFiles] = useState<FileUploadItem[]>([]);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [certXlInvalid, setCertXlInvalid] = useState(false);

  const typesQ = useTrailerTypes({ active: true });
  // docs/41 stage 5a — «Typ naczepy» rows, as before «[SC] name»; memoized
  // (the picker caches the search texts by the array's identity).
  const typeOptions = useMemo<SearchSelectOption[]>(
    () =>
      (typesQ.data ?? []).map((tt) => ({
        value: tt.id,
        label: tt.shortCode ? `[${tt.shortCode}] ${tt.name}` : tt.name,
      })),
    [typesQ.data],
  );

  const draft = useFormDraft(form, DRAFT_KEY, {
    enabled: draftEnabled,
    sanitize: (raw) => {
      const allowed = new Set(Object.keys(getDefaults(false)));
      return Object.fromEntries(
        Object.entries(raw).filter(([k]) => allowed.has(k)),
      ) as Partial<FormValues>;
    },
  });

  // Seed on open / another trailer (or preset carrier) only — a live refetch of
  // the same trailer must not wipe the typed fields or staged files (docs/35 п. 30).
  useReseedOnOpen(open, [trailer?.id ?? null, formMode, presetCarrierId ?? null], () => {
    setAttachmentError(null);
    setCertXlInvalid(false);
    if (isEdit && trailer) {
      // §19.10.2 — a marked key opens empty (never the placeholder type / 0).
      const marks = pendingKeysOf('trailer', trailer.pendingFields);
      form.reset(seedPendingEmpty<FormValues>({
        carrierId: trailer.carrierId,
        plateNumber: trailer.plateNumber,
        active: trailer.active,
        // `''`, not `undefined`: the native select used to write its `''` on
        // mount; the <SearchSelect> writes only a pick (docs/41 stage 5a) —
        // an empty type keeps «Wybierz wartość z listy», not «Wymagane».
        trailerTypeId: trailer.trailerTypeId ?? '',
        // Metres (stage 13), NOT NULL. Rows saved before the 0–5 m form limit
        // may hold more — loaded as is; saving the edit asks to correct it.
        sideClearance: trailer.sideClearance,
        belts: trailer.belts ?? false,
        beltsCount: trailer.beltsCount ?? undefined,
        // docs/38 — only with the right; «not filled» stays untouched.
        ...matsFormSeed(trailer, canWriteMats),
        beams: trailer.beams ?? false,
        beamsCount: trailer.beamsCount ?? undefined,
        innerLength: trailer.innerLength ?? undefined,
        innerWidth: trailer.innerWidth ?? undefined,
        innerHeight: trailer.innerHeight ?? undefined,
        capacity: trailer.capacity ?? undefined,
        liftingRoof: trailer.liftingRoof ?? false,
        slidingRoof: trailer.slidingRoof ?? false,
        edscha: trailer.edscha ?? false,
        palletBox: trailer.palletBox ?? false,
        // §19.15.1 — the stored state; «Jest» without an answer → no option.
        ...(certXlSeedOf(trailer) as Pick<FormValues, 'certXl' | 'certXlValid'>),
        multilock: trailer.multilock ?? false,
        notes: trailer.notes ?? '',
      }, marks, PENDING_FORM_EMPTY.trailer));
      setCertXlFiles(attachmentsToItems(trailer.attachments ?? []));
    } else {
      form.reset({
        ...getDefaults(fillMode),
        ...(presetCarrierId ? { carrierId: presetCarrierId } : {}),
      });
      setCertXlFiles([]);
      // A no-op unless the draft is on (standalone create only).
      draft.hydrate();
      // §19.15.3 — in the mode a draft's «Brak» (the strict default it saved)
      // is no answer; the reverse: a draft written in the mode (or the
      // post-save reset to the mode's defaults) opens a strict create on
      // «Brak» again. A draft's real «Jest» answer stays as it is.
      const certXl: unknown = form.getValues('certXl');
      if (fillMode && certXl === false) setCertXlPair(certXlCreateSeed(true));
      if (!fillMode && (certXl === null || certXl === undefined)) {
        setCertXlPair(certXlCreateSeed(false));
      }
    }
  });

  const createM = useCreateTrailer({
    onSuccess: (created) => {
      // Only the free create owns the draft — a locked / wizard save must not
      // wipe a draft the operator keeps on the trailers page.
      if (draftEnabled) draft.clear();
      form.reset(getDefaults(fillMode));
      setCertXlFiles([]);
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
  const updateM = useUpdateTrailer({
    onSuccess: () => {
      toast.success(tCommon('saved'));
      onClose();
    },
    onError: (err) => void handleSubmitError(err),
  });

  async function handleSubmitError(err: unknown) {
    // §19.12.5 — no `STD` type for an empty «Typ naczepy» (only a fill-mode
    // create meets it): under the select, focus on it, no toast.
    if (isTrailerStdTypeMissing(err)) {
      form.setError(
        'trailerTypeId',
        { type: 'server', message: t('errors.stdTypeMissing') },
        { shouldFocus: true },
      );
      return;
    }
    // §19.15.2 — 422 TRAILER_CERT_XL_VALID_REQUIRED / _NOT_ALLOWED (`field:
    // 'certXlValid'`): the pair was refused — under the group, focus on it.
    if (certXlValidProblemOf(err)) {
      form.setError(
        'certXl',
        { type: 'server', message: t('certXl.chooseError') },
        { shouldFocus: true },
      );
      return;
    }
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
    // 403 CARRIER_OWNED_FIELD_FORBIDDEN (docs/38) — the right went away
    // mid-session (the form sends mats only with it). Nothing was written.
    if (isCarrierOwnedFieldForbidden(err)) {
      toast.error(t('errors.matsCarrierOwned'));
      return;
    }
    toast.error(tCommon('errorGeneric'));
  }

  const setCertXlBucket = useCallback((items: FileUploadItem[]) => {
    setCertXlFiles(items);
    setAttachmentError(null);
    setCertXlInvalid(false);
  }, []);

  // §19.12.3 / §19.12.4 — the XL file may stay out: a create in the data-fill
  // mode (the mark will say so), an edit while `certXlFile` stands.
  const certFileTolerated = fillMode || fileSlotTolerated(pending, 'certXlFile');
  const invalidToast = onInvalidToast(form.setFocus, tCommon('validationFailedToast'));

  // §19.12.5 — the mode was found off after a refused save: the submit's own
  // checks (fields + the XL slot), without the submit.
  async function strictRecheck() {
    const valid = await form.trigger();
    const fileMissing =
      form.getValues('certXl') === true && !hasAnyFile(certXlFiles) && !certFileTolerated;
    if (fileMissing) {
      setCertXlInvalid(true);
      setAttachmentError(tFile('required.cert_xl'));
    }
    if (!valid) invalidToast(form.formState.errors);
    else if (fileMissing) toast.error(tCommon('validationFailedToast'));
  }

  const onSubmit = form.handleSubmit(
    (values) => {
      // XL cert required under both «Jest» options (server-enforced;
      // mirrored here) — §19.15.1.
      const certOn = values.certXl === true;
      const fileMissing = certOn && !hasAnyFile(certXlFiles) && !certFileTolerated;
      if (fileMissing) {
        setCertXlInvalid(true);
        setAttachmentError(tFile('required.cert_xl'));
        return;
      }
      setAttachmentError(null);
      setCertXlInvalid(false);

      // docs/38 — mat keys only with `fleet.carrier_fields.write` AND when
      // admin changed them (§19.14 D3): an untouched «not filled» stays null.
      const { dirtyFields } = form.formState;
      const sendMats = canWriteMats && Boolean(dirtyFields.mats || dirtyFields.matsCount);
      // «Certyfikat XL» (§19.15.1): `certXl` + `certXlValid` as the option
      // wrote them; «Brak» sends `certXl: false` alone (its `null` answer is
      // dropped — the api clears the stored one), no option sends neither.
      const cleaned = trailerBodyForViewer(cleanForm(values), sendMats);
      // «Brak» hides the slot — a file staged there is not sent.
      const newFiles = certOn ? pickNewFiles(certXlFiles) : [];

      if (isEdit && trailer) {
        const { carrierId: _carrierId, ...rest } = cleaned;
        void _carrierId;
        // Always `[]` without `carrier_documents.delete` (§13.2.6).
        const removeAttachmentIds = collectRemovedIds(
          trailer.attachments ?? [],
          [certXlFiles],
          canRemoveExisting,
        );
        const body: Record<string, unknown> = { ...rest };
        if (removeAttachmentIds.length > 0) {
          body.removeAttachmentIds = removeAttachmentIds;
        }
        updateM.mutate({
          id: trailer.id,
          body: body as UpdateTrailerDto,
          files: { certXl: newFiles },
        });
      } else {
        fill.markSubmit();
        createM.mutate({
          body: cleaned as CreateTrailerDto,
          files: { certXl: newFiles },
        });
      }
    },
    invalidToast,
  );

  const submitting = createM.isPending || updateM.isPending;
  const errs = form.formState.errors;

  const beltsOn = form.watch('belts') === true;
  const matsOn = form.watch('mats') === true;
  // §19.14.1 — «not filled» (create, or a stored `null`) until admin answers;
  // «Cofnij wybór» takes an accidental answer back (D4).
  const matsAnswered = typeof form.watch('mats') === 'boolean';
  const matsStoredUnfilled = !isEdit || trailer?.mats == null;
  const undoMatsChoice = () => {
    form.resetField('mats');
    form.resetField('matsCount');
  };
  const beamsOn = form.watch('beams') === true;
  const slidingRoofOn = form.watch('slidingRoof') === true;
  // §19.15.1 — both «Jest» options hold `certXl: true`: the slot stays mounted
  // when switching between them (the picked file is kept).
  const certXlOn = form.watch('certXl') === true;
  const certXlChoice = certXlChoiceOf(form.watch('certXl'), form.watch('certXlValid'));
  // The resolver's «no option» lands on `certXl`; the shared pair rule on
  // `certXlValid` — one localized message under the group either way.
  const certXlGroupInvalid = Boolean(errs.certXl || errs.certXlValid);
  const pickCertXl = (choice: CertXlChoice) => {
    setCertXlPair(certXlPairOf(choice), { shouldDirty: true });
    form.clearErrors(['certXl', 'certXlValid']);
    // «Brak» hides the slot — its «file missing» goes with it.
    if (choice === 'none') {
      setCertXlInvalid(false);
      setAttachmentError(null);
    }
  };
  const activeOn = form.watch('active') === true;
  // §19.12.3 (D6) — a create in the data-fill mode: the PREVIEW badge on every
  // empty optional field and on the XL slot — exactly the marks the api will
  // write for these values and the file the save carries.
  const previewTrailerKeys = fillMode
    ? fillModePreviewKeys(
        'trailer',
        form.watch() as Record<string, unknown>,
        certXlOn && pickNewFiles(certXlFiles).length > 0 ? ['cert_xl'] : [],
      )
    : [];
  const previewKeys: readonly string[] = previewTrailerKeys;
  // The `*` of a field: create in the mode → only outside the optional keys.
  const req = (key: string) => createFieldRequired('trailer', key, fillMode);
  // §19.10.1 — the «Do uzupełnienia» badge of a marked field, while it is
  // empty (edit); §19.12.3 — the preview badge (create in the mode).
  const typePending = isEdit
    ? pendingBadgeShown(pending, 'trailerTypeId', form.watch('trailerTypeId'))
    : previewKeys.includes('trailerTypeId');
  const clearancePending = isEdit
    ? pendingBadgeShown(pending, 'sideClearance', form.watch('sideClearance'))
    : previewKeys.includes('sideClearance');
  // §19.12.4 — `certXlFile`: edit while the mark stands and no new file is in
  // the slot; create — the preview.
  const certXlFileBadge = isEdit
    ? pending.includes('certXlFile') && !hasNewFile(certXlFiles)
    : previewKeys.includes('certXlFile');
  const markBadge = (shown: boolean, id: string) =>
    shown ? (
      <PendingDataBadge id={id} preview={!isEdit} className="ml-1.5 align-middle" />
    ) : undefined;

  useEffect(() => {
    if (!beltsOn) form.setValue('beltsCount', undefined);
  }, [beltsOn, form]);
  useEffect(() => {
    if (!matsOn) form.setValue('matsCount', undefined);
  }, [matsOn, form]);
  useEffect(() => {
    if (!beamsOn) form.setValue('beamsCount', undefined);
  }, [beamsOn, form]);

  const fileLabels = useMemo<FileUploadLabels>(
    () => ({
      prompt: tFile('prompt'),
      promptCompact: tFile('promptCompact'),
      constraints: tFile('constraintsPdf'),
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

  const handleClose = () => {
    if (isWizard) onExit?.();
    else onClose();
  };

  // docs/14 §13.4.1 — a ticked count: required and ≥ 1 (the refine's
  // technical message is replaced by a localized one); 1 or 2 saves and shows
  // the red shortfall hint instead of an error (docs/37 §5.3).
  const countField = (
    key: 'beltsCount' | 'matsCount' | 'beamsCount',
    id: string,
  ) => {
    const value: unknown = form.watch(key);
    const err = errs[key];
    const problem = err ? securingCountProblem(value) : null;
    const errText = !err
      ? undefined
      : problem === 'required'
        ? t('securing.countRequired')
        : problem === 'min'
          ? t('securing.countMin', { min: MIN_SECURING_COUNT_WHEN_CHECKED })
          : (err.message as string | undefined);
    const hint = errText ? null : securingFormHint(value);
    const errId = `${id}-error`;
    const hintId = `${id}-shortfall`;
    return (
      <RevealInset>
        <FormItem>
          <FormLabel htmlFor={id} required>
            {t(`fields.${key}`)}
          </FormLabel>
          <div className="flex items-center gap-2">
            <Input
              id={id}
              type="number"
              min={MIN_SECURING_COUNT_WHEN_CHECKED}
              step={1}
              inputMode="numeric"
              aria-invalid={!!err}
              aria-describedby={errText ? errId : hint ? hintId : undefined}
              className="w-24 tabular-nums"
              {...form.register(key, {
                setValueAs: (v) => (v === '' || v === null ? undefined : Number(v)),
              })}
            />
            <span className="text-xs text-text-sub">{tCommon('pcsShort')}</span>
          </div>
          {errText ? (
            <FormMessage id={errId}>{errText}</FormMessage>
          ) : hint ? (
            <p id={hintId} className="flex items-start gap-1.5 text-sm text-danger">
              <AlertTriangle size={14} aria-hidden className="mt-0.5 shrink-0" />
              <span>{t('securing.formHint', hint)}</span>
            </p>
          ) : null}
        </FormItem>
      </RevealInset>
    );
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
              ? tWizard('wizard.header.title', { n: wizardCurrentStep ?? 3 })
              : isEdit
                ? t('editTrailer')
                : isLocked
                  ? t('newTrailerForCarrier', { carrier: lockedCarrier?.name ?? '' })
                  : t('newTrailer')}
          </FormDialogTitle>
          <FormDialogDescription>
            {isEdit && trailer ? (
              <span className="font-mono">{trailer.plateNumber}</span>
            ) : null}
          </FormDialogDescription>
          {isWizard && (
            <WizardStepper
              currentStep={wizardCurrentStep ?? 3}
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
          {fill.notice && <DataFillModeNotice variant={fill.notice} entity="trailer" />}
          {isWizard && wizardEntityAlreadyExists && (
            <EntityAlreadyExistsNotice
              message={tWizard('wizard.entityAlreadyExists.trailer')}
              dismissLabel={tCommon('clear')}
            />
          )}
          <div className="space-y-6">
            {/* ── Dane podstawowe ── */}
            <FormSection title={t('sections.basic')}>
              <FormGrid cols={2}>
                {carrierField !== 'none' && (
                  <FormField
                    label={t('fields.carrier')}
                    required
                    error={errs.carrierId?.message}
                    errorId="trailer-carrierId-error"
                    htmlFor="trailer-carrierId"
                  >
                    {carrierField === 'readonly' ? (
                      <Input
                        id="trailer-carrierId"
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
                            id="trailer-carrierId"
                            value={field.value ?? ''}
                            onChange={field.onChange}
                            onBlur={field.onBlur}
                            invalid={Boolean(errs.carrierId)}
                            describedBy={
                              errs.carrierId?.message ? 'trailer-carrierId-error' : undefined
                            }
                          />
                        )}
                      />
                    )}
                  </FormField>
                )}
                <FormField
                  label={t('fields.plateNumber')}
                  required
                  error={errs.plateNumber?.message}
                  htmlFor="trailer-plateNumber"
                >
                  <Input id="trailer-plateNumber" {...form.register('plateNumber')} />
                </FormField>
                <FormField
                  label={t('fields.trailerType')}
                  required={req('trailerTypeId')}
                  error={errs.trailerTypeId?.message}
                  errorId="trailer-typeId-error"
                  htmlFor="trailer-typeId"
                  labelAdornment={markBadge(typePending, 'trailer-typeId-pending')}
                  pendingAnchor={anchorFor('trailerTypeId')}
                >
                  {/* docs/41 stage 5a — §19.10.2 «Wybierz…» is the empty
                      trigger until a type is picked (never a row). */}
                  <Controller
                    control={form.control}
                    name="trailerTypeId"
                    render={({ field }) => (
                      <SearchSelect
                        ref={field.ref}
                        id="trailer-typeId"
                        value={field.value ?? ''}
                        onChange={field.onChange}
                        onBlur={field.onBlur}
                        options={typeOptions}
                        placeholder={tVehicles('fields.choosePlaceholder')}
                        loading={typesQ.isPending}
                        error={typesQ.isError && typesQ.data === undefined}
                        onRetry={() => void typesQ.refetch()}
                        invalid={Boolean(errs.trailerTypeId)}
                        describedBy={joinDescribedBy(
                          errs.trailerTypeId?.message ? 'trailer-typeId-error' : undefined,
                          typePending ? 'trailer-typeId-pending' : undefined,
                        )}
                      />
                    )}
                  />
                </FormField>
              </FormGrid>
              <FormGrid cols={4}>
                {(
                  ['innerLength', 'innerWidth', 'innerHeight', 'capacity'] as const
                ).map((key) => (
                  <FormField
                    key={key}
                    label={t(`fields.${key}`)}
                    error={errs[key]?.message}
                    htmlFor={`trailer-${key}`}
                  >
                    <Input
                      id={`trailer-${key}`}
                      type="number"
                      step="0.01"
                      {...form.register(key, {
                        setValueAs: (v) =>
                          v === '' || v === null ? undefined : Number(v),
                      })}
                    />
                  </FormField>
                ))}
                {/* Boczny prześwit ładunkowy — metres, 0–5.00, max 2 decimals
                    (docs/14 §13.4, stage 13). Same input as the dims above. */}
                <FormField
                  label={t('fields.sideClearance')}
                  required={req('sideClearance')}
                  error={errs.sideClearance?.message}
                  htmlFor="trailer-sideClearance"
                  labelAdornment={markBadge(clearancePending, 'trailer-sideClearance-pending')}
                  pendingAnchor={anchorFor('sideClearance')}
                >
                  <Input
                    id="trailer-sideClearance"
                    aria-describedby={clearancePending ? 'trailer-sideClearance-pending' : undefined}
                    type="number"
                    step="0.01"
                    min={0}
                    max={TRAILER_SIDE_CLEARANCE_MAX_M}
                    {...form.register('sideClearance', {
                      setValueAs: (v) =>
                        v === '' || v === null ? undefined : Number(v),
                    })}
                  />
                </FormField>
              </FormGrid>
            </FormSection>

            {/* ── Dach ── */}
            <FormSection title={t('sections.roof')}>
              <FormGrid cols={2}>
                <label className="flex items-center gap-2 text-sm text-text">
                  <Checkbox {...form.register('liftingRoof')} />
                  {t('fields.liftingRoof')}
                </label>
                <label className="flex items-center gap-2 text-sm text-text">
                  <Checkbox {...form.register('slidingRoof')} />
                  {t('fields.slidingRoof')}
                </label>
              </FormGrid>
              {slidingRoofOn && (
                <RevealInset>
                  <label className="flex items-center gap-2 text-sm text-text">
                    <Checkbox {...form.register('edscha')} />
                    {t('fields.edscha')}
                  </label>
                  {errs.edscha?.message && (
                    <FormMessage>{errs.edscha.message as string}</FormMessage>
                  )}
                </RevealInset>
              )}
            </FormSection>

            {/* ── Wyposażenie ── */}
            <FormSection title={t('sections.equipment')}>
              <FormGrid cols={2}>
                <label className="flex items-center gap-2 text-sm text-text">
                  <Checkbox {...form.register('palletBox')} />
                  {t('fields.palletBox')}
                </label>
                <label className="flex items-center gap-2 text-sm text-text">
                  <Checkbox {...form.register('multilock')} />
                  {t('fields.multilock')}
                </label>
                <div>
                  <label className="flex items-center gap-2 text-sm text-text">
                    <Checkbox {...form.register('belts')} />
                    {t('fields.belts')}
                  </label>
                  {beltsOn && countField('beltsCount', 'trailer-beltsCount')}
                </div>
                {/* §19.14.1 — mats are the carrier's (docs/38): the cell only
                    with `fleet.carrier_fields.write` (admin, D1); Tak / Nie so
                    that «not filled» stays unanswered (D2). */}
                {canWriteMats && (
                  <FormItem>
                    <FormLabel id="trailer-mats-label">{t('fields.mats')}</FormLabel>
                    <Controller
                      control={form.control}
                      name="mats"
                      render={({ field }) => (
                        <YesNoRadioGroup
                          ref={field.ref}
                          name="trailer-mats"
                          labelledBy="trailer-mats-label"
                          describedBy="trailer-mats-hint"
                          value={typeof field.value === 'boolean' ? field.value : undefined}
                          onChange={field.onChange}
                          onBlur={field.onBlur}
                          yesLabel={tCommon('yes')}
                          noLabel={tCommon('no')}
                          invalid={Boolean(errs.mats)}
                        />
                      )}
                    />
                    {matsOn && countField('matsCount', 'trailer-matsCount')}
                    <FormDescription id="trailer-mats-hint">
                      {t('carrierMats.adminHint')}
                    </FormDescription>
                    {matsStoredUnfilled && !matsAnswered && (
                      <p className="text-xs text-text-sub">{t('carrierMats.adminNotFilled')}</p>
                    )}
                    {matsStoredUnfilled && matsAnswered && (
                      <button
                        type="button"
                        onClick={undoMatsChoice}
                        className="self-start rounded-sm text-xs font-medium text-text underline underline-offset-2 hover:text-brand focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-brand/25"
                      >
                        {t('carrierMats.adminUndo')}
                      </button>
                    )}
                  </FormItem>
                )}
                <div>
                  <label className="flex items-center gap-2 text-sm text-text">
                    <Checkbox {...form.register('beams')} />
                    {t('fields.beams')}
                  </label>
                  {beamsOn && countField('beamsCount', 'trailer-beamsCount')}
                </div>
              </FormGrid>
            </FormSection>

            {/* ── Certyfikat XL ── §19.15.2 — Brak / Jest, ważny / Jest,
                nieważny (one selected look for all three, D3); below `sm`
                the tiles stack. No `*`: «Brak» is an answer too. */}
            <FormSection title={t('sections.certXl')}>
              <FormItem>
                <FormLabel id="trailer-certXl-label">{t('fields.certXl')}</FormLabel>
                <Controller
                  control={form.control}
                  name="certXl"
                  render={({ field }) => (
                    <ChoiceRadioGroup<CertXlChoice>
                      ref={field.ref}
                      name="trailer-certXl-choice"
                      labelledBy="trailer-certXl-label"
                      describedBy={certXlGroupInvalid ? 'trailer-certXl-error' : undefined}
                      options={CERT_XL_CHOICES.map((choice) => ({
                        value: choice,
                        label: t(CERT_XL_LABEL_KEY[choice]),
                      }))}
                      value={certXlChoice}
                      onChange={pickCertXl}
                      onBlur={field.onBlur}
                      invalid={certXlGroupInvalid}
                      className="grid sm:inline-grid sm:grid-cols-3"
                    />
                  )}
                />
                {certXlGroupInvalid && (
                  <FormMessage id="trailer-certXl-error">{t('certXl.chooseError')}</FormMessage>
                )}
              </FormItem>
              {certXlOn && (
                <RevealInset>
                  <FileWithExpiry
                    id="trailer-certXl"
                    fileLabel={tFile('fields.certXl')}
                    fileRequired={!certFileTolerated}
                    // §19.12.4 — `certXlFile`: the slot is its jump anchor.
                    pendingAnchor={anchorFor('certXlFile')}
                    fileLabelAdornment={markBadge(certXlFileBadge, 'trailer-certXl-pending')}
                    fileDescribedBy={certXlFileBadge ? 'trailer-certXl-pending' : undefined}
                    rule={CERT_XL_RULE}
                    files={certXlFiles}
                    onFilesChange={setCertXlBucket}
                    fileLabels={fileLabels}
                    accept={PDF_ACCEPT}
                    fileInvalid={certXlInvalid}
                    fileError={certXlInvalid ? tFile('required.cert_xl') : undefined}
                    {...NO_DATE}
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
                htmlFor="trailer-notes"
                className="md:col-span-2"
              >
                <Textarea id="trailer-notes" rows={3} {...form.register('notes')} />
              </FormField>
            </FormSection>

            {/* ── Aktywny — distinguished status row, body bottom (§13.2.4) ── */}
            <ActiveStatusRow
              label={t('fields.active')}
              consequence={tWizard('formActive.trailerConsequence')}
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
            fillMode && <DataFillModeSummary entity="trailer" keys={previewTrailerKeys} />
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
                    form.reset(getDefaults(fillMode));
                    setCertXlFiles([]);
                    setAttachmentError(null);
                    setCertXlInvalid(false);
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

/**
 * The create seed; `fillMode` — «Tryb uzupełniania danych»: «Certyfikat XL»
 * opens on no option instead of «Brak» (§19.15.0 D4). Every key is listed —
 * the draft keeps only these (`certXlValid` included).
 */
function getDefaults(fillMode: boolean): FormValues {
  // `null` = no answer — see `lib/trailers/certXlChoice.ts` (the resolver
  // drops it; the DTO type has no `null` for `certXl`).
  const certXlSeed = certXlCreateSeed(fillMode) as Pick<FormValues, 'certXl' | 'certXlValid'>;
  return {
    // `''` like the vehicle / driver forms: «Wybierz wartość z listy» when
    // nothing is picked. The native <select> used to write its `''` into the
    // form on mount; the <CarrierSelect> picker (docs/41) writes only a pick.
    carrierId: '' as unknown as string,
    plateNumber: '',
    active: true,
    trailerTypeId: '' as unknown as string,
    sideClearance: undefined as unknown as number,
    belts: false,
    beltsCount: undefined,
    // docs/38 — an untouched box sends nothing: a new trailer's mats stay
    // «not filled» for the carrier unless admin answers.
    mats: undefined,
    matsCount: undefined,
    beams: false,
    beamsCount: undefined,
    innerLength: undefined,
    innerWidth: undefined,
    innerHeight: undefined,
    capacity: undefined,
    liftingRoof: false,
    slidingRoof: false,
    edscha: false,
    palletBox: false,
    ...certXlSeed,
    multilock: false,
    notes: '',
  };
}

function cleanForm(values: FormValues): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(values)) {
    if (v === '' || v === undefined || v === null) continue;
    if ((NUMERIC_FIELDS as readonly string[]).includes(k)) {
      const n = typeof v === 'number' ? v : Number(v);
      if (!Number.isFinite(n)) continue;
      out[k] = n;
    } else {
      out[k] = v;
    }
  }
  return out;
}

// ─── Attachment helpers ──────────────────────────────────

function attachmentsToItems(
  attachments: TrailerAttachmentDto[],
): FileUploadItem[] {
  return attachments
    .filter((att) => att.category === 'cert_xl')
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
