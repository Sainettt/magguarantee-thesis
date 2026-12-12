'use client';

// Create / edit dialog for a carrier — centered <FormDialog> (docs/14 §13.1).
// Migrated from the legacy right-side Sheet to the shared FormDialog shell so it
// matches the three fleet dialogs (Vehicle / Trailer / Driver). Sections
// top-to-bottom: Konto · Firma · Finanse · Dokumenty wymagane · Zezwolenia ·
// Przypisanie.
//
// «Dokumenty wymagane» (docs/14 §19.2, 2026-10-29): the OCP file + date, the
// CEIDG / KRS / foreign-register kind + file (with «Zagraniczny» also the
// register country and line, docs/14 §19.18) and the kabotaż DE flag +
// insurance file + date
// (`<CarrierRequiredDocuments>`, state in `useCarrierFormDocuments`). The
// former «Ważność OCP» / «Ważność licencji» dates are gone — the expiry is on
// each file now. With a file the request goes `multipart/form-data`
// (`lib/api/carriers.ts`); an edit without files stays JSON.
//
// Wires the live NIP lookup (Biała Lista MF + VIES, `useCarrierNipLookup`) and
// the Biała Lista account check per docs/14-design-system.md § Field
// validation badge. A complete Polish NIP is looked up as soon as it is typed
// or pasted; «Firma» / «Adres firmy» / «Konto EUR» are locked until the answer
// lands (≤ 6 s) and each shows where its value came from. Failures degrade to
// "service unavailable" (warning) so the form never breaks.
//
// Used BOTH standalone (carriers page) and as wizard step 1
// (CarrierOnboardingWizard) — all wizard affordances preserved: WizardStepper in
// the header, skip/step props, footer «Save and continue» / «Exit» (no Skip on
// step 1), create-vs-edit field split (edit omits `login` / `password`).
//
// docs/39 (docs/14 §19.17.7–8, 2026-11-25): no «Aktywny» row — a carrier is
// working or archived (the archive is a row action of the list), and the
// PATCH never carries `active`. A create whose login belongs to an ARCHIVED
// carrier (409 `CARRIER_LOGIN_ARCHIVED`) puts its own text under «Login»,
// by the right: restore or delete it (`carriers.delete`), else restore it or
// ask an administrator.
//
// Phase-2 contract changes (db-agent migration `phase2_required_fields_…`):
//   - `phone` is now NOT NULL on the Carrier row; UI marks it required.
//   - `opiekunId` is NOT NULL; UI surfaces a required Select preselected to
//     the current opiekun when the form is opened by an opiekun.
//   - `vatId` stays optional on the API but the UI now splits it into a
//     country dropdown (EU_VAT_COUNTRIES) + a numeric/alnum suffix that we
//     concatenate just before mutate.
//   - `nip` accepts only 10 digits; we strip whitespace + hyphens at write
//     time (setValueAs) so paste-from-Excel still works.
//
// «DO UZUPEŁNIENIA» (docs/14 §19.10, docs/36 §3.1 p. 12, decision 9): a key of
// `carrier.pendingFields` opens EMPTY — never the import placeholder (`''`,
// `0`, `brak+<login>@myfloat.invalid`) — with the badge after its label while
// it stays empty. The edit schema is partial (PATCH), so the opiekun saves
// what he knows; `tolerateEmptyKeys` keeps a still-empty marked key — and a
// placeholder e-mail seeded blank (the update schema has no `''` coercion on
// `email`) — out of the values and the body.
//
// JUMP TO THE FIELD (docs/14 §19.11.7): every key the edit tolerates empty
// (`carrierEditTolerated`) marks its field wrapper `data-pending-anchor`;
// `focusPendingField` (edit only) opens the form scrolled to that field — or
// the first one — focused and ringed (`lib/forms/usePendingJump.ts`).
//
// «TRYB UZUPEŁNIANIA DANYCH» (docs/37, docs/14 §19.12.3, §19.12.5): a CREATE
// while the live mode is on (`useCreateFillMode`) validates with the api's own
// relaxed schema (`carrierFillModeFormSchema`): only login, name and opiekun
// keep their `*`; the eight pendable fields lose it and show the PREVIEW badge
// while empty (`fillModePreviewKeys` — exactly the marks the api will write);
// «Dokumenty wymagane» needs no file (D12, one hint line instead); an empty
// e-mail gets the password hint (D11); the footer counts the preview badges
// (D7). The mode going off mid-form makes the form strict on the spot; a 400 /
// 422 of a save sent in the mode re-reads the mode first. Edit: unchanged.

import { zodResolver } from '@hookform/resolvers/zod';
import { Landmark, PencilLine } from 'lucide-react';
import { useTranslations } from 'next-intl';
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { Controller, useForm } from 'react-hook-form';
import { toast } from 'sonner';
import {
  EU_VAT_COUNTRIES,
  type CarrierDto,
  type CarrierWithTemporaryPasswordDto,
  type CreateCarrierDto,
  type UpdateCarrierDto,
} from '@magguarantee/shared';

import { PendingDataBadge } from '@/components/fleet/PendingDataBadge';
import { Button } from '@/components/ui/Button';
import type { FileUploadLabels } from '@/components/ui/FileUpload';
import { Input } from '@/components/ui/Input';
import { SearchSelect, type SearchSelectOption } from '@/components/ui/SearchSelect';
import { Textarea } from '@/components/ui/Textarea';
import { WizardStepper } from '@/components/carrier-onboarding/WizardStepper';
import { DataFillModeNotice } from '@/components/forms/DataFillModeNotice';
import { DataFillModeSummary } from '@/components/forms/DataFillModeSummary';
import { FormField, FormGrid, FormSection } from '@/components/forms/Form';
import {
  FormDialog,
  FormDialogBody,
  FormDialogDescription,
  FormDialogFooter,
  FormDialogHeader,
  FormDialogTitle,
} from '@/components/forms/FormDialog';
import {
  FieldValidationBadge,
  type FieldValidationState,
} from '@/components/forms/FieldValidationBadge';
import { ApiResponseError } from '@/lib/api/client';
import { isCarrierLoginArchived } from '@/lib/api/problemCode';
import { loginArchivedMessageKey } from '@/components/carriers/carrierArchiveModel';
import { checkWhitelist, INTEGRATION_UNAVAILABLE } from '@/lib/api/integrations';
import {
  CARRIER_FORM_DATE_FIELDS,
  carrierCreateFormSchema,
  carrierEditFormSchema,
  withRegistryDetailsCheck,
  withRegistryDetailsWire,
  type CarrierFormValues,
} from '@/lib/carriers/carrierForm';
import {
  fieldProvenance,
  type NipAutofillField,
  type NipRegistryField,
} from '@/lib/carriers/nipLookup';
import {
  carrierFillModeFormSchema,
  createFieldRequired,
  fillModePreviewKeys,
  fillModeRelaxedKeys,
} from '@/lib/forms/fillMode';
import { onInvalidToast } from '@/lib/forms/onInvalidToast';
import {
  PENDING_FORM_EMPTY,
  carrierEditTolerated,
  isEmptyFormValue,
  pendingBadgeShown,
  pendingKeysOf,
  seedPendingEmpty,
  tolerateEmptyKeys,
} from '@/lib/forms/pendingFields';
import { pendingAnchorFor, type PendingJumpRequest } from '@/lib/forms/pendingJump';
import { useCreateFillMode } from '@/lib/forms/useCreateFillMode';
import { usePendingJump } from '@/lib/forms/usePendingJump';
import { emailFormSeed } from '@/lib/format/email';
import { useAuth } from '@/lib/hooks/useAuth';
import { useCan } from '@/lib/hooks/useCan';
import { useCarrierFormDocuments } from '@/lib/hooks/useCarrierFormDocuments';
import {
  useCarrierNipLookup,
  type ViesLookupState,
  type WhitelistLookupState,
} from '@/lib/hooks/useCarrierNipLookup';
import { useCreateCarrier, useUpdateCarrier } from '@/lib/hooks/useCarriers';
import { useFormDraft } from '@/lib/hooks/useFormDraft';
import { useReseedOnOpen } from '@/lib/hooks/useReseedOnOpen';
import { useOpiekuni } from '@/lib/hooks/useLookups';
import { personOptions } from '@/lib/search/options/personOption';
import { cn } from '@/lib/utils';

