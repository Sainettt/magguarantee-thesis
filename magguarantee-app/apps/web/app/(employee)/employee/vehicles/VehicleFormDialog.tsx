'use client';

// Create / edit dialog for a vehicle — centered <FormDialog> (docs/14 §13.1,
// §13.3). Replaces the legacy right-side VehicleSheet. Sections top-to-bottom:
// Dane podstawowe · Kraje specjalne · Stawki · GPS · Karta paliwowa ·
// Porozumienie · Odpady · ADR. (Kabotaż left the vehicle 2026-10-29 — it is a
// carrier flag + company document now, docs/14 §19.5.)
//
// EURO is a static <Badge> «EURO VI» (the single-value select was removed).
// Conditional sub-blocks use the shared <RevealInset>. The umowa GPS / skan
// porozumienia uploads are <FileWithExpiry> slots with rule `none` (docs/14
// §13.2.5): the compact file strip only, NO «Ważny do» — vehicle documents have
// no expiry since 2026-11-12 (`DOCUMENT_EXPIRY_RULE.vehicle`, customer
// decision), so the form neither holds nor sends a date (the former
// `gpsExpiresAt` / `agreementExpiresAt` parts are gone from the contract). The
// fuel-card status badge is live-computed client-side; the porozumienie «Brak
// skanu» warning is amber + non-blocking.
//
// FILE STATE NOTE: attachment files are deliberately NOT part of the RHF form
// (CreateVehicleSchema is `.strict()` and `File` isn't JSON-serialisable, so it
// would break `useFormDraft`). They live in component `useState`; the submit
// handler hands them to the mutation as a separate `files` payload.
//
// STORED FILES (docs/14 §13.2.6, customer decisions 2026-11-04 / 2026-11-12):
// removing a stored file needs `carrier_documents.delete` (admin and opiekun
// by role since 2026-11-12; the api scopes the opiekun to his own carriers).
// Without it (a staff member whose `.delete` was revoked) the slots run
// `keepExisting` — no «×» on stored chips, a new pick is ADDED next to the
// stored file («Dodaj nowy plik») — and `removeAttachmentIds` is never sent
// (the api would answer 403 `ATTACHMENT_REMOVE_FORBIDDEN`). Admin and opiekun
// keep «×» + «Zmień» (replace = the old id in `removeAttachmentIds` + the new
// file).
//
// PLANISTA (docs/29 R1/R7, docs/14 §17.2, §7.9.22 A — stage A 2026-11-13):
// the field needs an ANSWER, not necessarily a planista (`vehiclePlannerFieldMode`):
//   create (every mode) — <VehiclePlannerField mode="choose">: «Wybierz…» ·
//     «Bez planisty (na razie)» · planiści; the placeholder blocks the save
//     (`plannerChoiceRequired`), «Bez planisty» goes out as `null` (an empty
//     multipart part);
//   edit, the vehicle HAS a planista (A5) — nobody, admin included, changes
//     it directly: <VehiclePlannerLockedField> (not registered in RHF), and
//     the PATCH never carries the key (the api answers 422
//     VEHICLE_PLANNER_CHANGE_REQUIRES_TRANSFER). The «Poproś o zmianę
//     planisty» of the opiekun (E1) and the admin (E2, any vehicle — D9) opens
//     <PlannerTransferRequestDialog> STACKED over this form — rendered outside
//     the <form> element, it is sent immediately, independent of «Zapisz»;
//   edit, the vehicle has NONE (A6) — <VehiclePlannerField mode="firstAssign">:
//     the FIRST planista is set right here, once; `plannerId` rides the PATCH
//     only when one is picked. No transfer request is possible for such a
//     vehicle (422 PLANNER_TRANSFER_NO_CURRENT_PLANNER), so no button. A lost
//     race (409 VEHICLE_PLANNER_ALREADY_ASSIGNED, or the 422 above for a stale
//     copy) toasts and re-reads the vehicle — its «Planista» turns locked.
//   stage B (2026-11-13, §7.9.23 A, point 1) — in A5 the admin (whoever the
//     api allows: `unassign.allowed`) also gets «Zdejmij planistę» next to the
//     request button → <UnassignPlannerDialog> stacked over the form, sent
//     immediately. A success re-reads the vehicle: the cell turns A6 (the
//     select on «Bez planisty», the team kept and prefilled, every other typed
//     field intact) and focus lands on «Planista». A 409 «planista changed»
//     re-reads it the same way, without moving focus.
// Since docs/41 stage 4 the «Planista» and the free «Przewoźnik» are
// <SearchSelect> pickers (docs/14 §26) — a value changes on a PICK only, so
// the «Zespół» follow-up never fires from a stray key.
// The «na razie brak» marker (`ASSIGNMENT_NONE`) never leaves the form: the
// resolver maps the pair through `vehicleAssignmentSubmitValues` before the
// schema, so the selects keep their own values on screen. One
// <FieldWarning id="vehicle-assignment-warning"> under the pair while the
// result is «without a planista / team» — `lib/vehicles/vehicleAssignmentForm.ts`.
//
// GPS DEVICE (docs/14 §20.9.3, docs/31 §3 п. 19 — stage 11, 2026-11-05): the
// field is the device NUMBER (`gpsDeviceNumber`) in <GpsDeviceCombobox>, the
// api links it to the registry «Urządzenia GPS». A lookup of the typed number
// previews the decision under the field (`assessGpsInput`): a free device, a
// new one, the previous device returning as «Wolne»; a number mounted in
// another vehicle or in service is a BLOCKING field error (the submit stops on
// it; the api answers the same with a 409, which lands on the field too). The
// value comes from `vehicle.gpsDevice` — the removed `gpsMobilePhone` (docs/31 stage 12) is
// neither read nor sent. On PATCH the number travels only when it changed; an
// EMPTY `gpsDeviceNumber` part takes the device off (`gpsDeviceNumberPatch`).
// Without `gps_devices.read` the field is a plain input (the api still links).
// UMOWA GPS (docs/14 §19.10.5, docs/36 user decision 14 — 2026-11-18): the
// scan is required on create with a device, and on edit ONLY when the save
// links a different device or removes the last approved umowa of a device that
// stays (`lib/vehicles/vehicleGpsScan.ts`, the mirror of the api rule). An
// unchanged device without an approved umowa (a registry mount, the carrier
// import) keeps an optional slot with a soft «Brak zatwierdzonej umowy» line.
// Stage 13 / 17 — a text that is exactly another device's ID «ID urządzenia»
// (not its number) is a blocking conflict too (`gpsId`; the api: 409
// `GPS_DEVICE_NUMBER_IS_GPS_ID`); the number the save sent is kept so a 409
// without `extensions.device` still sticks to the field.
//
// LOCKED CARRIER (docs/14 §19.9.2, 2026-11-12): `lockedCarrier` turns the
// standalone create into a single create for one carrier, opened from a «Brak:
// Ciągnik» chip of the carrier card — «Przewoźnik» read-only (the wizard's
// input), title «Nowy ciągnik — {carrier}», no stepper, footer «Anuluj /
// Zapisz», and NO session draft (a draft started for another carrier would
// bring its `carrierId` back). On success the caller's `onCompleted` takes over
// from `onClose` (the page reopens the card). Modes: `lib/forms/fleetFormMode.ts`.
//
// ZESPÓŁ (docs/14 §7.9.20 A, Teams T2 — 2026-11-13): the vehicle belongs to its
// planista's ACTIVE team. <VehicleTeamField> shows Z1 (create, no answer on
// «Planista» — locked «—»), Z2 (his active team — locked, dispatcher preview)
// or the manual <SearchSelect> — Z3 / Z4 (his team missing or inactive, create /
// edit) and, since stage A, no planista at all (A2 / A6) — which offers «Bez
// zespołu (na razie)» (`null`) and, on create, the «Wybierz…» placeholder. In
// Z2 the body carries his team (the api forces it regardless). Changing the
// planista re-seeds the value (Z2 — his team; otherwise the choice starts
// over: the placeholder on create, «Bez zespołu» on edit —
// `teamValueAfterPlannerChange`). Same in every mode (standalone, wizard,
// locked carrier, edit). Rules: `lib/vehicles/vehicleTeamField.ts`.
//
// «DO UZUPEŁNIENIA» (docs/14 §19.10, docs/36 §3.1 p. 12, decisions 9 / 15): a
// key of `vehicle.pendingFields` (`certificateL`, `type`, the four rates) opens
// EMPTY — «Certyfikat L» with neither Tak nor Nie, «Typ» on «Wybierz…», a blank
// rate — with the badge after its label while it stays empty. The save goes
// through without it and does not send it; an answer is sent even when it
// equals the import placeholder (`false`, `STD`) or is a rate of `0` — the api
// clears the mark on it. ONLY a marked key may stay empty: a vehicle without
// marks validates like the create, a `NULL` rate included (decision 15). The
// api drops the rate keys for a viewer without `vehicles.rates.read`.
// `lib/forms/pendingFields.ts`.
//
// JUMP TO THE FIELD (docs/14 §19.11.7): each marked key's field wrapper is a
// `data-pending-anchor`; `focusPendingField` (edit only) opens the form
// scrolled to that field — or the first one — focused and ringed
// (`lib/forms/usePendingJump.ts`). «Certyfikat L» is focused on its «Tak»
// radio (`data-jump-target` in <YesNoRadioGroup>).
//
// NON-FIELD MARKS (docs/37 §4.5–4.7, docs/14 §19.12.4): `gpsAgreementScan`
// (device, no approved umowa GPS) and `countries` (< 2 of GB / IT / FR). The
// edit shows the SOLID badge after the «Umowa GPS» slot label while the slot
// holds no new file — it replaces the soft «Brak zatwierdzonej umowy» line
// (D10) — and in the «Kraje specjalne» hint line while < 2 are ticked; both
// are jump anchors (the slot's pick button, the «GB» checkbox). By the MARK,
// not by the mode: with `countries` the edit validates without «min. 2 z 3»
// (`vehicleEditFormSchemaFor`); the umowa of a NEW device stays required.
//
// «TRYB UZUPEŁNIANIA DANYCH» (docs/14 §19.12.3, §19.12.5): a CREATE while the
// live mode is on validates with the api's relaxed schema: carrier and plate
// keep their `*` (decision 2 — «Planista» / «Zespół» lose theirs: «Wybierz…»
// left as it is goes out as «na razie brak», `null`, with the usual warning
// line and no mark — §19.12.9 W7); «Typ», «Certyfikat L» (opens WITHOUT an answer — a
// pre-selected «Nie» would silently answer it), the four rates and the umowa
// GPS slot lose it and show the PREVIEW badge while empty; «Kraje specjalne»
// lose «min. 2 z 3» (a preview badge instead). The footer counts the preview
// badges. The mode going off mid-form makes the form strict on the spot; a
// 400 / 422 of a save sent in the mode re-reads the mode first.