import { CarrierRequiredDocuments } from './CarrierRequiredDocuments';

const DRAFT_KEY = 'draft:carriers:new';

// Codes used by EuVatSchema (regex `^[A-Z]{2}…`). The set of codes is
// stable so we keep a literal default rather than introducing another
// runtime constant.
const DEFAULT_VAT_COUNTRY = 'PL';

interface Props {
  open: boolean;
  carrier: CarrierDto | null;
  onClose: () => void;
  /**
   * `standalone` (default) — original behaviour: success closes the dialog
   * and emits a "saved" toast (plus the legacy 30s temp-password toast).
   *
   * `wizard` — dialog is part of the chained carrier-onboarding flow. Header
   * gets a <WizardStepper>; footer swaps to «Save and continue» / «Exit» (no
   * Skip on step 1 — the rest of the chain has nothing to attach to without
   * the carrier). On success the parent receives the created carrier via
   * `onCompleted`; the dialog doesn't toast and doesn't auto-close (the
   * orchestrator advances the step instead). `onExit` fires when the user
   * dismisses the wizard.
   *
   * Phase 3.2 — see docs/14-design-system.md § Phase 3.2.
   */
  mode?: 'standalone' | 'wizard';
  /** Wizard mode only — called on successful create with the new carrier. */
  onCompleted?: (created: CarrierWithTemporaryPasswordDto) => void;
  /** Wizard mode only — fires when the user cancels/exits. */
  onExit?: () => void;
  /**
   * Wizard mode only — current step (1..4) for the in-header stepper. The
   * carrier dialog itself only ever runs at step=1, but the stepper renders
   * all four pills so the operator sees the path ahead.
   */
  wizardCurrentStep?: 1 | 2 | 3 | 4;
  wizardCompletedSteps?: number[];
  wizardSkippedSteps?: number[];
  /**
   * Edit only (create ignores it) — open on a «Do uzupełnienia» field: its
   * key, or `'first'` for the first marked field in form order (docs/14
   * §19.11.7). A key without a field on screen behaves as `'first'`; no
   * marked field at all — the form opens as without the prop.
   */
  focusPendingField?: PendingJumpRequest;
}

// Single form-values shape for both modes (`CarrierFormValues`,
// `lib/carriers/carrierForm.ts`). Create has all the fields plus `password`;
// Update has neither `password` nor `login`. The onSubmit handler picks the
// right slice before posting.
//
// `_vatCountry` / `_vatNumber` are *form-only* helper fields. They never
// reach the API — `cleanForm` strips them after we combine them into
// `vatId`. RHF's `passthrough()` resolver lets these unknown keys live in
// the form state without tripping the strict Zod schemas.

const NUMERIC_FIELDS = [
  'paymentTerms',
  'insuranceValue',
  'numberOfVehicle',
] as const;

// Fields that are part of form state but never go to the API.
const FORM_ONLY_FIELDS = ['_vatCountry', '_vatNumber'] as const;

/**
 * «Kraj VAT» — the 27 VIES prefixes, labelled «DE — Niemcy» as before (the
 * code leads: the trigger is 8rem wide). A constant list, so one array for
 * every render (the picker caches the search texts by identity; docs/41
 * stage 5a). The label carries the code — «DE» and «niemcy» both find it.
 */
const VAT_COUNTRY_OPTIONS: readonly SearchSelectOption[] = EU_VAT_COUNTRIES.map((c) => ({
  value: c.code,
  label: `${c.code} — ${c.name}`,
}));

export function CarrierFormDialog({
  open,
  carrier,
  onClose,
  mode = 'standalone',
  onCompleted,
  onExit,
  wizardCurrentStep,
  wizardCompletedSteps,
  wizardSkippedSteps,
  focusPendingField,
}: Props) {
  const t = useTranslations('carriers');
  const tCommon = useTranslations('common');
  const tFill = useTranslations('dataFillMode.form');
  const tValidation = useTranslations('validation');
  const tWizard = useTranslations();
  const isEdit = carrier !== null;
  const isWizard = mode === 'wizard';
  const { user } = useAuth();
  // Phase 5.1 — opiekun callers always own the carriers they (re)create. The
  // backend rejects a foreign `opiekunId` with 403 and defaults to `=self`
  // when the field is omitted, so we hide the assignment picker entirely
  // for opiekun and keep the `defaultOpiekunId` baked into form state below.
  // scope: self-assignment (WHO owns the carrier), not a right — admin and
  // opiekun both hold `carriers.write`.
  const isOpiekunCaller = user?.role === 'opiekun';
  // §19.17.7 — who may delete an archived carrier decides the login hint.
  const canDeleteCarrier = useCan('carriers.delete');

  // Both schemas are .strict() but our form carries fields that aren't part
  // of the wire DTO (login/password in edit, plus the VAT split helpers). Passthrough lets RHF run the resolver against the
  // registered fields without choking on the spectator values; onSubmit
  // strips them before the API call. The create variant keeps the kabotaż ⇒
  // date refine (`carrierCreateFormSchema`).
  // §19.10 — the marks of THIS carrier (edit only) and what the edit may
  // leave empty: the marked keys plus a placeholder e-mail.
  const pending = isEdit && carrier ? pendingKeysOf('carrier', carrier.pendingFields) : [];
  const tolerated = isEdit && carrier ? carrierEditTolerated(carrier) : [];
  // §19.11.7 — the jump anchors (what the edit tolerates empty, not the values) and the jump.
  const anchorFor = pendingAnchorFor(tolerated);
  const pendingJump = usePendingJump(open, isEdit ? focusPendingField : undefined);

  // §19.12 — «Tryb uzupełniania danych»: a create follows the LIVE mode (D8).
  const fill = useCreateFillMode({
    open,
    isEdit,
    onTurnedOn: () => {
      // §19.12.5 — the strict check's errors of now-optional keys go.
      form.clearErrors(fillModeRelaxedKeys('carrier') as (keyof CarrierFormValues)[]);
      documents.clearFileErrors();
    },
    onStrictRecheck: () => void strictRecheck(),
  });
  const fillMode = fill.fillMode;

  // The foreign register's two fields (docs/14 §19.18.2) are checked by the
  // schemas' refine AND by `withRegistryDetailsCheck` — Zod skips a refine
  // while another field has the wrong type, the wrapper never does.
  const form = useForm<CarrierFormValues>({
    resolver: tolerateEmptyKeys(
      withRegistryDetailsCheck(
        zodResolver(
          isEdit
            ? carrierEditFormSchema
            : fillMode
              ? carrierFillModeFormSchema
              : carrierCreateFormSchema,
        ) as never,
      ),
      tolerated,
    ),
    defaultValues: getDefaults(),
  });

  // «Dokumenty wymagane» — file slots, their errors, «Aktualne» (§19.2).
  const documents = useCarrierFormDocuments({ form, carrier, open, fillMode });

  const tFile = useTranslations('fileUpload');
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

  const opiekuniQ = useOpiekuni();
  // docs/41 stage 5a — «Opiekun»: name, the login below (§26.7); memoized.
  const opiekunOptions = useMemo(() => personOptions(opiekuniQ.data ?? []), [opiekuniQ.data]);

  // ── Inline validation badge of «Konto EUR» (Biała Lista account check) ──
  const [accountState, setAccountState] = useState<FieldValidationState>('idle');
  const [accountMsg, setAccountMsg] = useState<string | undefined>(undefined);

  // ── NIP lookup (Biała Lista MF + VIES) → «Firma» / «Adres» / «Konto EUR» ──
  // Timing, field lock and request order: `useCarrierNipLookup`; what an
  // answer writes: `planNipAutofill` (lib/carriers/nipLookup.ts). The account
  // badge is reset whenever the lookup rewrites the account under it.
  const onNipFieldsWritten = useCallback((fields: NipAutofillField[]) => {
    if (fields.includes('accountEur')) {
      setAccountState('idle');
      setAccountMsg(undefined);
    }
  }, []);
  const nipLookup = useCarrierNipLookup({ form, onFieldsWritten: onNipFieldsWritten });
  const resetNipLookup = nipLookup.reset;
  const restoreNipLookup = nipLookup.restore;
  const nipLocked = nipLookup.loading;
  const tNip = useTranslations('carriers.nipLookup');
  const tSearch = useTranslations('searchSelect');
  // The MF account picker (several EUR accounts in the registry): an account
  // number is found by its digits too («PL 61 1090…»). Memoized.
  const accountChoiceOptions = useMemo<SearchSelectOption[]>(
    () => nipLookup.accountChoices.map((acc) => ({ value: acc, label: acc, searchDigits: acc })),
    [nipLookup.accountChoices],
  );
  const [watchedCompany, watchedAddress, watchedAccount] = form.watch([
    'company',
    'companyAddress',
    'accountEur',
  ]);

  const checkAccount = async () => {
    const nip = (form.getValues('nip') ?? '').trim();
    const account = (form.getValues('accountEur') ?? '').trim();
    if (!nip || !account) {
      setAccountState('idle');
      return;
    }
    setAccountState('loading');
    const res = await checkWhitelist(nip, account);
    if (res === INTEGRATION_UNAVAILABLE) {
      setAccountState('error');
      setAccountMsg(tValidation('error'));
      return;
    }
    if (res.accountAssigned) {
      setAccountState('valid');
      setAccountMsg(undefined);
    } else {
      setAccountState('invalid');
      setAccountMsg(undefined);
    }
  };

  // Persist create-mode drafts to sessionStorage; closing the dialog keeps
  // the user's typing intact. Edit mode skipped — server is source of truth.
  // A stored draft is reduced to today's fields: keys removed since it was
  // written (`insuranceExpiry` / `licenseExpiry`, 2026-10-29) would ride the
  // passthrough resolver into the strict api schema (400), and the document
  // dates belong to files, which a draft cannot hold.
  const draft = useFormDraft(form, DRAFT_KEY, {
    enabled: !isEdit,
    sanitize: (raw) => {
      const allowed = new Set<string>(Object.keys(getDefaults()));
      for (const field of CARRIER_FORM_DATE_FIELDS) allowed.delete(field);
      return Object.fromEntries(
        Object.entries(raw).filter(([k]) => allowed.has(k)),
      ) as Partial<CarrierFormValues>;
    },
  });

  // Default opiekunId on create: if the current user is an opiekun,
  // preselect their own id. Computed once per `user` change so reset()
  // below picks it up deterministically. scope: self-assignment, see above.
  const defaultOpiekunId = useMemo(
    () => (user?.role === 'opiekun' ? user.id : undefined),
    [user?.role, user?.id],
  );

  // Keep `vatId` in form state in lockstep with the country+number split so
  // Zod validates the composed value on submit (otherwise vatId stays '' until
  // the submit handler composes it, and the resolver rejects ahead of that).
  const watchedVatCountry = form.watch('_vatCountry');
  const watchedVatNumber = form.watch('_vatNumber');
  useEffect(() => {
    const composed = composeVatId(watchedVatCountry, watchedVatNumber);
    form.setValue('vatId', composed ?? '', { shouldValidate: false });
  }, [watchedVatCountry, watchedVatNumber, form]);

  const resetDocuments = documents.reset;

  useEffect(() => {
    // A lookup still running when the dialog closes must not write later.
    if (!open) resetNipLookup();
  }, [open, resetNipLookup]);

  // Seed on open / another carrier (or once the opiekun's own id resolves) only
  // — a live refetch of the same carrier must not wipe what is being typed
  // (docs/35 п. 30).
  useReseedOnOpen(open, [carrier?.id ?? null, defaultOpiekunId ?? null, isOpiekunCaller], () => {
    setAccountState('idle');
    // Fresh dialog open → no lookup history yet, no staged document files.
    // Edit: the stored NIP is «already looked up» — only a changed NIP asks
    // the registry again.
    resetNipLookup(isEdit && carrier ? (carrier.nip ?? '') : null);
    resetDocuments();
    if (isEdit && carrier) {
      const split = splitVatId(carrier.vatId);
      // §19.10.2 — a marked key opens empty (`0` → blank, a placeholder
      // address → blank); a placeholder address is never shown, marked or not.
      const marks = pendingKeysOf('carrier', carrier.pendingFields);
      form.reset(seedPendingEmpty<CarrierFormValues>({
        login: carrier.login,
        email: emailFormSeed(carrier.email),
        name: carrier.name ?? '',
        company: carrier.company ?? '',
        password: undefined,
        nip: carrier.nip ?? '',
        vatId: carrier.vatId ?? '',
        contactPerson: carrier.contactPerson ?? '',
        phone: carrier.phone ?? '',
        ordersEmail: emailFormSeed(carrier.ordersEmail),
        accountEur: carrier.accountEur ?? '',
        accountPln: carrier.accountPln ?? '',
        paymentTerms: carrier.paymentTerms ?? 30,
        insuranceValue: carrier.insuranceValue ?? undefined,
        // `null` (carriers from before 2026-10-29) → nothing selected.
        registryKind: carrier.registryKind ?? '',
        // The foreign register (docs/40) — set only with `foreign`.
        registryCountry: carrier.registryCountry ?? '',
        registryDetails: carrier.registryDetails ?? '',
        cabotageDe: carrier.cabotageDe,
        // Dates ride NEW files only — the stored files' dates are edited in
        // the «Dokumenty» tab (docs/14 B.5a).
        insuranceExpiresAt: '',
        cabotageDeExpiresAt: '',
        numberOfVehicle: carrier.numberOfVehicle ?? undefined,
        companyAddress: carrier.companyAddress ?? '',
        opiekunId: carrier.opiekunId,
        _vatCountry: split.country,
        _vatNumber: split.number,
      }, marks, PENDING_FORM_EMPTY.carrier));
    } else {
      // Reset to empty defaults first, then overlay any saved draft on top.
      // `?? ''` (docs/41 stage 5a): the native select wrote its «—» `''`
      // on mount; the <SearchSelect> writes only a pick — an untouched
      // «Opiekun» keeps «Wybierz wartość z listy», not «Wymagane».
      form.reset({
        ...getDefaults(),
        opiekunId: defaultOpiekunId ?? '',
      });
      draft.hydrate();
      // Phase 5.1 — opiekun callers ALWAYS own the carrier they create. If
      // `draft.hydrate()` above pulled in a stale sessionStorage draft whose
      // `opiekunId` was empty (saved during the brief window on a previous
      // mount before `useAuth` resolved), the auto-assigned id would be
      // wiped and the Zod resolver would reject the submission with
      // "Invalid uuid". Re-apply after hydrate so the hidden input always
      // carries the live user id.
      if (isOpiekunCaller && defaultOpiekunId) {
        form.setValue('opiekunId', defaultOpiekunId, { shouldValidate: false });
      }
      // The hydrated draft restores the typed NIP, but the lookup-derived
      // state (badges, source lines, the account picker under Konto EUR) was
      // wiped above. Look the NIP up again in «restore» mode — it fills only
      // empty fields, so nothing the draft holds is overwritten.
      restoreNipLookup();
    }
  });

  const createM = useCreateCarrier({
    onSuccess: (created) => {
      // Successful create — wipe the draft and reset the form so the next
      // "+ New" opens a clean slate.
      draft.clear();
      form.reset(getDefaults());
      resetDocuments();

      if (isWizard) {
        // Wizard mode: hand the created carrier (+ temp password) to the
        // orchestrator and DON'T toast/close. The orchestrator advances to
        // step 2 and the <TemporaryPasswordRow> in the fleet dialog headers
        // renders the password from then on.
        onCompleted?.(created);
        return;
      }

      // Phase 2 dev-only: API returns the temporary password in the response.
      // Surface it in a long-lived toast so the admin can copy it.
      if (created.temporaryPassword) {
        toast.success(
          t('tempPasswordToast', { password: created.temporaryPassword }),
          { duration: 30_000 },
        );
      } else {
        toast.success(tCommon('saved'));
      }
      onClose();
    },
    onError: (err) => void handleSubmitError(err),
  });
  const updateM = useUpdateCarrier({
    onSuccess: () => {
      toast.success(tCommon('saved'));
      onClose();
    },
    onError: (err) => void handleSubmitError(err),
  });

  // A document refusal of the api (422 CARRIER_DOCUMENT_REQUIRED / expiry /
  // registry mismatch) lands on its slot; anything else keeps the toast.
  // §19.12.5 — a create sent in the data-fill mode re-reads the mode first: if
  // it went off, the strict check takes over (`strictRecheck`).
  async function handleSubmitError(err: unknown) {
    if (await fill.recheckAfterRefusal(err)) return;
    // §19.17.7 — the login of an archived carrier: under «Login», our text.
    if (!isEdit && isCarrierLoginArchived(err)) {
      form.setError(
        'login',
        { type: 'server', message: t(loginArchivedMessageKey(canDeleteCarrier)) },
        { shouldFocus: true },
      );
      toast.error(tCommon('validationFailedToast'));
      return;
    }
    if (documents.applyServerError(err)) {
      toast.error(tCommon('validationFailedToast'));
      return;
    }
    toast.error(formatApiError(err, tCommon('errorGeneric')));
  }

  const invalidToast = onInvalidToast(form.setFocus, tCommon('validationFailedToast'));

  // §19.12.5 — the mode was found off after a refused save: the submit's own
  // checks (fields + document slots), without the submit.
  async function strictRecheck() {
    const valid = await form.trigger();
    const docsValid = documents.validate();
    if (!valid) invalidToast(form.formState.errors);
    else if (!docsValid) toast.error(tCommon('validationFailedToast'));
  }
  const submitForm = form.handleSubmit(
    (values) => {
      // The document slots are checked next to the resolver (files are not RHF
      // fields) — on both paths, so every missing piece shows at once.
      if (!documents.validate()) {
        toast.error(tCommon('validationFailedToast'));
        return;
      }
      // `vatId` is already kept in sync via the watch effect above, so
      // `values.vatId` is the composed value Zod just validated. The dates go
      // only with their slot's new file (the api refuses a date without one).
      // The foreign register's country / line go only with «Zagraniczny»
      // (`withRegistryDetailsWire`, docs/14 §19.18.2) — leaving it sends
      // neither and the api clears both.
      const cleaned = withRegistryDetailsWire(cleanForm(values));
      for (const field of CARRIER_FORM_DATE_FIELDS) delete cleaned[field];
      const { files, dates } = documents.payload();
      Object.assign(cleaned, dates);
      if (isEdit && carrier) {
        // login isn't editable per Update schema; password not allowed either.
        const { login: _login, password: _pw, ...rest } = cleaned;
        void _login;
        void _pw;
        updateM.mutate({ id: carrier.id, body: rest as UpdateCarrierDto, files });
      } else {
        fill.markSubmit();
        createM.mutate({ body: cleaned as CreateCarrierDto, files });
      }
    },
    (errors) => {
      documents.validate();
      invalidToast(errors);
    },
  );
  // Enter in a field submits too — not while the NIP lookup still owns
  // «Firma» / «Adres» / «Konto EUR» (Save is disabled for the same reason).
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    if (nipLocked) {
      e.preventDefault();
      return;
    }
    void submitForm(e);
  };

  const submitting = createM.isPending || updateM.isPending;
  const errs = form.formState.errors as Record<
    string,
    { message?: string } | undefined
  >;
  const errMsg = (key: string): string | undefined => errs[key]?.message;

  // §19.10.1 — the «Do uzupełnienia» badge after a marked field's label while
  // its control is empty; the control points at it (`aria-describedby`).
  const watchedPending = form.watch([
    'email',
    'ordersEmail',
    'nip',
    'contactPerson',
    'phone',
    'accountEur',
    'companyAddress',
    'insuranceValue',
  ]);
  const pendingShown: Record<string, boolean> = {
    email: pendingBadgeShown(pending, 'email', watchedPending[0]),
    ordersEmail: pendingBadgeShown(pending, 'ordersEmail', watchedPending[1]),
    nip: pendingBadgeShown(pending, 'nip', watchedPending[2]),
    contactPerson: pendingBadgeShown(pending, 'contactPerson', watchedPending[3]),
    phone: pendingBadgeShown(pending, 'phone', watchedPending[4]),
    accountEur: pendingBadgeShown(pending, 'accountEur', watchedPending[5]),
    companyAddress: pendingBadgeShown(pending, 'companyAddress', watchedPending[6]),
    insuranceValue: pendingBadgeShown(pending, 'insuranceValue', watchedPending[7]),
  };
  // §19.12.3 (D6) — a create in the data-fill mode: the PREVIEW badge on every
  // empty optional field — the marks the api will write.
  const previewCarrierKeys = fillMode
    ? fillModePreviewKeys('carrier', form.watch() as Record<string, unknown>)
    : [];
  const previewKeys: readonly string[] = previewCarrierKeys;
  const badgeShown = (key: string) => (isEdit ? pendingShown[key] === true : previewKeys.includes(key));
  const pendingId = (key: string) => `carrier-${key}-pending`;
  const pendingBadge = (key: string) =>
    badgeShown(key) ? (
      <PendingDataBadge id={pendingId(key)} preview={!isEdit} className="ml-1.5 align-middle" />
    ) : undefined;
  const pendingDescribedBy = (key: string) => (badgeShown(key) ? pendingId(key) : undefined);
  // The `*` of a field: create in the mode → only outside the optional keys.
  const req = (key: string) => createFieldRequired('carrier', key, fillMode);
  // D11 — an empty e-mail in the mode: no password e-mail will go out.
  const emailHintShown = fillMode && isEmptyFormValue(watchedPending[0]);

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
              ? tWizard('wizard.header.title', { n: wizardCurrentStep ?? 1 })
              : isEdit
                ? t('editCarrier')
                : t('newCarrier')}
          </FormDialogTitle>
          <FormDialogDescription>
            {isEdit && carrier ? carrier.login : null}
          </FormDialogDescription>
          {isWizard && (
            <WizardStepper
              currentStep={wizardCurrentStep ?? 1}
              completedSteps={wizardCompletedSteps ?? []}
              skippedSteps={wizardSkippedSteps ?? []}
            />
          )}
        </FormDialogHeader>

        <FormDialogBody>
          {/* §19.12.3 / §19.12.5 — first in the body; cannot be hidden. */}
          {fill.notice && <DataFillModeNotice variant={fill.notice} entity="carrier" />}
          <div className="space-y-6">
            <FormSection title={t('sections.account')}>
              <FormGrid cols={2}>
                <FormField
                  label={t('fields.login')}
                  required={!isEdit}
                  error={errMsg('login')}
                  htmlFor="carrier-login"
                >
                  <Input
                    id="carrier-login"
                    disabled={isEdit}
                    {...form.register('login')}
                  />
                </FormField>
                <FormField
                  label={t('fields.email')}
                  required={req('email')}
                  error={errMsg('email')}
                  htmlFor="carrier-email"
                  labelAdornment={pendingBadge('email')}
                  pendingAnchor={anchorFor('email')}
                  description={
                    emailHintShown ? (
                      <span id="carrier-email-fill-hint">{tFill('emailHint')}</span>
                    ) : undefined
                  }
                >
                  <Input
                    id="carrier-email"
                    type="email"
                    aria-describedby={
                      [pendingDescribedBy('email'), emailHintShown ? 'carrier-email-fill-hint' : null]
                        .filter(Boolean)
                        .join(' ') || undefined
                    }
                    {...form.register('email')}
                  />
                </FormField>
                <FormField
                  label={t('fields.name')}
                  required
                  error={errMsg('name')}
                  htmlFor="carrier-name"
                >
                  <Input id="carrier-name" {...form.register('name')} />
                </FormField>
                <FormField
                  label={t('fields.contactPerson')}
                  required={req('contactPerson')}
                  error={errMsg('contactPerson')}
                  htmlFor="carrier-contactPerson"
                  labelAdornment={pendingBadge('contactPerson')}
                  pendingAnchor={anchorFor('contactPerson')}
                >
                  <Input
                    id="carrier-contactPerson"
                    aria-describedby={pendingDescribedBy('contactPerson')}
                    {...form.register('contactPerson')}
                  />
                </FormField>
                <FormField
                  label={t('fields.phone')}
                  required={req('phone')}
                  error={errMsg('phone')}
                  htmlFor="carrier-phone"
                  labelAdornment={pendingBadge('phone')}
                  pendingAnchor={anchorFor('phone')}
                >
                  <Input
                    id="carrier-phone"
                    aria-describedby={pendingDescribedBy('phone')}
                    {...form.register('phone')}
                  />
                </FormField>
                <FormField
                  label={t('fields.ordersEmail')}
                  required={req('ordersEmail')}
                  error={errMsg('ordersEmail')}
                  htmlFor="carrier-ordersEmail"
                  labelAdornment={pendingBadge('ordersEmail')}
                  pendingAnchor={anchorFor('ordersEmail')}
                >
                  <Input
                    id="carrier-ordersEmail"
                    type="email"
                    aria-describedby={pendingDescribedBy('ordersEmail')}
                    {...form.register('ordersEmail')}
                  />
                </FormField>
                {/* §19.12.9 W15 — create only; optional in both modes: empty
                    is not sent and the api generates the password. */}
                {!isEdit && (
                  <FormField
                    label={t('fields.password')}
                    description={t('fields.passwordHint')}
                    error={errMsg('password')}
                    htmlFor="carrier-password"
                  >
                    <Input
                      id="carrier-password"
                      type="text"
                      autoComplete="new-password"
                      {...form.register('password')}
                    />
                  </FormField>
                )}
              </FormGrid>
            </FormSection>

            <FormSection title={t('sections.company')}>
              <FormGrid cols={2}>
                <FormField
                  label={t('fields.nip')}
                  required={req('nip')}
                  description={t('fields.nipHint')}
                  error={errMsg('nip')}
                  htmlFor="carrier-nip"
                  labelAdornment={pendingBadge('nip')}
                  pendingAnchor={anchorFor('nip')}
                >
                  <div className="space-y-1">
                    <Input
                      id="carrier-nip"
                      aria-describedby={pendingDescribedBy('nip')}
                      inputMode="text"
                      maxLength={20}
                      autoComplete="off"
                      {...form.register('nip', {
                        // Strip whitespace and hyphens so paste-from-Excel
                        // produces a clean alphanumeric string the API
                        // accepts (5–20 chars). Polish 10-digit NIP still
                        // passes; foreign TINs (Italian Codice Fiscale up to
                        // 16 etc.) also fit.
                        setValueAs: (v) =>
                          typeof v === 'string' ? v.replace(/[\s-]/g, '') : v,
                        // A complete NIP is looked up while still in the
                        // field (typed or pasted); leaving the field looks
                        // up right away.
                        onChange: (e: { target: { value: unknown } }) => {
                          nipLookup.onNipChange(e.target.value);
                        },
                        onBlur: () => {
                          nipLookup.onNipBlur();
                        },
                      })}
                    />
                    <NipLookupBadges
                      whitelist={nipLookup.whitelist}
                      vies={nipLookup.vies}
                      t={tNip}
                    />
                  </div>
                </FormField>
                <FormField
                  label={t('fields.vatId')}
                  description={t('fields.vatHint')}
                  error={errMsg('vatId')}
                  htmlFor="carrier-vatNumber"
                >
                  <div className="flex gap-2">
                    {/* docs/41 stage 5a — no visible label of its own: `ariaLabel`
                        names the trigger «Kraj VAT, {value}» (§26.5). */}
                    <Controller
                      control={form.control}
                      name="_vatCountry"
                      render={({ field }) => (
                        <SearchSelect
                          ref={field.ref}
                          id="carrier-vatCountry"
                          ariaLabel={t('fields.vatCountry')}
                          className="max-w-[8rem]"
                          value={field.value ?? ''}
                          onChange={field.onChange}
                          onBlur={field.onBlur}
                          options={VAT_COUNTRY_OPTIONS}
                          searchPlaceholder={tSearch('countrySearch')}
                        />
                      )}
                    />
                    <Input
                      id="carrier-vatNumber"
                      aria-label={t('fields.vatNumber')}
                      className="flex-1"
                      inputMode="text"
                      maxLength={12}
                      autoComplete="off"
                      {...form.register('_vatNumber', {
                        // Strip whitespace + hyphens; uppercase letters so
                        // EuVatSchema regex (`[A-Z]{2}[A-Za-z0-9]{2,12}`)
                        // is happy regardless of how the user typed it.
                        setValueAs: (v) =>
                          typeof v === 'string'
                            ? v.replace(/[\s-]/g, '').toUpperCase()
                            : v,
                      })}
                    />
                  </div>
                </FormField>
              </FormGrid>
              <FormField
                label={t('fields.company')}
                error={errMsg('company')}
                htmlFor="carrier-company"
                className="md:col-span-2"
              >
                <div className="space-y-1">
                  <Input
                    id="carrier-company"
                    readOnly={nipLocked}
                    aria-busy={nipLocked}
                    className={cn(nipLocked && LOCKED_FIELD_CLASS)}
                    {...form.register('company')}
                  />
                  <NipSourceLine
                    loading={nipLocked}
                    provenance={fieldProvenance('company', watchedCompany, nipLookup.registry.company)}
                    reg={nipLookup.registry.company}
                    t={tNip}
                  />
                </div>
              </FormField>
              <FormField
                label={t('fields.companyAddress')}
                required={req('companyAddress')}
                error={errMsg('companyAddress')}
                htmlFor="carrier-address"
                className="md:col-span-2"
                labelAdornment={pendingBadge('companyAddress')}
                pendingAnchor={anchorFor('companyAddress')}
              >
                <div className="space-y-1">
                  <Textarea
                    id="carrier-address"
                    aria-describedby={pendingDescribedBy('companyAddress')}
                    rows={2}
                    readOnly={nipLocked}
                    aria-busy={nipLocked}
                    className={cn(nipLocked && LOCKED_FIELD_CLASS)}
                    {...form.register('companyAddress')}
                  />
                  <NipSourceLine
                    loading={nipLocked}
                    provenance={fieldProvenance(
                      'companyAddress',
                      watchedAddress,
                      nipLookup.registry.companyAddress,
                    )}
                    reg={nipLookup.registry.companyAddress}
                    t={tNip}
                  />
                </div>
              </FormField>
            </FormSection>

            <FormSection title={t('sections.finance')}>
              <FormGrid cols={2}>
                <FormField
                  label={t('fields.accountEur')}
                  required={req('accountEur')}
                  error={errMsg('accountEur')}
                  htmlFor="carrier-accountEur"
                  labelAdornment={pendingBadge('accountEur')}
                  pendingAnchor={anchorFor('accountEur')}
                >
                  <div className="space-y-1">
                    <Input
                      id="carrier-accountEur"
                      aria-describedby={pendingDescribedBy('accountEur')}
                      readOnly={nipLocked}
                      aria-busy={nipLocked}
                      className={cn(nipLocked && LOCKED_FIELD_CLASS)}
                      {...form.register('accountEur', {
                        onBlur: () => {
                          void checkAccount();
                        },
                        // Manual typing dismisses the MF picker — once
                        // the user starts editing the account they don't
                        // want a dropdown nagging them.
                        onChange: () => {
                          if (nipLookup.accountChoices.length > 0) {
                            nipLookup.dismissAccountChoices();
                          }
                        },
                      })}
                    />
                    <NipSourceLine
                      loading={nipLocked}
                      provenance={fieldProvenance(
                        'accountEur',
                        watchedAccount,
                        nipLookup.registry.accountEur,
                      )}
                      reg={nipLookup.registry.accountEur}
                      t={tNip}
                    />
                    {nipLookup.accountChoices.length > 0 && (
                      <div className="space-y-1 rounded-[8px] border border-border bg-card p-2">
                        <p
                          id="carrier-account-picker-label"
                          className="text-[12px] text-text-sub"
                        >
                          {t('accountSelector.label')}
                        </p>
                        {/* docs/41 stage 5a — a pick writes «Konto EUR» and
                            closes this picker (`pickAccount` clears the
                            choices), so it never holds a value itself. */}
                        <SearchSelect
                          id="carrier-accountEur-choice"
                          labelId="carrier-account-picker-label"
                          value=""
                          onChange={(account) => {
                            // Registry data too: tagged MF, and a later NIP
                            // change clears it unless edited by hand.
                            nipLookup.pickAccount(account);
                            setAccountState('idle');
                            setAccountMsg(undefined);
                          }}
                          options={accountChoiceOptions}
                          placeholder={t('accountSelector.placeholder')}
                        />
                      </div>
                    )}
                    <FieldValidationBadge
                      state={accountState}
                      message={accountMsg}
                    />
                  </div>
                </FormField>
                <FormField
                  label={t('fields.accountPln')}
                  error={errMsg('accountPln')}
                  htmlFor="carrier-accountPln"
                >
                  <Input
                    id="carrier-accountPln"
                    {...form.register('accountPln')}
                  />
                </FormField>
                <FormField
                  label={t('fields.paymentTerms')}
                  error={errMsg('paymentTerms')}
                  htmlFor="carrier-paymentTerms"
                >
                  <Input
                    id="carrier-paymentTerms"
                    type="number"
                    {...form.register('paymentTerms', {
                      setValueAs: (v) =>
                        v === '' || v === null ? undefined : Number(v),
                    })}
                  />
                </FormField>
                <FormField
                  label={t('fields.insuranceValue')}
                  required={req('insuranceValue')}
                  error={errMsg('insuranceValue')}
                  htmlFor="carrier-insuranceValue"
                  labelAdornment={pendingBadge('insuranceValue')}
                  pendingAnchor={anchorFor('insuranceValue')}
                >
                  <Input
                    id="carrier-insuranceValue"
                    aria-describedby={pendingDescribedBy('insuranceValue')}
                    type="number"
                    step="0.01"
                    min={250000}
                    placeholder={t('fields.insuranceMinHint')}
                    {...form.register('insuranceValue', {
                      // Empty / null input → undefined so Zod treats the
                      // field as missing and surfaces "Required" instead of
                      // silently coercing to 0.
                      setValueAs: (v) =>
                        v === '' || v === null ? undefined : Number(v),
                    })}
                  />
                </FormField>
              </FormGrid>
            </FormSection>

            {/* ── Dokumenty wymagane (docs/14 §19.2) — right after «Finanse»:
                the OCP file follows the OCP sum. ── */}
            <CarrierRequiredDocuments
              form={form}
              carrier={isEdit ? carrier : null}
              documents={documents}
              fileLabels={fileLabels}
              fillMode={fillMode}
            />

            <FormSection title={t('sections.permits')}>
              <FormField
                label={t('fields.numberOfVehicle')}
                error={errMsg('numberOfVehicle')}
                htmlFor="carrier-numberOfVehicle"
              >
                <Input
                  id="carrier-numberOfVehicle"
                  type="number"
                  {...form.register('numberOfVehicle', {
                    setValueAs: (v) =>
                      v === '' || v === null ? undefined : Number(v),
                  })}
                />
              </FormField>
            </FormSection>

            {!isOpiekunCaller && (
              <FormSection title={t('sections.assignment')}>
                <FormField
                  label={t('fields.opiekun')}
                  required
                  error={errMsg('opiekunId')}
                  errorId="carrier-opiekunId-error"
                  htmlFor="carrier-opiekunId"
                >
                  {/* docs/41 stage 5a — required: «Wybierz…» is the empty
                      trigger, not a «—» row (SS3). */}
                  <Controller
                    control={form.control}
                    name="opiekunId"
                    render={({ field }) => (
                      <SearchSelect
                        ref={field.ref}
                        id="carrier-opiekunId"
                        value={field.value ?? ''}
                        onChange={field.onChange}
                        onBlur={field.onBlur}
                        options={opiekunOptions}
                        loading={opiekuniQ.isPending}
                        error={opiekuniQ.isError && opiekuniQ.data === undefined}
                        onRetry={() => void opiekuniQ.refetch()}
                        invalid={Boolean(errMsg('opiekunId'))}
                        describedBy={errMsg('opiekunId') ? 'carrier-opiekunId-error' : undefined}
                      />
                    )}
                  />
                </FormField>
              </FormSection>
            )}
            {/*
              Keep the opiekunId in form state (hidden) when the caller is
              an opiekun — `defaultOpiekunId` (set in the open effect) seeds
              it with the caller's own id, and the backend re-enforces.
              Without this hidden field the RHF register call is gone and
              the form value would never reach the wire payload.
            */}
            {isOpiekunCaller && (
              <input type="hidden" {...form.register('opiekunId')} />
            )}
          </div>
        </FormDialogBody>

        <FormDialogFooter>
          {documents.summary ? (
            <p className="mr-auto text-sm text-danger" role="alert">
              {documents.summary}
            </p>
          ) : (
            // §19.12.3 (D7) — the count of preview badges; a validation line wins.
            fillMode && <DataFillModeSummary entity="carrier" keys={previewCarrierKeys} />
          )}
          {isWizard ? (
            <>
              {/*
                Carrier (step 1) has no Skip — without the carrier row the
                rest of the chain has nothing to attach to. We still render
                Exit so the operator can abandon the flow.
              */}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => onExit?.()}
                disabled={submitting}
              >
                {tWizard('wizard.action.exit')}
              </Button>
              <Button type="submit" size="sm" disabled={submitting || nipLocked}>
                {submitting
                  ? tCommon('saving')
                  : tWizard('wizard.action.saveAndContinue')}
              </Button>
            </>
          ) : (
            <>
              {!isEdit && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    draft.clear();
                    form.reset({
                      ...getDefaults(),
                      opiekunId: defaultOpiekunId ?? '',
                    });
                    // Also clear the lookup (badges, source lines, picker,
                    // any request in flight) and the account badge so they
                    // don't dangle for fields that were just wiped.
                    resetNipLookup();
                    setAccountState('idle');
                    resetDocuments();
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
              <Button type="submit" size="sm" disabled={submitting || nipLocked}>
                {submitting ? tCommon('saving') : tCommon('save')}
              </Button>
            </>
          )}
        </FormDialogFooter>
      </form>
    </FormDialog>
  );
}