import { zodResolver } from '@hookform/resolvers/zod';
import { AlertTriangle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Controller, useForm, type Resolver } from 'react-hook-form';
import { toast } from 'sonner';
import {
  GPS_DEVICE_NUMBER_MAX,
  GPS_DEVICE_PLACEHOLDER,
  CreateVehicleSchema,
  WasteCountrySchema,
  AdrClassSchema,
  type CreateVehicleDto,
  type DocumentExpiryRule,
  type UpdateVehicleDto,
  type VehicleAttachmentCategory,
  type VehicleAttachmentDto,
  type VehicleDto,
} from '@magguarantee/shared';

import { CarrierSelect } from '@/components/carriers/CarrierSelect';
import { PendingDataBadge } from '@/components/fleet/PendingDataBadge';
import { GpsDeviceCombobox } from '@/components/gps/GpsDeviceCombobox';
import { GpsDeviceFieldStatus } from '@/components/gps/GpsDeviceFieldStatus';
import { Badge } from '@/components/ui/Badge';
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
import { PlannerTransferRequestDialog } from '@/components/transfers/PlannerTransferRequestDialog';
import {
  UnassignPlannerDialog,
  type UnassignPlannerPerson,
} from '@/components/transfers/UnassignPlannerDialog';
import { VehiclePlannerLockedField } from '@/components/transfers/VehiclePlannerLockedField';
import { VehicleLabel } from '@/components/vehicles/VehicleLabel';
import { VehiclePlannerField } from '@/components/vehicles/VehiclePlannerField';
import { VehicleTeamField } from '@/components/vehicles/VehicleTeamField';
import { EntityAlreadyExistsNotice } from '@/components/carrier-onboarding/EntityAlreadyExistsNotice';
import { TemporaryPasswordRow } from '@/components/carrier-onboarding/TemporaryPasswordRow';
import { WizardStepper } from '@/components/carrier-onboarding/WizardStepper';
import { FieldWarning } from '@/components/forms/FieldWarning';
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
import { YesNoRadioGroup } from '@/components/forms/YesNoRadioGroup';
import { hasAnyFile, hasNewFile, pickNewFiles } from '@/components/forms/fileWithExpiryState';
import { ApiResponseError } from '@/lib/api/client';
import { isVehiclePlannerAssignedMeanwhile } from '@/lib/api/problemCode';
import { getVehicle } from '@/lib/api/vehicles';
import { isAttachmentRemoveForbidden } from '@/lib/documents/documentProblems';
import { collectRemovedIds } from '@/lib/documents/removedAttachments';
import {
  assessGpsInput,
  gpsDeviceNumberPatch,
  type GpsServerConflict,
} from '@/lib/gps/deviceInput';
import { vehicleFormGpsConflict } from '@/lib/gps/errors';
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
  MIN_COUNTRIES,
  countriesTicked,
  createFieldRequired,
  fillModePreviewKeys,
  fillModeRelaxedKeys,
  vehicleEditFormSchemaFor,
  vehicleFillModeFormSchema,
} from '@/lib/forms/fillMode';
import { joinDescribedBy } from '@/lib/forms/describedBy';
import { onInvalidToast } from '@/lib/forms/onInvalidToast';
import {
  PENDING_FORM_EMPTY,
  VEHICLE_EDIT_STAND_INS,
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
import { GPS_DEVICES_KEY } from '@/lib/hooks/gpsDeviceKeys';
import { useGpsDeviceLookup } from '@/lib/hooks/useGpsDevices';
import { usePlanisci, useTeamLookups } from '@/lib/hooks/useLookups';
import {
  VEHICLES_KEY,
  useCreateVehicle,
  useUpdateVehicle,
} from '@/lib/hooks/useVehicles';
import type { VehicleAttachmentUploads } from '@/lib/api/vehicles';
import { countryCodeKeywords } from '@/lib/search/options/countryOption';
import { personName } from '@/lib/transfers/transferUi';
import {
  VEHICLE_ASSIGNMENT_WARNING_ID,
  plannerChoiceForTeam,
  teamValueAfterPlannerChange,
  vehicleAssignmentEditSeed,
  vehicleAssignmentSubmitValues,
  vehicleAssignmentWarningShown,
  vehiclePlannerFieldMode,
} from '@/lib/vehicles/vehicleAssignmentForm';
import { cleanVehicleFormValues, vehicleEditBody } from '@/lib/vehicles/vehicleFormBody';
import { gpsScanState } from '@/lib/vehicles/vehicleGpsScan';
import {
  vehicleTeamField,
  vehicleTeamFieldLocked,
} from '@/lib/vehicles/vehicleTeamField';

const DRAFT_KEY = 'draft:vehicles:new';

interface Props {
  open: boolean;
  vehicle: VehicleDto | null;
  onClose: () => void;
  /** `standalone` (default) — success toast + close. `wizard` — step 2 of the
   *  carrier-onboarding flow (see the wizard docs on VehicleSheet's ancestor). */
  mode?: 'standalone' | 'wizard';
  /** Standalone create for ONE carrier (docs/14 §19.9.2) — read-only carrier, no draft. */
  lockedCarrier?: LockedCarrier | null;
  wizardCarrierId?: string;
  wizardCarrierLabel?: string;
  wizardTempPassword?: string | null;
  /** After a successful create: the wizard's next step, or — when given
   *  outside the wizard — called after the toast instead of `onClose`. */
  onCompleted?: (created: VehicleDto) => void;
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

type FormValues = CreateVehicleDto;

/** The umowa GPS / porozumienie upload slots, keyed by bucket. */
type FileBucketKey = 'gps' | 'agreement';

const BUCKET_KEYS: FileBucketKey[] = ['gps', 'agreement'];

/** Maps a UI bucket key to the server `VehicleAttachmentCategory`. */
const BUCKET_CATEGORY: Record<FileBucketKey, VehicleAttachmentCategory> = {
  gps: 'gps',
  agreement: 'agreement',
};

/**
 * The expiry rule of both slots — `none`: umowa GPS and porozumienie have no
 * date since 2026-11-12 (`DOCUMENT_EXPIRY_RULE.vehicle`, pinned by
 * `keepExistingSlot.test.ts`). A literal on purpose: the form carries no date
 * state, so a rule read from shared that ever turned dated again must fail
 * loudly (the api's 422 `DOCUMENT_EXPIRY_REQUIRED`), not render a dead field.
 */
const VEHICLE_DOCUMENT_RULE: DocumentExpiryRule = 'none';

type FileBuckets = Record<FileBucketKey, FileUploadItem[]>;

const EMPTY_BUCKETS: FileBuckets = {
  gps: [],
  agreement: [],
};

/** `<FileWithExpiry>` date props of a rule-`none` slot — never rendered, never changed. */
const NO_DATE = { expiresAt: '', onExpiresAtChange: () => undefined } as const;

/** The «Stawki» inputs, in screen order — each may carry its own mark (decision 15). */
const RATE_KEYS = ['rateDe', 'rateUe', 'rateExport', 'rateImport'] as const;

/** «Typ» — three fixed types (docs/41 stage 5a; ≤ 6 rows, no search row — SS1). */
const VEHICLE_TYPE_OPTIONS: readonly SearchSelectOption[] = [
  { value: 'MEGA', label: 'MEGA' },
  { value: 'STD', label: 'STD' },
  { value: 'COIL', label: 'COIL' },
];

export function VehicleFormDialog({
  open,
  vehicle: vehicleProp,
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
  const t = useTranslations('vehicles');
  const tCommon = useTranslations('common');
  const tWizard = useTranslations();
  const tFile = useTranslations('fileUpload');
  const tMulti = useTranslations('multiSelect');
  const tGpsForm = useTranslations('gpsDevices.form');
  // §7.9.22 A6 — after a lost first-planista race the form re-reads the
  // vehicle (the host's copy is a list snapshot); that copy wins for the same
  // id until the dialog closes. The typed fields stay (no re-seed: same id).
  const [reloaded, setReloaded] = useState<VehicleDto | null>(null);
  const vehicle =
    vehicleProp && reloaded && reloaded.id === vehicleProp.id ? reloaded : vehicleProp;
  const isEdit = vehicle !== null;
  const isWizard = mode === 'wizard';
  const formMode = fleetFormMode({ isEdit, mode, lockedCarrier });
  const isLocked = formMode === 'lockedCarrier';
  const carrierField = fleetFormCarrierField(formMode);
  const draftEnabled = fleetFormDraftEnabled(formMode);
  const presetCarrierId = fleetFormPresetCarrierId({ mode: formMode, wizardCarrierId, lockedCarrier });
  // §13.2.6 — only a holder of `carrier_documents.delete` (admin, opiekun)
  // removes or replaces stored files; anybody else adds a new one next to
  // them.
  const canRemoveExisting = useCan('carrier_documents.delete');
  // §20.9.3 — the combobox + lookup need the registry read right (admin and
  // opiekun, the two roles that edit vehicles, both hold it).
  const canReadGps = useCan('gps_devices.read');
  const qc = useQueryClient();

  const planisciQ = usePlanisci();
  const teamsQ = useTeamLookups();

  // §7.9.22 A — the «Planista» face: choose (create) / firstAssign (A6) /
  // locked (A5).
  const plannerMode = vehiclePlannerFieldMode({
    isEdit,
    vehiclePlannerId: vehicle?.plannerId,
  });

  // §7.9.20 A — the «Zespół» face (Z1–Z4, no planista) follows the planista:
  // the form's choice on create and in A6, the vehicle's (locked) planista in
  // A5 — whose team the vehicle itself reports (`planner.team`, T3), so a
  // deactivated planista missing from the lookup still gets the face the api
  // will apply.
  const teamFieldFor = (plannerId: string | null | undefined) =>
    vehicleTeamField({
      mode: isEdit ? 'edit' : 'create',
      plannerId,
      planners: planisciQ.data,
      plannersFailed: planisciQ.isError,
      plannerTeam: plannerMode === 'locked' ? vehicle?.planner?.team : undefined,
    });
  // §19.12.9 W7 — in the data-fill mode an unanswered «Planista» IS «Bez
  // planisty»: the team gets the same face (the manual select, not Z1).
  const teamFieldForForm = (formPlannerId: string | null | undefined) =>
    teamFieldFor(
      plannerMode === 'locked'
        ? (vehicle?.plannerId ?? null)
        : plannerChoiceForTeam(formPlannerId, fillMode),
    );

  // §19.10 — the marks of THIS vehicle (edit only) = what the edit may leave
  // empty (decisions 9 / 15); nothing else is spared the create rules.
  const pending = isEdit && vehicle ? pendingKeysOf('vehicle', vehicle.pendingFields) : [];
  // Only the FIELD marks hold a value the edit may leave empty.
  const toleratedFields = isEdit && vehicle ? pendingFieldKeysOf('vehicle', vehicle.pendingFields) : [];
  // §19.11.7 — the jump anchors (the record's marks, not the values) and the jump.
  const anchorFor = pendingAnchorFor(pending);
  const pendingJump = usePendingJump(open, isEdit ? focusPendingField : undefined);

  // §19.12 — «Tryb uzupełniania danych»: a create follows the LIVE mode (D8).
  const fill = useCreateFillMode({
    open,
    isEdit,
    onTurnedOn: () => {
      // §19.12.5 — the strict check's errors of now-optional keys go (and
      // «min. 2 z 3», which the mode drops); a «Nie» nobody chose is no answer.
      form.clearErrors([
        ...(fillModeRelaxedKeys('vehicle') as (keyof FormValues)[]),
        'gb',
        // W7 — an unanswered «Planista» / «Zespół» is «na razie brak» now.
        'plannerId',
        'dispatchTeamId',
      ]);
      setFileFieldErrors({});
      setAttachmentError(null);
      if (form.getValues('certificateL') === false && !form.getFieldState('certificateL').isDirty) {
        form.setValue('certificateL', null as unknown as boolean);
      }
    },
    onStrictRecheck: () => void strictRecheck(),
  });
  const fillMode = fill.fillMode;

  const form = useForm<FormValues>({
    // Edit validates with the create rules (`VehicleEditFormSchema`; without
    // «min. 2 z 3» while the vehicle carries `countries` — docs/37 §4.7); a
    // create in the data-fill mode with the api's relaxed schema. Before
    // the schema the pair is mapped to its BODY values (§7.9.22 A): «na razie
    // brak» → `null`, Z2 → the planista's team, `plannerId` dropped in A5 and
    // for «Bez planisty» in A6 — the selects themselves keep their values.
    // Around it, `tolerateEmptyKeys` lets a still-empty marked key pass and
    // keeps it out of the values handed to the submit.
    // RHF re-reads `resolver` from the options on every render, so it always
    // sees the current mode, lookup and vehicle.
    resolver: tolerateEmptyKeys(
      ((values, context, options) =>
        zodResolver(
          isEdit
            ? vehicleEditFormSchemaFor(pending)
            : fillMode
              ? vehicleFillModeFormSchema
              : CreateVehicleSchema,
        )(
          vehicleAssignmentSubmitValues(values, {
            plannerMode,
            teamField: teamFieldForForm(values.plannerId),
            // W7 — a fill-mode create sends «Wybierz…» as «na razie brak».
            emptyIsNone: fillMode,
          }) as never,
          context,
          options as never,
        )) as Resolver<FormValues>,
      toleratedFields,
      VEHICLE_EDIT_STAND_INS,
    ),
    defaultValues: getDefaults(false),
  });

  // E1 / E2 — the opiekun's / admin's transfer request, stacked over this
  // form (§17.2.2).
  const [requestOpen, setRequestOpen] = useState(false);
  // §7.9.23 — «Zdejmij planistę»: the planista on screen when it was opened
  // (`null` = closed). Captured, so a re-read that empties the cell does not
  // blank the dialog it is still showing.
  const [unassignPlanner, setUnassignPlanner] = useState<UnassignPlannerPerson | null>(
    null,
  );
  // After a removal the A6 select replaces the locked cell; focus it once it
  // is there (§7.9.23 C).
  const [focusPlannerPending, setFocusPlannerPending] = useState(false);
  useEffect(() => {
    if (!open) {
      setRequestOpen(false);
      setUnassignPlanner(null);
      setFocusPlannerPending(false);
      setReloaded(null);
    }
  }, [open]);

  const [fileBuckets, setFileBuckets] = useState<FileBuckets>(EMPTY_BUCKETS);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  // Field-level required-file signalling (§13.2.2) — set on submit, cleared on
  // any file change.
  const [fileFieldErrors, setFileFieldErrors] = useState<
    Partial<Record<FileBucketKey, boolean>>
  >({});
  // §20.9.3 — a device-link 409 of the last save: a conflict on its number
  // (with the time, so a FRESHER registry lookup supersedes it), or a race.
  const [gpsServerConflict, setGpsServerConflict] = useState<
    (GpsServerConflict & { at: number }) | null
  >(null);
  const [gpsRace, setGpsRace] = useState(false);
  // The device number the last save sent (`undefined` part → `null`).
  const submittedGpsRef = useRef<string | null>(null);

  const watchedPlannerId = form.watch('plannerId');
  const teamField = teamFieldForForm(watchedPlannerId);

  const draft = useFormDraft(form, DRAFT_KEY, {
    enabled: draftEnabled,
    sanitize: (raw) => {
      const allowed = new Set(Object.keys(getDefaults()));
      return Object.fromEntries(
        Object.entries(raw).filter(([k]) => allowed.has(k)),
      ) as Partial<FormValues>;
    },
  });

  // Seed on open / another vehicle (or preset carrier) only — a live refetch of
  // the same vehicle must not wipe the typed fields or staged files (docs/35 п. 30).
  useReseedOnOpen(open, [vehicle?.id ?? null, formMode, presetCarrierId ?? null], () => {
    setAttachmentError(null);
    setFileFieldErrors({});
    setGpsServerConflict(null);
    setGpsRace(false);
    if (isEdit && vehicle) {
      // §7.9.22 A5 / A6 — the pair: `plannerId` only for a vehicle WITHOUT a
      // planista (A6, starts on «Bez planisty»; A5 does not hold it, docs/29
      // R1), the team as stored or «Bez zespołu». §19.10.2 — a marked key
      // opens empty, never on its import placeholder (`false` / `STD`).
      const marks = pendingKeysOf('vehicle', vehicle.pendingFields);
      form.reset(seedPendingEmpty<FormValues>({
        carrierId: vehicle.carrierId,
        plateNumber: vehicle.plateNumber,
        active: vehicle.active,
        ...vehicleAssignmentEditSeed(vehicle),
        notes: vehicle.notes ?? '',
        certificateL: vehicle.certificateL,
        euro: vehicle.euro,
        fuelCard: vehicle.fuelCard,
        fuelCardNumber: vehicle.fuelCardNumber ?? '',
        fuelCardExpiry: vehicle.fuelCardExpiry ?? '',
        fuelCardPin: vehicle.fuelCardPin ?? '',
        type: vehicle.type,
        gb: vehicle.gb ?? false,
        it: vehicle.it ?? false,
        fr: vehicle.fr ?? false,
        agreement: vehicle.agreement ?? false,
        rateDe: vehicle.rateDe ?? (undefined as unknown as number),
        rateUe: vehicle.rateUe ?? (undefined as unknown as number),
        rateExport: vehicle.rateExport ?? (undefined as unknown as number),
        rateImport: vehicle.rateImport ?? (undefined as unknown as number),
        ratesPlusTolls: vehicle.ratesPlusTolls ?? false,
        wasteAllowed: vehicle.wasteAllowed,
        wasteCountries: vehicle.wasteCountries ?? [],
        adr: vehicle.adr,
        adrClasses: vehicle.adrClasses ?? [],
        // The registry device (docs/31 stage 11) — never `gpsMobilePhone`.
        gpsDeviceNumber: vehicle.gpsDevice?.number ?? '',
        sideNumber: vehicle.sideNumber ?? '',
      }, marks, PENDING_FORM_EMPTY.vehicle));
      setFileBuckets(attachmentsToBuckets(vehicle.attachments ?? []));
    } else {
      form.reset({
        ...getDefaults(fillMode),
        ...(presetCarrierId ? { carrierId: presetCarrierId } : {}),
      });
      setFileBuckets(EMPTY_BUCKETS);
      // A no-op unless the draft is on (standalone create only).
      draft.hydrate();
      // §19.12.3 — in the mode a draft's «Nie» (the strict default it saved)
      // is no answer: «Certyfikat L» opens unanswered, with its preview badge.
      if (fillMode && form.getValues('certificateL') === false) {
        form.setValue('certificateL', null as unknown as boolean);
      }
      // …and the reverse: a draft written while the mode was on (or the
      // post-save reset to the mode's defaults) carries an unanswered
      // `null`; a strict create opens on its default «Nie» again.
      if (!fillMode && form.getValues('certificateL') == null) {
        form.setValue('certificateL', false);
      }
    }
  });

  const createM = useCreateVehicle({
    onSuccess: (created) => {
      // Only the free create owns the draft — a locked / wizard save must not
      // wipe a draft the operator keeps on the vehicles page.
      if (draftEnabled) draft.clear();
      form.reset(getDefaults(fillMode));
      setFileBuckets(EMPTY_BUCKETS);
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
  const updateM = useUpdateVehicle({
    onSuccess: () => {
      toast.success(tCommon('saved'));
      onClose();
    },
    onError: (err) => void handleSubmitError(err),
  });

  /**
   * Re-read the vehicle and re-seed ONLY the «Planista» / «Zespół» pair from
   * it — every other typed field stays (same id, no re-seed):
   *   - §7.9.22 A6 — the first planista lost a race (or the copy was stale):
   *     nothing was written; with a planista the field turns locked (A5), the
   *     team follows his (T2);
   *   - §7.9.23 C — the planista was removed (or, 409, changed meanwhile):
   *     without one the cell turns A6 on «Bez planisty», the team kept.
   * `invalidate: false` — the caller's mutation already invalidated the
   * vehicles (and must keep the journal it wrote from the response).
   */
  async function reloadVehicle(
    id: string,
    opts: { invalidate?: boolean; focusPlanner?: boolean } = {},
  ): Promise<void> {
    if (opts.invalidate ?? true) void qc.invalidateQueries({ queryKey: VEHICLES_KEY });
    try {
      const fresh = await qc.fetchQuery({
        queryKey: [...VEHICLES_KEY, 'detail', id],
        queryFn: () => getVehicle(id),
      });
      setReloaded(fresh);
      const seed = vehicleAssignmentEditSeed(fresh);
      form.setValue('plannerId', seed.plannerId);
      form.setValue('dispatchTeamId', seed.dispatchTeamId);
      form.clearErrors(['plannerId', 'dispatchTeamId']);
      if (opts.focusPlanner) setFocusPlannerPending(true);
    } catch {
      // The toast already said it; a failed re-read leaves the form as it is
      // (a second save meets the api's own refusal again).
    }
  }

  /** The planista the locked cell shows (A5) — the one «Zdejmij planistę» removes. */
  const shownPlanner = vehicle?.planner ?? null;
  const plannerSelectReady = plannerMode === 'firstAssign';
  useEffect(() => {
    if (!focusPlannerPending || !plannerSelectReady) return;
    setFocusPlannerPending(false);
    // After the commit that mounted (and registered) the A6 select.
    requestAnimationFrame(() => form.setFocus('plannerId'));
  }, [focusPlannerPending, plannerSelectReady, form]);

  async function handleSubmitError(err: unknown) {
    // §19.12.5 — a create sent in the data-fill mode re-reads the mode first:
    // if it went off, the strict check takes over (`strictRecheck`).
    if (await fill.recheckAfterRefusal(err)) return;
    if (isVehiclePlannerAssignedMeanwhile(err) && vehicle) {
      toast.error(t('fields.plannerAssignedMeanwhile'));
      void reloadVehicle(vehicle.id);
      return;
    }
    // §20.9.3 — the device link refused the number (409): onto the field.
    // The registry changed under the lookup, so it is refetched too.
    const gpsConflict = vehicleFormGpsConflict(err, submittedGpsRef.current);
    if (gpsConflict) {
      void qc.invalidateQueries({ queryKey: GPS_DEVICES_KEY });
      if (gpsConflict.kind === 'race') setGpsRace(true);
      else setGpsServerConflict({ ...gpsConflict, at: Date.now() });
      form.setFocus('gpsDeviceNumber');
      return;
    }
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
    // (No `DOCUMENT_EXPIRY_*` branch: vehicle documents carry no date since
    // 2026-11-12 and the api drops a stale tab's date parts silently.)
    // 409 conflicts carry a user-facing RFC-7807 message (`detail`) that names
    // the real reason — a duplicate plate, or a plate that belongs to a
    // previously-removed vehicle and cannot be recreated
    // (`VEHICLE_PLATE_SOFT_DELETED`). Surface it inline instead of the opaque
    // generic toast so the operator sees WHY the save failed.
    if (err instanceof ApiResponseError && err.status === 409 && err.message) {
      setAttachmentError(err.message);
      return;
    }
    toast.error(tCommon('errorGeneric'));
  }

  /** The vehicle's stored umowa GPS files with their review status (§19.10.5). */
  const storedGpsScans = useMemo(
    () =>
      (vehicle?.attachments ?? [])
        .filter((att) => att.category === 'gps')
        .map((att) => ({ id: att.id, status: att.status })),
    [vehicle?.attachments],
  );

  const setBucket = useCallback((key: FileBucketKey, items: FileUploadItem[]) => {
    setFileBuckets((prev) => ({ ...prev, [key]: items }));
    setAttachmentError(null);
    setFileFieldErrors((prev) => ({ ...prev, [key]: false }));
  }, []);

  const invalidToast = onInvalidToast(form.setFocus, tCommon('validationFailedToast'));

  /** §19.10.5 / §19.12 — the umowa GPS rule for the device number `formNumber`. */
  const gpsScanFor = (formNumber: string | null | undefined) =>
    gpsScanState({
      isEdit,
      storedNumber: vehicle?.gpsDevice?.number ?? null,
      formNumber,
      storedScans: storedGpsScans,
      slot: fileBuckets.gps,
      fillMode,
      marked: pending.includes('gpsAgreementScan'),
    });

  // §19.12.5 — the mode was found off after a refused save: the submit's own
  // checks (fields + the umowa GPS slot), without the submit.
  async function strictRecheck() {
    const valid = await form.trigger();
    const scanMissing = gpsScanFor(form.getValues('gpsDeviceNumber')).missing;
    if (scanMissing) {
      setFileFieldErrors({ gps: true });
      setAttachmentError(tFile('required.gps'));
    }
    if (!valid) invalidToast(form.formState.errors);
    else if (scanMissing) toast.error(tCommon('validationFailedToast'));
  }

  const onSubmit = form.handleSubmit(
    (values) => {
      // §20.9.3 — a number mounted elsewhere / in service blocks «Zapisz».
      if (gpsAssessment.conflict) {
        form.setFocus('gpsDeviceNumber');
        return;
      }
      setGpsRace(false);
      // §19.10.5 — the umowa GPS only when the device is mounted / changed (or
      // its last approved umowa removed); the mirror of the api's rule. A
      // create in the data-fill mode never needs it (the mark, §19.12.3).
      const scanOnSubmit = gpsScanFor(values.gpsDeviceNumber);
      const missing: FileBucketKey[] = scanOnSubmit.missing ? ['gps'] : [];
      if (missing.length > 0) {
        setFileFieldErrors(
          Object.fromEntries(missing.map((k) => [k, true])) as Record<
            FileBucketKey,
            boolean
          >,
        );
        setAttachmentError(
          missing.map((k) => tFile(`required.${BUCKET_CATEGORY[k]}`)).join(' · '),
        );
        return;
      }
      setAttachmentError(null);
      setFileFieldErrors({});

      // Files only — no date part rides with them (rule `none`). A `null`
      // planista / team («na razie brak», §7.9.22 A) stays in the body.
      const cleaned = cleanVehicleFormValues(values);
      const newFiles = collectNewFiles(fileBuckets);

      if (isEdit && vehicle) {
        // `plannerId` only as the first planista of a vehicle without one
        // (A6); a vehicle with one never sends it (docs/29 R1 — the api
        // answers 422). The device number is re-added below only when it
        // changed.
        // Always `[]` without `carrier_documents.delete` (§13.2.6).
        const removeAttachmentIds = collectRemovedIds(
          vehicle.attachments ?? [],
          BUCKET_KEYS.map((k) => fileBuckets[k]),
          canRemoveExisting,
        );
        const body: Record<string, unknown> = vehicleEditBody(cleaned, plannerMode);
        if (removeAttachmentIds.length > 0) {
          body.removeAttachmentIds = removeAttachmentIds;
        }
        // `''` = an empty multipart part = take the device off (docs/13).
        const gpsPatch = gpsDeviceNumberPatch(
          vehicle.gpsDevice?.number ?? null,
          values.gpsDeviceNumber,
        );
        if (gpsPatch !== undefined) body.gpsDeviceNumber = gpsPatch;
        submittedGpsRef.current = gpsPatch || null;
        updateM.mutate({
          id: vehicle.id,
          body: body as UpdateVehicleDto,
          files: newFiles,
        });
      } else {
        submittedGpsRef.current = (values.gpsDeviceNumber ?? '').trim() || null;
        fill.markSubmit();
        createM.mutate({ body: cleaned as CreateVehicleDto, files: newFiles });
      }
    },
    invalidToast,
  );

  const submitting = createM.isPending || updateM.isPending;
  const errs = form.formState.errors;

  // §7.9.22 A — one warning for the pair while the RESULT is «without a
  // planista / team»; both controls point at it while it shows.
  const dispatchTeamId = form.watch('dispatchTeamId');
  const assignmentWarning = vehicleAssignmentWarningShown({
    plannerMode,
    plannerValue: watchedPlannerId,
    teamField,
    teamValue: dispatchTeamId,
    // W7 — in the data-fill mode «Wybierz…» left empty is «na razie brak».
    emptyIsNone: fillMode,
  });
  const assignmentDescribedBy = assignmentWarning ? VEHICLE_ASSIGNMENT_WARNING_ID : undefined;

  // Conditional reveals.
  const gpsRaw = form.watch('gpsDeviceNumber') ?? '';
  const gpsNumber = gpsRaw.trim();
  const gpsFilled = gpsNumber.length > 0;

  // §20.9.3 — the registry lookup of the typed number and its verdict.
  const currentDevice = isEdit ? (vehicle?.gpsDevice ?? null) : null;
  const gpsLookup = useGpsDeviceLookup(gpsRaw, {
    enabled:
      open && canReadGps && gpsNumber !== '' && gpsNumber !== currentDevice?.number,
  });
  const gpsAssessment = assessGpsInput({
    input: gpsRaw,
    current: currentDevice,
    vehicleId: vehicle?.id ?? null,
    lookup: canReadGps ? gpsLookup : { settled: false, devices: [] },
    // A registry answer fetched after the 409 is the fresher truth (e.g. the
    // device was unmounted in another tab meanwhile).
    serverConflict:
      gpsServerConflict && !(gpsLookup.settled && gpsLookup.updatedAt > gpsServerConflict.at)
        ? gpsServerConflict
        : null,
  });
  const clearGpsServerState = () => {
    setGpsServerConflict(null);
    setGpsRace(false);
  };
  // §19.10.5 — is the umowa GPS slot required right now, or only advised?
  const gpsScan = gpsScanFor(gpsRaw);

  // §19.12.3 (D6) — a create in the data-fill mode: the PREVIEW badge on every
  // empty optional field and file slot — exactly the marks the api will write
  // for these values and the files the save carries.
  const previewVehicleKeys = fillMode
    ? fillModePreviewKeys('vehicle', form.watch() as Record<string, unknown>, [
        ...(pickNewFiles(fileBuckets.gps).length > 0 ? (['gps'] as const) : []),
        ...(pickNewFiles(fileBuckets.agreement).length > 0 ? (['agreement'] as const) : []),
      ])
    : [];
  const previewKeys: readonly string[] = previewVehicleKeys;
  // The `*` of a field: create in the mode → only outside the optional keys.
  const req = (key: string) => createFieldRequired('vehicle', key, fillMode);

  // §19.10.1 — the «Do uzupełnienia» badge of a marked field, while it is
  // empty (edit); §19.12.3 — the preview badge (create in the mode).
  const typeValue = form.watch('type');
  const certificateLValue = form.watch('certificateL');
  const typePending = isEdit
    ? pendingBadgeShown(pending, 'type', typeValue)
    : previewKeys.includes('type');
  const certificateLPending = isEdit
    ? pendingBadgeShown(pending, 'certificateL', certificateLValue)
    : previewKeys.includes('certificateL');
  // §19.12.4 — the non-field marks: edit while the mark stands AND the form
  // has not closed it yet (no new umowa / < 2 countries); create — preview.
  const [gbValue, itValue, frValue] = form.watch(['gb', 'it', 'fr']);
  const gpsScanBadge = isEdit
    ? pending.includes('gpsAgreementScan') && !hasNewFile(fileBuckets.gps)
    : previewKeys.includes('gpsAgreementScan');
  const countriesBadge = isEdit
    ? pending.includes('countries') &&
      countriesTicked({ gb: gbValue, it: itValue, fr: frValue }) < MIN_COUNTRIES
    : previewKeys.includes('countries');
  const markBadge = (shown: boolean, id: string) =>
    shown ? (
      <PendingDataBadge id={id} preview={!isEdit} className="ml-1.5 align-middle" />
    ) : undefined;
  const gpsZodError = errs.gpsDeviceNumber;
  const gpsZodMessage = gpsZodError
    ? gpsZodError.type === 'custom'
      ? tGpsForm('numberPlaceholder', { value: GPS_DEVICE_PLACEHOLDER })
      : gpsZodError.type === 'too_big'
        ? tGpsForm('numberTooLong', { max: GPS_DEVICE_NUMBER_MAX })
        : gpsZodError.message
    : undefined;
  const gpsInvalid = Boolean(gpsZodMessage) || gpsAssessment.conflict !== null || gpsRace;
  const gpsDescribedBy = [
    gpsInvalid ? 'vehicle-gpsDeviceNumber-error' : null,
    'vehicle-gpsDeviceNumber-status',
  ]
    .filter(Boolean)
    .join(' ');
  const fuelCardOn = form.watch('fuelCard') === true;
  const agreementOn = form.watch('agreement') === true;
  const wasteOn = form.watch('wasteAllowed') === true;
  const adrOn = form.watch('adr') === true;
  const activeOn = form.watch('active') === true;

  // Clear checkbox-gated multi-selects when their flag turns off so an orphan
  // value never leaks into the payload / trips the refine.
  useEffect(() => {
    if (!wasteOn) form.setValue('wasteCountries', []);
  }, [wasteOn, form]);
  useEffect(() => {
    if (!adrOn) form.setValue('adrClasses', []);
  }, [adrOn, form]);

  // Fuel-card live status (§13.2.3) — blocked until agreement=true AND ≥1
  // porozumienie scan (existing or new).
  const agreementScanPresent = bucketHasFiles(fileBuckets.agreement);
  const fuelCardActive = agreementOn && agreementScanPresent;

  // HARD server rule: fuelCard=true ⇒ agreement=true (422 «Karta paliwowa
  // wymaga zaznaczenia porozumienia», mirrored in the shared Zod refine, which
  // the zodResolver surfaces on the `fuelCard` field). UX enforcement on top:
  // when porozumienie is off the checkbox is disabled so a valid form can't tick
  // it. But we NEVER silently clear an already-on fuelCard when the operator
  // turns porozumienie off — we keep the section visible + show a blocking hint
  // so they know why Zapisz will fail (their data stays intact).
  //
  // NOTE: this HARD gate keys off the porozumienie FLAG (`agreement`); it is
  // distinct from the SOFT `fuelCardActive` badge below, which additionally
  // requires the porozumienie SCAN. When the flag is off we show the hard-gate
  // hint; the RevealInset (and its soft badge) don't render because the checkbox
  // can't be ticked in that state — so the two hints never visually duplicate.
  const fuelCardAgreementConflict = fuelCardOn && !agreementOn;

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

  // docs/41 stage 5a — the code («PL», «DE») is searched too (a hidden keyword).
  const wasteOptions = useMemo(
    () =>
      WasteCountrySchema.options.map((c) => {
        const label = t(`wasteCountryOptions.${c}`);
        return { value: c, label, keywords: countryCodeKeywords(c, label) };
      }),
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
              ? tWizard('wizard.header.title', { n: wizardCurrentStep ?? 2 })
              : isEdit
                ? t('editVehicle')
                : isLocked
                  ? t('newVehicleForCarrier', { carrier: lockedCarrier?.name ?? '' })
                  : t('newVehicle')}
          </FormDialogTitle>
          <FormDialogDescription>
            {isEdit && vehicle ? (
              <VehicleLabel
                layout="inline"
                plateNumber={vehicle.plateNumber}
                sideNumber={vehicle.sideNumber}
              />
            ) : null}
          </FormDialogDescription>
          {isWizard && (
            <WizardStepper
              currentStep={wizardCurrentStep ?? 2}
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
          {fill.notice && <DataFillModeNotice variant={fill.notice} entity="vehicle" />}
          {isWizard && wizardEntityAlreadyExists && (
            <EntityAlreadyExistsNotice
              message={tWizard('wizard.entityAlreadyExists.vehicle')}
              dismissLabel={tCommon('clear')}
            />
          )}
          <div className="space-y-6">
            {/* ── Dane podstawowe ── */}
            <FormSection title={t('sections.basic')}>
              {carrierField !== 'none' && (
                <FormField
                  label={t('fields.carrier')}
                  required
                  error={errs.carrierId?.message}
                  errorId="vehicle-carrierId-error"
                  htmlFor="vehicle-carrierId"
                  className="md:col-span-2"
                >
                  {carrierField === 'readonly' ? (
                    <Input
                      id="vehicle-carrierId"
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
                          id="vehicle-carrierId"
                          value={field.value ?? ''}
                          onChange={field.onChange}
                          onBlur={field.onBlur}
                          invalid={Boolean(errs.carrierId)}
                          describedBy={errs.carrierId?.message ? 'vehicle-carrierId-error' : undefined}
                        />
                      )}
                    />
                  )}
                </FormField>
              )}
              <FormGrid cols={2}>
                <FormField
                  label={t('fields.plateNumber')}
                  required
                  error={errs.plateNumber?.message}
                  htmlFor="vehicle-plateNumber"
                >
                  <Input id="vehicle-plateNumber" {...form.register('plateNumber')} />
                </FormField>
                <FormField
                  label={t('fields.sideNumber')}
                  error={errs.sideNumber?.message}
                  htmlFor="vehicle-sideNumber"
                >
                  <Input id="vehicle-sideNumber" {...form.register('sideNumber')} />
                </FormField>
                <FormField
                  label={t('fields.type')}
                  required={req('type')}
                  error={errs.type?.message}
                  errorId="vehicle-type-error"
                  htmlFor="vehicle-type"
                  labelAdornment={markBadge(typePending, 'vehicle-type-pending')}
                  pendingAnchor={anchorFor('type')}
                >
                  {/* docs/41 stage 5a — §19.10.2 «Wybierz…» is the empty trigger
                      (never a row); three types, no search row (SS1). */}
                  <Controller
                    control={form.control}
                    name="type"
                    render={({ field }) => (
                      <SearchSelect
                        ref={field.ref}
                        id="vehicle-type"
                        value={field.value ?? ''}
                        onChange={field.onChange}
                        onBlur={field.onBlur}
                        options={VEHICLE_TYPE_OPTIONS}
                        placeholder={t('fields.choosePlaceholder')}
                        invalid={Boolean(errs.type)}
                        describedBy={joinDescribedBy(
                          errs.type?.message ? 'vehicle-type-error' : undefined,
                          typePending ? 'vehicle-type-pending' : undefined,
                        )}
                      />
                    )}
                  />
                </FormField>
                {/* EURO — static badge; the single-value select was removed. */}
                <FormItem>
                  <FormLabel>{t('fields.euro')}</FormLabel>
                  <div>
                    <Badge variant="muted">{t('euroBadge')}</Badge>
                  </div>
                </FormItem>
              </FormGrid>
              {/* «Planista» + «Zespół» in their own grid row, so the ONE
                  form-wide warning (§7.9.22 A) sits right under the pair at
                  full width without an empty grid row while it is silent. */}
              <div>
                <FormGrid cols={2}>
                  {plannerMode === 'locked' ? (
                    // §17.2.2 (A5) — locked for everyone; request / pending below.
                    vehicle ? (
                      <VehiclePlannerLockedField
                        vehicle={vehicle}
                        label={t('fields.planner')}
                        open={open}
                        onRequest={() => setRequestOpen(true)}
                        onUnassign={
                          shownPlanner
                            ? () =>
                                setUnassignPlanner({
                                  id: shownPlanner.id,
                                  name: shownPlanner.name,
                                  login: shownPlanner.login,
                                })
                            : undefined
                        }
                      />
                    ) : null
                  ) : (
                    // §17.2.1 / §7.9.22 A — create (every mode): an answer is
                    // required, «Bez planisty» is one; A6: the first planista
                    // of a vehicle without one. Sticky either way.
                    <VehiclePlannerField
                      mode={plannerMode}
                      label={t('fields.planner')}
                      planners={planisciQ.data}
                      plannersFailed={planisciQ.isError}
                      onRetryPlanners={() => void planisciQ.refetch()}
                      // W7 — no `*` in the data-fill mode («Wybierz…» = «Bez planisty»).
                      required={plannerMode === 'choose' && !fillMode}
                      error={errs.plannerId ? t('fields.plannerChoiceRequired') : undefined}
                      describedBy={assignmentDescribedBy}
                      control={form.control}
                      // §7.9.20 A — another planista, another team face: Z2
                      // takes his team, anything else starts the pick over.
                      // Only on a pick (docs/14 §26 SS2), never on a key.
                      onPlannerChange={(plannerValue) => {
                        form.setValue(
                          'dispatchTeamId',
                          teamValueAfterPlannerChange({
                            mode: isEdit ? 'edit' : 'create',
                            plannerValue,
                            teamField: teamFieldForForm(plannerValue),
                            vehicleTeamId: vehicle?.dispatchTeamId ?? null,
                          }),
                        );
                        form.clearErrors('dispatchTeamId');
                      }}
                    />
                  )}
                  {/* §7.9.20 A — Z1–Z4: the team follows the planista's active team. */}
                  <VehicleTeamField
                    field={teamField}
                    label={t('fields.dispatchTeam')}
                    teams={teamsQ.data}
                    selectedTeamId={dispatchTeamId}
                    control={form.control}
                    // W7 — no `*` in the data-fill mode («Wybierz…» = «Bez zespołu»).
                    required={!fillMode}
                    describedBy={assignmentDescribedBy}
                    error={
                      vehicleTeamFieldLocked(teamField) || !errs.dispatchTeamId
                        ? undefined
                        : t('fields.teamChoiceRequired')
                    }
                  />
                </FormGrid>
                <FieldWarning
                  id={VEHICLE_ASSIGNMENT_WARNING_ID}
                  message={assignmentWarning ? t('unassigned.warning') : null}
                  // «…później w edycji ciągnika» only on create — in the edit
                  // form the user already is there (docs/14 §7.9.22 A).
                  hint={assignmentWarning && !isEdit ? t('unassigned.warningHint') : null}
                />
              </div>
              <FormGrid cols={2}>
                <FormField
                  label={t('fields.notes')}
                  error={errs.notes?.message}
                  htmlFor="vehicle-notes"
                  className="md:col-span-2"
                >
                  <Textarea id="vehicle-notes" rows={3} {...form.register('notes')} />
                </FormField>
              </FormGrid>
              {/* §19.10.2 — Tak / Nie (a checkbox cannot say «not answered»):
                  create starts on «Nie» (in the data-fill mode on neither,
                  §19.12.3), edit on the stored answer, a mark on neither. */}
              <FormItem pendingAnchor={anchorFor('certificateL')}>
                <div>
                  <FormLabel
                    id="vehicle-certL-label"
                    required={req('certificateL')}
                    className="inline"
                  >
                    {t('fields.certificateL')}
                  </FormLabel>
                  {markBadge(certificateLPending, 'vehicle-certL-pending')}
                </div>
                <Controller
                  control={form.control}
                  name="certificateL"
                  render={({ field }) => (
                    <YesNoRadioGroup
                      ref={field.ref}
                      name="vehicle-certificateL"
                      labelledBy="vehicle-certL-label"
                      describedBy={certificateLPending ? 'vehicle-certL-pending' : undefined}
                      value={typeof field.value === 'boolean' ? field.value : undefined}
                      onChange={field.onChange}
                      onBlur={field.onBlur}
                      yesLabel={tCommon('yes')}
                      noLabel={tCommon('no')}
                      invalid={Boolean(errs.certificateL)}
                    />
                  )}
                />
                {errs.certificateL?.message && (
                  <FormMessage>{errs.certificateL.message}</FormMessage>
                )}
              </FormItem>
            </FormSection>

            {/* ── Kraje specjalne — min. 2 z 3 ── (§19.12.4 — the `countries`
                mark: the badge in the hint line, the group is its jump anchor,
                «GB» its focus target; the edit skips «min. 2 z 3» while it
                stands, a create in the data-fill mode always) */}
            <FormSection title={t('sections.specialCountries')}>
              <FormItem pendingAnchor={anchorFor('countries')} className="gap-4">
                <p className="flex flex-wrap items-center gap-x-2 text-xs text-text-sub">
                  <span>{t('sections.specialCountriesHint')}</span>
                  {countriesBadge ? (
                    <PendingDataBadge id="vehicle-countries-pending" preview={!isEdit} />
                  ) : null}
                </p>
                <FormGrid cols={3}>
                  {(['gb', 'it', 'fr'] as const).map((key) => (
                    <label key={key} className="flex flex-col gap-0.5 text-sm text-text">
                      <span className="flex items-center gap-2">
                        <Checkbox
                          id={`vehicle-${key}`}
                          data-jump-target={key === 'gb' ? '' : undefined}
                          aria-describedby={countriesBadge ? 'vehicle-countries-pending' : undefined}
                          {...form.register(key)}
                        />
                        {t(`fields.${key}`)}
                      </span>
                      <span className="text-xs text-text-sub">
                        {t(`sections.${key}Hint`)}
                      </span>
                    </label>
                  ))}
                </FormGrid>
                {errs.gb?.message && <FormMessage>{errs.gb.message}</FormMessage>}
              </FormItem>
            </FormSection>

            {/* ── Stawki ── (§19.10 — a marked rate opens blank with the badge;
                `0` is an answer and clears the mark, decision 15) */}
            <FormSection title={t('sections.rates')}>
              <FormGrid cols={4}>
                {RATE_KEYS.map((key) => {
                  const ratePending = isEdit
                    ? pendingBadgeShown(pending, key, form.watch(key))
                    : previewKeys.includes(key);
                  const badgeId = `vehicle-${key}-pending`;
                  return (
                    <FormField
                      key={key}
                      label={t(`fields.${key}`)}
                      required={req(key)}
                      error={errs[key]?.message}
                      htmlFor={`vehicle-${key}`}
                      labelAdornment={markBadge(ratePending, badgeId)}
                      pendingAnchor={anchorFor(key)}
                    >
                      <Input
                        id={`vehicle-${key}`}
                        type="number"
                        step="0.01"
                        min={0}
                        aria-describedby={ratePending ? badgeId : undefined}
                        {...form.register(key, {
                          setValueAs: (v) =>
                            v === '' || v === null ? undefined : Number(v),
                        })}
                      />
                    </FormField>
                  );
                })}
              </FormGrid>
              {/* ONE flag for all four rates (2026-11-05) — not per rate. */}
              <label className="flex flex-col gap-0.5 text-sm text-text">
                <span className="flex items-center gap-2">
                  <Checkbox
                    id="vehicle-ratesPlusTolls"
                    {...form.register('ratesPlusTolls')}
                  />
                  {t('fields.ratesPlusTolls')}
                </span>
                <span className="text-xs text-text-sub">
                  {t('sections.ratesPlusTollsHint')}
                </span>
              </label>
            </FormSection>

            {/* ── GPS ── (§20.9.3 — device combobox, status line, conflicts) */}
            <FormSection title={t('sections.gps')}>
              <FormItem>
                <FormLabel htmlFor="vehicle-gpsDeviceNumber">
                  {t('fields.gpsDevice')}
                </FormLabel>
                {canReadGps ? (
                  <Controller
                    control={form.control}
                    name="gpsDeviceNumber"
                    render={({ field }) => (
                      <GpsDeviceCombobox
                        ref={field.ref}
                        id="vehicle-gpsDeviceNumber"
                        value={field.value ?? ''}
                        onChange={(next) => {
                          field.onChange(next);
                          clearGpsServerState();
                        }}
                        onBlur={field.onBlur}
                        current={currentDevice}
                        vehicleId={vehicle?.id ?? null}
                        label={t('fields.gpsDevice')}
                        invalid={gpsInvalid}
                        describedBy={gpsDescribedBy}
                      />
                    )}
                  />
                ) : (
                  <Input
                    id="vehicle-gpsDeviceNumber"
                    className="font-mono"
                    maxLength={GPS_DEVICE_NUMBER_MAX}
                    autoComplete="off"
                    aria-invalid={gpsInvalid || undefined}
                    aria-describedby={gpsDescribedBy}
                    {...form.register('gpsDeviceNumber', {
                      onChange: clearGpsServerState,
                    })}
                  />
                )}
                {gpsZodMessage ? (
                  <p
                    id="vehicle-gpsDeviceNumber-error"
                    role="alert"
                    className="text-sm text-danger"
                  >
                    {gpsZodMessage}
                  </p>
                ) : (
                  <GpsDeviceFieldStatus
                    assessment={gpsAssessment}
                    number={gpsNumber}
                    canOpenRegistry={canReadGps}
                    race={gpsRace}
                    statusId="vehicle-gpsDeviceNumber-status"
                    errorId="vehicle-gpsDeviceNumber-error"
                  />
                )}
              </FormItem>
              {gpsFilled && (
                <RevealInset>
                  <FileWithExpiry
                    id="vehicle-gps"
                    fileLabel={tFile('fields.gps')}
                    fileRequired={gpsScan.required}
                    // §19.12.4 — `gpsAgreementScan`: the slot is its anchor; the
                    // badge (solid in the edit, preview in a fill-mode create)
                    // replaces the soft «Brak zatwierdzonej umowy» line (D10).
                    pendingAnchor={anchorFor('gpsAgreementScan')}
                    fileLabelAdornment={markBadge(gpsScanBadge, 'vehicle-gps-pending')}
                    fileDescribedBy={gpsScanBadge ? 'vehicle-gps-pending' : undefined}
                    rule={VEHICLE_DOCUMENT_RULE}
                    files={fileBuckets.gps}
                    onFilesChange={(items) => setBucket('gps', items)}
                    fileLabels={fileLabels}
                    fileInvalid={fileFieldErrors.gps}
                    fileError={fileFieldErrors.gps ? tFile('required.gps') : undefined}
                    {...NO_DATE}
                    keepExisting={!canRemoveExisting}
                  />
                  {/* §19.10.5 — unchanged device, no approved umowa: advice, not a block. */}
                  {gpsScan.hint && (
                    <p className="flex items-center gap-1.5 text-xs text-warning-dark dark:text-warning">
                      <AlertTriangle size={14} aria-hidden />
                      {t('gpsAgreement.missingHint')}
                    </p>
                  )}
                </RevealInset>
              )}
            </FormSection>

            {/* ── Porozumienie ── (soft: no scan → amber warning, never blocks).
                Above «Karta paliwowa»: the fuel-card checkbox is disabled until
                this one is ticked, so the operator meets them in that order. */}
            <FormSection title={t('sections.agreement')}>
              <label className="flex items-center gap-2 text-sm text-text">
                <Checkbox {...form.register('agreement')} />
                {t('fields.agreement')}
              </label>
              {agreementOn && (
                <RevealInset>
                  <FileWithExpiry
                    id="vehicle-agreement"
                    fileLabel={tFile('fields.agreement')}
                    rule={VEHICLE_DOCUMENT_RULE}
                    files={fileBuckets.agreement}
                    onFilesChange={(items) => setBucket('agreement', items)}
                    fileLabels={fileLabels}
                    {...NO_DATE}
                    keepExisting={!canRemoveExisting}
                  />
                  {!agreementScanPresent && (
                    <p className="flex items-center gap-1.5 text-xs text-warning-dark dark:text-warning">
                      <AlertTriangle size={14} aria-hidden />
                      {t('agreementScanMissing')}
                    </p>
                  )}
                </RevealInset>
              )}
            </FormSection>

            {/* ── Karta paliwowa ── (HARD: fuelCard ⇒ porozumienie, §13.9) */}
            <FormSection title={t('sections.fuelCard')}>
              <label
                className={`flex items-center gap-2 text-sm ${
                  !agreementOn ? 'text-text-sub' : 'text-text'
                }`}
              >
                <Checkbox
                  {...form.register('fuelCard')}
                  disabled={!agreementOn}
                  aria-describedby={
                    !agreementOn ? 'vehicle-fuelCard-agreement-hint' : undefined
                  }
                />
                {t('fields.fuelCard')}
              </label>
              {!agreementOn && (
                <p
                  id="vehicle-fuelCard-agreement-hint"
                  className={`flex items-center gap-1.5 text-xs ${
                    fuelCardAgreementConflict
                      ? 'text-danger'
                      : 'text-text-sub'
                  }`}
                  role={fuelCardAgreementConflict ? 'alert' : undefined}
                >
                  <AlertTriangle size={14} aria-hidden />
                  {t('fuelCardAgreementRequired')}
                </p>
              )}
              {fuelCardOn && (
                <RevealInset>
                  <FormGrid cols={2}>
                    <FormField
                      label={t('fields.fuelCardNumber')}
                      required
                      error={errs.fuelCardNumber?.message}
                      htmlFor="vehicle-fuelCardNumber"
                    >
                      <Input
                        id="vehicle-fuelCardNumber"
                        inputMode="numeric"
                        maxLength={16}
                        {...form.register('fuelCardNumber')}
                      />
                    </FormField>
                    <FormField
                      label={t('fields.fuelCardExpiry')}
                      required
                      error={errs.fuelCardExpiry?.message}
                      htmlFor="vehicle-fuelCardExpiry"
                    >
                      <Input
                        id="vehicle-fuelCardExpiry"
                        type="date"
                        {...form.register('fuelCardExpiry')}
                      />
                    </FormField>
                    <FormField
                      label={t('fields.fuelCardPin')}
                      required
                      error={errs.fuelCardPin?.message}
                      htmlFor="vehicle-fuelCardPin"
                    >
                      <Input
                        id="vehicle-fuelCardPin"
                        inputMode="numeric"
                        maxLength={6}
                        {...form.register('fuelCardPin')}
                      />
                    </FormField>
                    <FormItem>
                      <FormLabel>{t('fuelCardStatus.label')}</FormLabel>
                      <div className="flex flex-col gap-1">
                        {fuelCardActive ? (
                          <Badge variant="success">
                            {t('fuelCardStatus.active')}
                          </Badge>
                        ) : (
                          <Badge variant="danger">
                            {t('fuelCardStatus.blocked')}
                          </Badge>
                        )}
                        {!fuelCardActive && (
                          <span className="text-xs text-text-sub">
                            {t('fuelCardStatus.blockedReason')}
                          </span>
                        )}
                      </div>
                    </FormItem>
                  </FormGrid>
                </RevealInset>
              )}
            </FormSection>

            {/* ── Odpady — min. 1 kraj ── */}
            <FormSection title={t('sections.waste')}>
              <label className="flex items-center gap-2 text-sm text-text">
                <Checkbox {...form.register('wasteAllowed')} />
                {t('fields.wasteAllowed')}
              </label>
              {wasteOn && (
                <RevealInset>
                  <FormItem>
                    <FormLabel htmlFor="vehicle-wasteCountries" required>
                      {t('fields.wasteCountries')}
                    </FormLabel>
                    <Controller
                      control={form.control}
                      name="wasteCountries"
                      render={({ field }) => (
                        <MultiSelect
                          id="vehicle-wasteCountries"
                          options={wasteOptions}
                          value={field.value ?? []}
                          onChange={field.onChange}
                          onBlur={field.onBlur}
                          sort={false}
                          placeholder={tMulti('wastePlaceholder')}
                          searchPlaceholder={tMulti('searchPlaceholder')}
                          emptyText={tMulti('noResults')}
                          removeAriaLabel={(l) => tMulti('removeAria', { name: l })}
                        />
                      )}
                    />
                    {errs.wasteCountries?.message && (
                      <FormMessage>{errs.wasteCountries.message}</FormMessage>
                    )}
                  </FormItem>
                </RevealInset>
              )}
            </FormSection>

            {/* ── ADR — min. 1 klasa ── */}
            <FormSection title={t('sections.adr')}>
              <label className="flex items-center gap-2 text-sm text-text">
                <Checkbox {...form.register('adr')} />
                {t('fields.adr')}
              </label>
              {adrOn && (
                <RevealInset>
                  <FormItem>
                    <FormLabel htmlFor="vehicle-adrClasses" required>
                      {t('fields.adrClasses')}
                    </FormLabel>
                    <Controller
                      control={form.control}
                      name="adrClasses"
                      render={({ field }) => (
                        <MultiSelect
                          id="vehicle-adrClasses"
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
                </RevealInset>
              )}
            </FormSection>

            {/* ── Aktywny — distinguished status row, body bottom (§13.2.4) ── */}
            <ActiveStatusRow
              label={t('fields.active')}
              consequence={tWizard('formActive.vehicleConsequence')}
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
            fillMode && <DataFillModeSummary entity="vehicle" keys={previewVehicleKeys} />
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
                    setFileBuckets(EMPTY_BUCKETS);
                    setAttachmentError(null);
                    setFileFieldErrors({});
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

      {/* §17.2.2 E1 / E2 — stacked OVER the open form (which keeps its unsaved
          edits). A sibling of the <form>, not a child, so its submit can never
          bubble (through the React portal tree) into the vehicle form; it
          portals to <body> itself. Escape closes only this dialog. Only for a
          vehicle WITH a planista (A5) — without one there is nothing to
          transfer (A6 assigns directly). */}
      {plannerMode === 'locked' && vehicle ? (
        <PlannerTransferRequestDialog
          open={open && requestOpen}
          onOpenChange={setRequestOpen}
          fromForm
          vehicle={{
            id: vehicle.id,
            plateNumber: vehicle.plateNumber,
            sideNumber: vehicle.sideNumber,
            carrierName: vehicle.carrier ? personName(vehicle.carrier) : null,
            plannerName: personName(vehicle.planner),
          }}
        />
      ) : null}

      {/* §7.9.23 A, point 1 — «Zdejmij planistę», stacked over the form like
          the request above (a sibling of the <form>). Not bound to A5: after
          a re-read the cell may already be A6 while this dialog still shows
          its 409 alert. */}
      {isEdit && vehicle ? (
        <UnassignPlannerDialog
          open={open && unassignPlanner !== null}
          onOpenChange={(next) => {
            if (!next) setUnassignPlanner(null);
          }}
          fromForm
          vehicle={{
            id: vehicle.id,
            plateNumber: vehicle.plateNumber,
            sideNumber: vehicle.sideNumber,
            dispatchTeam: vehicle.dispatchTeam,
          }}
          planner={unassignPlanner}
          onUnassigned={() =>
            void reloadVehicle(vehicle.id, { invalidate: false, focusPlanner: true })
          }
          onStale={() => void reloadVehicle(vehicle.id)}
        />
      ) : null}
    </FormDialog>
  );
}

/** Create-mode defaults. «Planista» / «Zespół» start on the «Wybierz…»
 *  placeholder (`''`) — an answer is required (§7.9.22 A); the edit seeds the
 *  pair with `vehicleAssignmentEditSeed`. «Certyfikat L» starts on «Nie» —
 *  except in the data-fill mode, where it starts WITHOUT an answer (`null`,
 *  §19.12.3: a pre-selected «Nie» would answer it and leave no mark). */
function getDefaults(fillMode = false): FormValues {
  return {
    carrierId: '' as unknown as string,
    plateNumber: '',
    active: true,
    plannerId: '',
    dispatchTeamId: '',
    notes: '',
    certificateL: fillMode ? (null as unknown as boolean) : false,
    // EURO is fixed to VI (static badge — no field); default it so the strict
    // schema is satisfied without an input.
    euro: 'VI',
    fuelCard: false,
    fuelCardNumber: '',
    fuelCardExpiry: '',
    fuelCardPin: '',
    type: '' as unknown as 'MEGA' | 'STD' | 'COIL',
    gb: false,
    it: false,
    fr: false,
    agreement: false,
    rateDe: undefined as unknown as number,
    rateUe: undefined as unknown as number,
    rateExport: undefined as unknown as number,
    rateImport: undefined as unknown as number,
    ratesPlusTolls: false,
    wasteAllowed: false,
    wasteCountries: [],
    adr: false,
    adrClasses: [],
    gpsDeviceNumber: '',
    sideNumber: '',
  };
}

// ─── Attachment helpers ──────────────────────────────────

function attachmentsToBuckets(attachments: VehicleAttachmentDto[]): FileBuckets {
  const buckets: FileBuckets = {
    gps: [],
    agreement: [],
  };
  for (const att of attachments) {
    const item: FileUploadItem = {
      kind: 'existing',
      id: att.id,
      fileName: att.fileName,
      size: att.size,
      mimeType: att.mimeType,
    };
    if (att.category === 'gps') buckets.gps.push(item);
    else if (att.category === 'agreement') buckets.agreement.push(item);
  }
  return buckets;
}

function collectNewFiles(buckets: FileBuckets): VehicleAttachmentUploads {
  return {
    gps: pickNewFiles(buckets.gps),
    agreement: pickNewFiles(buckets.agreement),
  };
}

/** ≥1 existing (non-removed) OR newly-added valid file in the bucket. */
const bucketHasFiles = hasAnyFile;

// The required-attachment rule (umowa GPS) lives in `gpsScanState`
// (`lib/vehicles/vehicleGpsScan.ts`, §19.10.5). Porozumienie (agreement) is
// SOFT — never required. Neither file carries a date (rule `none`).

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