type NipLookupT = ReturnType<typeof useTranslations<'carriers.nipLookup'>>;

/** «Firma» / «Adres» / «Konto EUR» while the NIP lookup owns them (read-only). */
const LOCKED_FIELD_CLASS = 'cursor-wait opacity-60';

/**
 * Under the NIP: what each registry said — Biała Lista MF (name + VAT
 * status, the source of the autofill) and VIES (VAT-UE status). Nothing
 * before the first lookup.
 */
function NipLookupBadges({
  whitelist,
  vies,
  t,
}: {
  whitelist: WhitelistLookupState;
  vies: ViesLookupState;
  t: NipLookupT;
}) {
  if (whitelist.kind === 'idle' && vies.kind === 'idle') return null;

  let wl: { state: FieldValidationState; message: string } | null = null;
  switch (whitelist.kind) {
    case 'loading':
      wl = { state: 'loading', message: t('whitelistLoading') };
      break;
    case 'found':
      wl = {
        state: 'valid',
        message: whitelist.name
          ? whitelist.statusVat
            ? t('whitelistFoundStatus', {
                name: whitelist.name,
                status: whitelist.statusVat,
              })
            : t('whitelistFound', { name: whitelist.name })
          : t('whitelistFoundNoName'),
      };
      break;
    case 'notFound':
      wl = { state: 'invalid', message: t('whitelistNotFound') };
      break;
    case 'unavailable':
      wl = { state: 'error', message: t('whitelistUnavailable') };
      break;
  }

  const viesBadge: Record<
    Exclude<ViesLookupState['kind'], 'idle'>,
    { state: FieldValidationState; message: string }
  > = {
    loading: { state: 'loading', message: t('viesLoading') },
    valid: { state: 'valid', message: t('viesValid') },
    invalid: { state: 'invalid', message: t('viesInvalid') },
    unavailable: { state: 'error', message: t('viesUnavailable') },
  };
  const vs = vies.kind === 'idle' ? null : viesBadge[vies.kind];

  return (
    <div className="flex flex-col gap-0.5">
      {wl && <FieldValidationBadge state={wl.state} message={wl.message} />}
      {vs && (
        <FieldValidationBadge
          state={vs.state}
          message={vs.message}
          className="text-[12px]"
        />
      )}
    </div>
  );
}

/**
 * Under «Firma» / «Adres» / «Konto EUR»: where the value came from —
 * «Z Białej Listy MF, stan na …» / «Z VIES …», «Zmieniono ręcznie …» once
 * the user changed it, a spinner while the lookup runs.
 */
function NipSourceLine({
  loading,
  provenance,
  reg,
  t,
}: {
  loading: boolean;
  provenance: 'registry' | 'edited' | null;
  reg: NipRegistryField | undefined;
  t: NipLookupT;
}) {
  if (loading) {
    return <FieldValidationBadge state="loading" message={t('fieldLoading')} />;
  }
  if (!reg || !provenance) return null;
  let content: ReactNode;
  if (provenance === 'registry') {
    content = (
      <>
        <Landmark size={12} aria-hidden className="shrink-0" />
        {reg.source === 'whitelist'
          ? t('sourceWhitelist', { date: reg.asOf })
          : t('sourceVies', { date: reg.asOf })}
      </>
    );
  } else {
    content = (
      <>
        <PencilLine size={12} aria-hidden className="shrink-0" />
        {reg.source === 'whitelist' ? t('editedWhitelist') : t('editedVies')}
      </>
    );
  }
  return (
    <p className="inline-flex items-center gap-1.5 text-[12px] text-text-sub">
      {content}
    </p>
  );
}

function getDefaults(): CarrierFormValues {
  return {
    login: '',
    email: '',
    name: '',
    company: '',
    password: undefined,
    nip: '',
    vatId: '',
    contactPerson: '',
    phone: '',
    ordersEmail: '',
    accountEur: '',
    accountPln: '',
    // paymentTerms has a Zod default (30) but RHF needs a controlled value.
    // 30 mirrors the schema default so the user sees the canonical value.
    paymentTerms: 30,
    // insuranceValue is required (NOT NULL, must be > 0). Leave undefined so
    // the <input type="number"> stays empty until the user types — submitting
    // blank then surfaces the standard Zod "Required" / positive-number error
    // instead of silently sending 0.
    insuranceValue: undefined,
    // «Dokumenty wymagane» (§19.2): nothing pre-selected for the registry;
    // the dates stay empty until their slot's file is picked (create: the OCP
    // date is required — IsoDateSchema rejects '' on submit).
    registryKind: '',
    registryCountry: '',
    registryDetails: '',
    cabotageDe: false,
    insuranceExpiresAt: '',
    cabotageDeExpiresAt: '',
    numberOfVehicle: undefined,
    companyAddress: '',
    // opiekunId is required in CreateCarrierSchema (UUID). RHF needs a
    // string-shaped controlled value — empty string parks the Select on
    // its placeholder option and Zod will report "Invalid uuid" on submit
    // if the user hasn't picked one.
    opiekunId: '' as unknown as string,
    _vatCountry: DEFAULT_VAT_COUNTRY,
    _vatNumber: '',
  };
}

/**
 * Strip empty / undefined / null values + the form-only helper keys, coerce
 * numeric fields. Mutates nothing.
 */
function cleanForm(values: CarrierFormValues): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(values)) {
    if ((FORM_ONLY_FIELDS as readonly string[]).includes(k)) continue;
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

/**
 * Combine the country-code dropdown and the suffix input into the single
 * VAT-ID string the API expects. Returns `undefined` when the suffix is
 * empty so callers can omit the field entirely.
 */
function composeVatId(
  country: string | undefined,
  number: string | undefined,
): string | undefined {
  const c = (country ?? '').trim().toUpperCase();
  const n = (number ?? '').replace(/[\s-]/g, '').toUpperCase();
  if (!n) return undefined;
  // Country missing — fall back to PL so the resulting string still has the
  // 2-letter prefix EuVatSchema requires; any further validation is on the
  // server.
  return `${c || DEFAULT_VAT_COUNTRY}${n}`;
}

/**
 * Pull a user-facing message off an API error. The backend uses RFC 7807
 * problem-details with localized Polish messages for 4xx (e.g. 409 Conflict
 * "Login lub email są już zajęte"); we surface those as-is. For 5xx (server
 * crash) we fall through to the caller's generic fallback.
 */
function formatApiError(err: unknown, fallback: string): string {
  if (err instanceof ApiResponseError && err.status >= 400 && err.status < 500) {
    return err.message || fallback;
  }
  return fallback;
}

/**
 * Inverse of {@link composeVatId} — splits an existing carrier's `vatId`
 * back into the dropdown + suffix shape the form uses for display. Tolerant
 * of legacy values that don't start with a 2-letter prefix.
 */
function splitVatId(vatId: string | null | undefined): {
  country: string;
  number: string;
} {
  if (!vatId) return { country: DEFAULT_VAT_COUNTRY, number: '' };
  const head = vatId.slice(0, 2);
  if (/^[A-Z]{2}$/.test(head)) {
    return { country: head, number: vatId.slice(2) };
  }
  return { country: DEFAULT_VAT_COUNTRY, number: vatId };
}
