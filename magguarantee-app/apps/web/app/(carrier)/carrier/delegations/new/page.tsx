'use client';

// Phase 3 — new delegation form. Carrier picks vehicle / driver / trailer /
// departure / planned-return (all required since the
// `phase3_delegation_required_fields_and_date_only` migration).
//
// Highlights vs. the earlier draft:
// - Country pickers are `<CountrySelect>` (EU-27 enum) instead of free-text
//   inputs — keeps client + server enums in lockstep.
// - Postal codes use `<MaskedPostalInput>`, masked per-country per
//   `EU_POSTAL_CODES`. When the country changes we clear the postal — the
//   previous-country format is almost never valid for the new one.
// - `plannedReturnAt` is `type="date"` (the DB column is `@db.Date`).
// - Empty-string defaults keep RHF inputs controlled; Zod rejects them at
//   submit so the user sees inline validation errors.
// - `?vehicleId=<id>` (the dashboard «Zgłoś wyjazd» deep link from
//   <GuaranteeStatusRow>) preselects the tractor once — see the preselect
//   effect below.
//
// docs/14 §22.4 (docs/33 §4.5 / §4.6, stage 5a) — two NON-blocking warnings:
// under «Data i godzina wyjazdu» when the chosen moment is closer than
// `minNoticeHours` (eligibility, default 48 — re-checked as the field changes,
// every minute and before submit), and under «Ciągnik» when the tractor has no
// registry GPS device (`/fleet/my` → `gpsDevice: null`). Both may show at once.
// The server decides the outcome: a created wyjazd with `lateNotice: true`
// gets the amber «bez gwarancji» toast instead of the plain success one. A 409
// (the tractor already has an active wyjazd) is a real refusal → an error on
// «Ciągnik» with a link to the trip list.
//
// docs/14 §7.9.22 C (stage A, 2026-11-13) — a tractor that «czeka na
// przypisanie» (`/fleet/my` → `awaitingAssignment`: no planista or no team at
// myfloat, which of the two is never shown here) cannot get a wyjazd:
//   - it is listed LAST in «Ciągnik» as a disabled row, «czeka na przypisanie»
//     its second line, with a hint under the field (`carrierVehiclePicker`);
//   - a `?vehicleId=` deep link to it is not preselected — a neutral note
//     names it until another tractor is picked; a draft holding it is cleared;
//   - EVERY tractor awaiting → a block screen instead of the form (after the
//     carrier-readiness block, which wins);
//   - the api's 422 `VEHICLE_AWAITING_ASSIGNMENT` (assignment taken away
//     meanwhile / an old tab) → the neutral text on «Ciągnik», the fleet is
//     re-read so the option turns disabled.
// The fleet is awaited (skeleton) before the form renders, so the block screen
// never flashes the form first.
//
// docs/14 §19.13.2 (docs/37 §5.2 decisions 7, 12 — 2026-11-20) — a «Do
// uzupełnienia» mark blocks only ITS record: a tractor, trailer or driver with
// `departureBlocked` (`/fleet/my`) «czeka na uzupełnienie danych w myfloat».
// The frame above now covers all THREE pickers (`carrierRecordPicker`):
//   - such records go last, disabled, «czeka na uzupełnienie danych w
//     myfloat» their second line (it wins the slot over «czeka na
//     przypisanie», BR1), a hint under the field per reason shown;
//   - `?vehicleId=` / a draft never pick one; the deep-link note gets
//     `FileClock` for it;
//   - a picked record that became unavailable (a re-read of `/fleet/my`)
//     errors on its field at once, keeps its value, and «Zgłoś» sends nothing
//     while it is picked (BR5);
//   - 422 `DELEGATION_RECORD_UNAVAILABLE` → the error on every field of
//     `extensions.kinds`, focus on the first in form order, the fleet re-read,
//     no toast (BR6); without usable `kinds` → the fleet re-read + the
//     readiness toast;
//   - a kind (≥ 1 record) with nothing to pick → «Nie można teraz zgłosić
//     wyjazdu» naming the kinds (BR3, BR4), unless only tractors are missing
//     and all of them merely await assignment (the screen above). Priority:
//     `CARRIER_NOT_READY` > «Ciągniki czekają…» > «Nie można teraz…» > form
//     (`delegationFormScreen`).
// Which data is missing is never named (docs/36 decision 11).
//
// docs/42 stage 7 (docs/14 §27.13): the three block screens (readiness,
// «Ciągniki czekają…», «Nie można teraz…») end with «Skontaktuj się z
// opiekunem» — <ContactOpiekunLink> (the carrier's real opiekun) is their own
// line above «Wróć do listy»; nothing without an opiekun. The field hints
// under the pickers keep their text only (§27.13 exclusion).
//
// docs/41 stage 5b (docs/14 §26.7) — «Ciągnik», «Kierowca» and «Naczepa» are
// `<SearchSelect>`s through a `Controller`, no longer native selects: the
// labels from `lib/search/options/` (the tractor `<VehicleLabel inline>`,
// found by the plate and the side number without spaces; the trailer «{plate}
// ({typ})»; the driver by name and phone digits), an unavailable record a
// DISABLED row still reachable by the arrows, its reason the second line
// (without the label — SS5). Every side effect of a pick (the deep-link note
// goes, the «cannot go» error goes) fires on a pick only (SS2). Required — no
// «—» row; «Wybierz…» is the empty trigger.

import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Clock, FileClock, ShieldAlert } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { use, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Controller, useForm, useWatch, type Resolver } from 'react-hook-form';
import { toast } from 'sonner';
import {
  CARRIER_NOT_READY_CODE,
  DELEGATION_TIME_RULES_DEFAULTS,
  DEPARTURE_IN_PAST_CODE,
  DEPARTURE_PAST_GRACE_MS,
  SubmitDelegationSchema,
  formatVehicleLabel,
  type EuVatCountryCode,
  type SubmitDelegationDto,
} from '@magguarantee/shared';

import { ApiResponseError } from '@/lib/api/client';
import { CarrierPage } from '@/components/carrier/CarrierPage';
import { ContactOpiekunLink } from '@/components/carrier/ContactOpiekunLink';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input } from '@/components/ui/Input';
import { SearchSelect, type SearchSelectOption } from '@/components/ui/SearchSelect';
import { Skeleton } from '@/components/ui/Skeleton';
import { Textarea } from '@/components/ui/Textarea';
import { CountrySelect } from '@/components/forms/CountrySelect';
import { FieldWarning } from '@/components/forms/FieldWarning';
import {
  FormDescription,
  FormField,
  FormGrid,
  FormMessage,
  FormSection,
} from '@/components/forms/Form';
import { MaskedPostalInput } from '@/components/forms/MaskedPostalInput';
import { VehicleLabel } from '@/components/vehicles/VehicleLabel';
import {
  delegationRecordUnavailableKinds,
  isDelegationRecordUnavailableError,
  isVehicleAwaitingAssignmentError,
} from '@/lib/api/problemCode';
import {
  RECORD_FIELD,
  carrierRecordPicker,
  delegationFormScreen,
  firstKindInFormOrder,
  isUnavailableRecordId,
  unavailableDeepLinkVehicle,
  unavailableSelections,
  type DelegationRecordField,
  type PickerUnavailableReason,
  type UnavailableSelection,
} from '@/lib/delegations/carrierVehiclePicker';
import {
  fleetVehicleLacksGps,
  isDepartureLateNotice,
} from '@/lib/delegations/departureWarnings';
import { pickPreselectedVehicleId } from '@/lib/delegations/preselectVehicle';
import { joinDescribedBy } from '@/lib/forms/describedBy';
import { onInvalidToast } from '@/lib/forms/onInvalidToast';
import {
  useDelegationEligibility,
  useSubmitDelegation,
} from '@/lib/hooks/useDelegations';
import { useFormDraft } from '@/lib/hooks/useFormDraft';
import { MY_FLEET_KEY, useMyFleet } from '@/lib/hooks/useMyFleet';
import { driverOption } from '@/lib/search/options/driverOption';
import { trailerOption, vehicleOption } from '@/lib/search/options/vehicleOption';

/**
 * Narrows an unknown mutation error to the carrier-readiness 422. The API
 * returns RFC-7807 with `extensions.code === CARRIER_NOT_READY_CODE`; the
 * client puts the whole decoded envelope on `err.data`, so the code lives at
 * `err.data.extensions.code`.
 */
function isCarrierNotReady(err: unknown): boolean {
  if (!(err instanceof ApiResponseError) || err.status !== 422) return false;
  const extensions = (err.data as { extensions?: unknown } | undefined)
    ?.extensions;
  if (!extensions || typeof extensions !== 'object') return false;
  return (
    (extensions as { code?: unknown }).code === CARRIER_NOT_READY_CODE
  );
}

/**
 * Narrows an unknown mutation error to the past-departure 422 backstop. Same
 * envelope shape as {@link isCarrierNotReady}, matching on
 * `DEPARTURE_IN_PAST_CODE`. This is only the server-side safety net — the
 * primary block is the inline pre-submit check (skipped when bypassed). The two
 * flags (`NEXT_PUBLIC_ALLOW_PAST_DEPARTURE` vs the api `ALLOW_PAST_DEPARTURE`)
 * are independent, so a 422 can still arrive even with the web check disabled.
 */
function isDepartureInPast(err: unknown): boolean {
  if (!(err instanceof ApiResponseError) || err.status !== 422) return false;
  const extensions = (err.data as { extensions?: unknown } | undefined)
    ?.extensions;
  if (!extensions || typeof extensions !== 'object') return false;
  return (
    (extensions as { code?: unknown }).code === DEPARTURE_IN_PAST_CODE
  );
}

/**
 * docs/14 §22.4 — the ≤ 1-active-wyjazd rule: `POST /delegations` answers 409
 * (no code) when the tractor already has a `zgloszony` / `gotowy` / `w_trasie`
 * wyjazd. Shown as an error on «Ciągnik».
 */
function isActiveTripConflict(err: unknown): boolean {
  return err instanceof ApiResponseError && err.status === 409;
}

/** RHF error `type` of that 409 — the field renders it with a link. */
const ACTIVE_CONFLICT = 'activeConflict';

/** RHF error `type` of the 422 `VEHICLE_AWAITING_ASSIGNMENT` (§7.9.22 C). */
const AWAITING_ASSIGNMENT = 'awaitingAssignment';

/** RHF error `type` of a record that «czeka na uzupełnienie danych» (§19.13.2). */
const RECORD_UNAVAILABLE = 'recordUnavailable';

/** `aria-describedby` targets under «Ciągnik» (§7.9.22 C) — the note covers both reasons. */
const VEHICLE_AWAITING_HINT_ID = 'del-vehicleId-awaiting-hint';
const VEHICLE_AWAITING_NOTE_ID = 'del-vehicleId-awaiting-note';

/** `aria-describedby` target of the «czeka na uzupełnienie danych» hint under a field (§19.13.2). */
function unavailableHintId(field: DelegationRecordField): string {
  return `del-${field}-unavailable-hint`;
}

/**
 * Id of a picker's error line (`<FormField errorId>`, docs/14 §26.15 W15) —
 * first in the trigger's `aria-describedby` while there is an error. On
 * «Ciągnik» the 409 refusal line (with its link) carries the same id.
 */
function errorId(field: DelegationRecordField): string {
  return `del-${field}-error`;
}

/** Every field in the order it stands in the form — the first failing one gets focus. */
const FORM_FIELD_ORDER = [
  'vehicleId',
  'driverId',
  'trailerId',
  'departureAt',
  'departureCountry',
  'departurePostalCode',
  'plannedReturnAt',
  'returnCountry',
  'returnPostalCode',
  'comment',
] as const satisfies readonly (keyof FormValues)[];

/** Re-check of the 48 h warning while the form sits open (ms). */
const NOTICE_RECHECK_MS = 60_000;

/**
 * Build-time-baked bypass (same mechanism as `NEXT_PUBLIC_API_URL`). When
 * `true` the past-departure block is fully disabled in the UI: no `min` hint,
 * no pre-submit check. Independent from the api `ALLOW_PAST_DEPARTURE` flag —
 * both must agree for a full end-to-end bypass. Testing / e2e only.
 */
const ALLOW_PAST_DEPARTURE =
  process.env.NEXT_PUBLIC_ALLOW_PAST_DEPARTURE === 'true';

/**
 * Formats a `Date` as the local-time string `<input type="datetime-local">`
 * expects: `YYYY-MM-DDTHH:mm` — local, no seconds, no `Z`. Used to seed the
 * field `min` so the native picker can't offer past instants. Computed after
 * mount only (never on the server) to avoid an SSR/client hydration mismatch.
 */
function toDatetimeLocal(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}

const DRAFT_KEY = 'draft:carrier:newDelegation';

/**
 * Form-shape mirror of `SubmitDelegationDto` that uses empty strings (instead
 * of `undefined` / the enum literal) so every input is controlled from the
 * first render. Zod takes care of rejecting the empty values at submit time.
 */
type FormValues = {
  vehicleId: string;
  trailerId: string;
  driverId: string;
  departureAt: string;
  departureCountry: EuVatCountryCode | '';
  departurePostalCode: string;
  plannedReturnAt: string;
  returnCountry: EuVatCountryCode | '';
  returnPostalCode: string;
  comment: string | undefined;
};

const EMPTY_DEFAULTS: FormValues = {
  vehicleId: '',
  trailerId: '',
  driverId: '',
  departureAt: '',
  departureCountry: '',
  departurePostalCode: '',
  plannedReturnAt: '',
  returnCountry: '',
  returnPostalCode: '',
  comment: undefined,
};

interface NewDelegationPageProps {
  // Next 15: a page's `searchParams` is a Promise, unwrapped with `use()`.
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default function NewDelegationPage({
  searchParams,
}: NewDelegationPageProps) {
  const t = useTranslations('carrier.delegations');
  const tForm = useTranslations('carrier.delegations.form');
  const tBlocked = useTranslations('carrier.delegations.blocked');
  const tAwaiting = useTranslations('carrier.delegations.awaiting');
  const tUnavailable = useTranslations('carrier.delegations.unavailable');
  const tRecord = useTranslations('fleet.recordUnavailable');
  const tVehicles = useTranslations('vehicles');
  const tCommon = useTranslations('common');
  const tSearch = useTranslations('searchSelect');
  const locale = useLocale();
  const router = useRouter();
  const qc = useQueryClient();
  // §19.13.2 BR5 — the carrier has no live stream: a record marked while the
  // form is open shows up when he comes back to the tab.
  const fleetQ = useMyFleet({ refetchOnEveryFocus: true });
  const { vehicleId: vehicleIdParam } = use(searchParams);

  // Carrier-readiness gate. While loading we render the form skeleton; if the
  // carrier isn't ready we replace the form with a generic blocking state.
  const eligibilityQ = useDelegationEligibility();
  // Defense in depth: a 422 CARRIER_NOT_READY on submit (state changed since
  // page load) flips this latch, swapping the form for the same blocked view.
  const [blockedBySubmit, setBlockedBySubmit] = useState(false);
  const blocked = eligibilityQ.data?.canCreate === false || blockedBySubmit;

  // `min` for the departure picker. Left `undefined` on the server + first
  // client paint (so SSR and hydration agree — a `new Date()` baked inline
  // would differ between renders), then filled in post-mount. It's a soft UX
  // hint only; the hard blocks are the pre-submit check + the 422 backstop.
  const [departureMin, setDepartureMin] = useState<string | undefined>(
    undefined,
  );

  const form = useForm<FormValues>({
    // The resolver is typed against the strict DTO; cast lets us keep the
    // form-friendly `FormValues` (empty strings) at the RHF surface — Zod
    // converts them to validation errors instead.
    resolver: zodResolver(SubmitDelegationSchema) as unknown as Resolver<FormValues>,
    defaultValues: { ...EMPTY_DEFAULTS },
  });

  const draft = useFormDraft(form, DRAFT_KEY, { enabled: true });
  // Flipped right after the mount-time draft hydration; gates the
  // `?vehicleId=` preselect so it lands on top of the hydrated draft.
  const [draftHydrated, setDraftHydrated] = useState(false);

  useEffect(() => {
    form.reset({ ...EMPTY_DEFAULTS });
    draft.hydrate();
    setDraftHydrated(true);
    // Compute `min` only after mount — never during SSR — so the initial HTML
    // matches the first client render (no hydration mismatch). Skipped when the
    // past-departure block is bypassed.
    if (!ALLOW_PAST_DEPARTURE) {
      // Floor the picker at `now - grace` so the native control mirrors the
      // server's grace window (a carrier picking "now" stays valid for a few
      // minutes of form fill-in). Same `DEPARTURE_PAST_GRACE_MS` as the api.
      setDepartureMin(toDatetimeLocal(new Date(Date.now() - DEPARTURE_PAST_GRACE_MS)));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // `?vehicleId=` preselect (UWAGI #3). Applied exactly once, after BOTH the
  // draft hydration above (so the URL wins over a stored draft's vehicle while
  // every other draft field stays) AND the fleet load (so an id outside the
  // carrier's active fleet is ignored silently). The latch stops a fleet
  // refetch from re-applying it after the carrier picked another vehicle or
  // hit «Wyczyść» — that reset stays a true reset. If the picker isn't mounted
  // yet (eligibility still loading), RHF keeps the value and the `Controller`
  // shows it when the field mounts.
  //
  // §7.9.22 C / §19.13.2 — a tractor that cannot be picked (awaiting
  // assignment or waiting for its data) is skipped (never preselected): the
  // neutral note below the select names it instead, until the carrier picks
  // another tractor. A draft that holds such a tractor, trailer or driver
  // loses THAT field (each separately), so no select starts on a disabled
  // option; the rest of the draft stays.
  const preselectDoneRef = useRef(false);
  const fleetData = fleetQ.data;
  const [deepLinkNote, setDeepLinkNote] = useState<{
    label: string;
    reason: PickerUnavailableReason;
  } | null>(null);
  useEffect(() => {
    if (preselectDoneRef.current || !draftHydrated || !fleetData) return;
    preselectDoneRef.current = true;
    const lists = {
      vehicleId: fleetData.vehicles,
      trailerId: fleetData.trailers,
      driverId: fleetData.drivers,
    } as const;
    for (const field of Object.values(RECORD_FIELD)) {
      if (isUnavailableRecordId(form.getValues(field), lists[field])) {
        form.setValue(field, '', { shouldDirty: true });
      }
    }
    const id = pickPreselectedVehicleId(vehicleIdParam, fleetData.vehicles);
    if (id) {
      form.setValue('vehicleId', id, {
        shouldDirty: true,
        shouldValidate: true,
      });
    }
    const link = unavailableDeepLinkVehicle(vehicleIdParam, fleetData.vehicles);
    setDeepLinkNote(
      link ? { label: formatVehicleLabel(link.vehicle), reason: link.reason } : null,
    );
  }, [draftHydrated, fleetData, vehicleIdParam, form]);

  // §19.13.2 (BR5) — the field error of a picked record that cannot go: its
  // own text per reason (`awaiting` exists for tractors only).
  const unavailableError = useCallback(
    (s: UnavailableSelection) =>
      s.reason === 'blocked'
        ? { type: RECORD_UNAVAILABLE, message: tRecord('message', { kind: s.kind }) }
        : { type: AWAITING_ASSIGNMENT, message: tVehicles('awaitingAssignmentMessage') },
    [tRecord, tVehicles],
  );

  /** Puts that error on every picked record that cannot go; returns them (form order). */
  const markUnavailableSelections = useCallback((): UnavailableSelection[] => {
    if (!fleetData) return [];
    const found = unavailableSelections(form.getValues(), fleetData);
    for (const s of found) form.setError(s.field, unavailableError(s));
    return found;
  }, [fleetData, form, unavailableError]);

  // BR5 — a re-read of `/fleet/my` while the form is open (focus refetch, the
  // re-read after a 422): a picked record that turned unavailable gets its
  // error at once — no focus, no toast, the value stays (its option now reads
  // the reason). After the preselect above, which cleared the draft's ones.
  useEffect(() => {
    if (!preselectDoneRef.current) return;
    markUnavailableSelections();
  }, [markUnavailableSelections]);

  /** Picking another option drops the «cannot go» error of that field (BR5). */
  const clearUnavailableError = (field: DelegationRecordField) => {
    const type = form.getFieldState(field).error?.type;
    if (type === RECORD_UNAVAILABLE || type === AWAITING_ASSIGNMENT) form.clearErrors(field);
  };

  // §7.9.22 C / §19.13.2 — unavailable records last + disabled, per picker.
  const vehiclePicker = useMemo(
    () => carrierRecordPicker(fleetData?.vehicles ?? []),
    [fleetData],
  );
  const driverPicker = useMemo(
    () => carrierRecordPicker(fleetData?.drivers ?? []),
    [fleetData],
  );
  const trailerPicker = useMemo(
    () => carrierRecordPicker(fleetData?.trailers ?? []),
    [fleetData],
  );

  // docs/41 stage 5b (docs/14 §26.7 note) — the second line of an unavailable
  // row: the reason WITHOUT the label (the label is the main line). «czeka na
  // uzupełnienie danych» wins over «czeka na przypisanie» (BR1 — the picker's
  // `reason` already says which). `undefined` = the record can be picked.
  const unavailableReason = useCallback(
    (reason: PickerUnavailableReason | null): string | undefined =>
      reason === 'blocked'
        ? tForm('recordUnavailableReason')
        : reason === 'awaiting'
          ? tForm('vehicleAwaitingReason')
          : undefined,
    [tForm],
  );
  // The picker order (unavailable last) is kept — <SearchSelect> never sorts (SS4).
  const vehicleOptions = useMemo<SearchSelectOption[]>(
    () =>
      vehiclePicker.options.map(({ record: v, reason }) =>
        vehicleOption(v, {
          // «WGM1234 · 117»: the plate first, the side number beside it (§21).
          render: (
            <VehicleLabel layout="inline" plateNumber={v.plateNumber} sideNumber={v.sideNumber} />
          ),
          disabledReason: unavailableReason(reason),
        }),
      ),
    [vehiclePicker, unavailableReason],
  );
  const driverOptions = useMemo<SearchSelectOption[]>(
    () =>
      driverPicker.options.map(({ record: d, reason }) =>
        driverOption(d, { disabledReason: unavailableReason(reason) }),
      ),
    [driverPicker, unavailableReason],
  );
  const trailerOptions = useMemo<SearchSelectOption[]>(
    () =>
      trailerPicker.options.map(({ record: tr, reason }) =>
        trailerOption(tr, {
          typeName: tr.trailerTypeName,
          disabledReason: unavailableReason(reason),
        }),
      ),
    [trailerPicker, unavailableReason],
  );

  // ── docs/14 §22.4 — the two soft warnings ─────────────────────────────
  // `{hours}`: the carrier's current threshold (eligibility); the shared
  // default until it loads.
  const minNoticeHours =
    eligibilityQ.data?.minNoticeHours ??
    DELEGATION_TIME_RULES_DEFAULTS.minNoticeHours;
  const departureValue = useWatch({ control: form.control, name: 'departureAt' });
  const vehicleIdValue = useWatch({ control: form.control, name: 'vehicleId' });
  // «now» for the 48 h check: `null` on the server + first paint (no
  // hydration mismatch), refreshed when the date changes, every minute while
  // the form is open, and right before submit.
  const [nowMs, setNowMs] = useState<number | null>(null);
  useEffect(() => {
    setNowMs(Date.now());
  }, [departureValue]);
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), NOTICE_RECHECK_MS);
    return () => clearInterval(timer);
  }, []);
  const lateNoticeWarning =
    nowMs !== null &&
    isDepartureLateNotice(departureValue, nowMs, minNoticeHours);
  const noGpsWarning = fleetVehicleLacksGps(
    fleetQ.data?.vehicles ?? [],
    vehicleIdValue,
  );

  const submitM = useSubmitDelegation({
    onSuccess: (created) => {
      draft.clear();
      // The server decides (its clock, its snapshot): a late report is still
      // registered, but without a guarantee — say so instead of «zarejestrowany».
      if (created.lateNotice) {
        toast.warning(t('registeredLateToast', { hours: minNoticeHours }));
      } else {
        toast.success(t('registeredToast'));
      }
      router.push('/carrier/delegations');
    },
    onError: (err) => {
      // Defense in depth: readiness can change between page load and submit
      // (e.g. the opiekun deactivated the last active driver). Surface the
      // SAME generic blocked view + a generic toast — never the raw detail,
      // and never a breakdown of what's missing (product decision).
      if (isCarrierNotReady(err)) {
        setBlockedBySubmit(true);
        toast.error(tBlocked('toast'));
        return;
      }
      // §22.4 — the tractor already has an active wyjazd: a real refusal, on
      // the field, with a way to the list where that one can be cancelled.
      if (isActiveTripConflict(err)) {
        form.setError('vehicleId', {
          type: ACTIVE_CONFLICT,
          message: tForm('activeConflict'),
        });
        form.setFocus('vehicleId');
        return;
      }
      // §19.13.2 (BR6) — a picked tractor / trailer / driver got a «Do
      // uzupełnienia» mark meanwhile (or the tab is old): the neutral text on
      // EVERY field the api names, focus on the first in form order, a fresh
      // fleet (the options turn disabled; a kind left with nothing to pick
      // turns into the block screen). No toast, never which data. No usable
      // `kinds` → nothing to point at: the fleet re-read + the readiness toast.
      if (isDelegationRecordUnavailableError(err)) {
        void qc.invalidateQueries({ queryKey: MY_FLEET_KEY });
        const kinds = delegationRecordUnavailableKinds(err);
        const first = firstKindInFormOrder(kinds);
        if (!first) {
          toast.error(tBlocked('toast'));
          return;
        }
        for (const kind of kinds) {
          form.setError(RECORD_FIELD[kind], {
            type: RECORD_UNAVAILABLE,
            message: tRecord('message', { kind }),
          });
        }
        form.setFocus(RECORD_FIELD[first]);
        return;
      }
      // §7.9.22 C — the tractor lost its planista / team meanwhile (or the
      // tab is old): the neutral text on «Ciągnik» — never the `detail`,
      // never which of the two — and a fresh fleet, so its option turns
      // disabled. Not the block screen: the other tractors still work.
      if (isVehicleAwaitingAssignmentError(err)) {
        form.setError('vehicleId', {
          type: AWAITING_ASSIGNMENT,
          message: tVehicles('awaitingAssignmentMessage'),
        });
        form.setFocus('vehicleId');
        void qc.invalidateQueries({ queryKey: MY_FLEET_KEY });
        return;
      }
      // Backstop for the past-departure rule when the web/api flags drift, or
      // clock skew slips a past date past the inline pre-check. Surface the
      // same inline field error as the client-side block.
      if (isDepartureInPast(err)) {
        form.setError('departureAt', { message: tForm('departureInPast') });
        form.setFocus('departureAt');
        return;
      }
      const msg =
        err instanceof Error ? err.message : t('registerErrorToast');
      toast.error(msg);
    },
  });

  const onSubmit = form.handleSubmit(
    (values) => {
      // §19.13.2 (BR5) — a picked record that cannot go (any more): its error,
      // focus on the first (the pickers stand first in the form), no request.
      const unavailable = markUnavailableSelections();
      if (unavailable[0]) {
        form.setFocus(unavailable[0].field);
        return;
      }
      // Instant client-side hard block — no round-trip. `values.departureAt` is
      // already a full ISO string here (the field's `setValueAs` ran), so the
      // `getTime()` comparison against `Date.now()` is timezone-safe. Allow a
      // small grace window (`DEPARTURE_PAST_GRACE_MS`, shared with the api) so a
      // carrier who picks "now" isn't rejected for the seconds spent submitting.
      // The 422 backstop in `onError` covers flag-drift / clock-skew leaks.
      if (
        !ALLOW_PAST_DEPARTURE &&
        values.departureAt &&
        new Date(values.departureAt).getTime() < Date.now() - DEPARTURE_PAST_GRACE_MS
      ) {
        form.setError('departureAt', { message: tForm('departureInPast') });
        form.setFocus('departureAt');
        return;
      }
      // §22.4 — re-check the 48 h warning against the submit moment (it never
      // blocks; the api takes its own snapshot).
      setNowMs(Date.now());

      const cleaned: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(values)) {
        if (v === '' || v === undefined) continue;
        cleaned[k] = v;
      }
      const idempotencyKey =
        typeof crypto !== 'undefined' && 'randomUUID' in crypto
          ? crypto.randomUUID()
          : undefined;
      submitM.mutate({ body: cleaned as SubmitDelegationDto, idempotencyKey });
    },
    (errors) => {
      // The resolver's errors replaced the «cannot go» ones (BR5) — put them
      // back, toast as usual, and focus the first failing field in FORM order
      // (an unavailable tractor before a missing date).
      const unavailable = markUnavailableSelections();
      onInvalidToast(form.setFocus, tCommon('validationFailedToast'))(errors);
      const failing = new Set<string>([
        ...Object.keys(errors),
        ...unavailable.map((s) => s.field),
      ]);
      const first = FORM_FIELD_ORDER.find((field) => failing.has(field));
      if (first) form.setFocus(first);
    },
  );

  const submitting = submitM.isPending;
  const errs = form.formState.errors;
  const activeConflict = errs.vehicleId?.type === ACTIVE_CONFLICT;
  // §7.9.22 C / §19.13.2 — which screen stands instead of the form (BR3).
  const screen = delegationFormScreen({
    carrierNotReady: blocked,
    fleet: {
      vehicles: fleetData?.vehicles ?? [],
      trailers: fleetData?.trailers ?? [],
      drivers: fleetData?.drivers ?? [],
    },
  });
  // §7.9.22 C / §19.13.2 — every «Ciągnik» description the picker points at,
  // the error first (docs/14 §26.3).
  const vehicleDescribedBy = joinDescribedBy(
    errs.vehicleId?.message ? errorId('vehicleId') : undefined,
    deepLinkNote && VEHICLE_AWAITING_NOTE_ID,
    vehiclePicker.someBlocked && unavailableHintId('vehicleId'),
    vehiclePicker.someAwaiting && VEHICLE_AWAITING_HINT_ID,
    noGpsWarning && 'del-vehicleId-warning',
  );

  return (
    <CarrierPage>
      <div className="max-w-3xl">
        <div className="mb-4">
          <Link
            href="/carrier/delegations"
            className="inline-flex items-center gap-1 text-sm text-text-sub hover:text-text"
          >
            <ArrowLeft size={14} />
            {t('backToList')}
          </Link>
        </div>

        <h1 className="text-2xl font-extrabold tracking-tight text-text mb-6">
          {t('newDelegation')}
        </h1>

        {eligibilityQ.isLoading || fleetQ.isLoading ? (
          // Form skeleton while we resolve carrier readiness and the fleet (the
          // «all tractors await assignment» screen needs it — §7.9.22 C).
          <div className="bg-card rounded-lg border border-border p-5 space-y-6">
            <Skeleton className="h-5 w-40" />
            <Skeleton className="h-10 w-full" />
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
            <Skeleton className="h-5 w-32" />
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          </div>
        ) : screen.screen === 'notReady' ? (
          // Generic blocking state — the carrier's data isn't complete enough to
          // register a trip. No breakdown of what's missing (product decision);
          // the carrier is directed to their opiekun. No bypass.
          <div className="bg-card rounded-lg border border-border p-2">
            <EmptyState
              icon={ShieldAlert}
              title={tBlocked('title')}
              message={tBlocked('message')}
              action={
                <div className="flex flex-col items-center gap-3">
                  <ContactOpiekunLink />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => router.push('/carrier/delegations')}
                  >
                    {t('backToList')}
                  </Button>
                </div>
              }
            />
          </div>
        ) : screen.screen === 'awaiting' ? (
          // §7.9.22 C — only tractors are missing and every one merely awaits
          // assignment at myfloat: nothing to pick, so no form. Same frame as
          // the readiness block (which wins), neutral clock, no «planista» /
          // «zespół».
          <div className="bg-card rounded-lg border border-border p-2">
            <EmptyState
              icon={Clock}
              title={tAwaiting('title')}
              message={tAwaiting('message')}
              action={
                <div className="flex flex-col items-center gap-3">
                  <ContactOpiekunLink />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => router.push('/carrier/delegations')}
                  >
                    {t('backToList')}
                  </Button>
                </div>
              }
            />
          </div>
        ) : screen.screen === 'unavailable' ? (
          // §19.13.2 (BR3, BR4) — some kind has nothing left to pick: one screen
          // naming the KINDS (never the records, never the data). Same frame.
          <div className="bg-card rounded-lg border border-border p-2">
            <EmptyState
              icon={FileClock}
              title={tUnavailable('title')}
              message={tUnavailable('message', {
                list: new Intl.ListFormat(locale, { type: 'conjunction' }).format(
                  screen.kinds.map((kind) => tUnavailable(`kinds.${kind}`)),
                ),
                assignment: screen.assignment ? 'yes' : 'no',
              })}
              action={
                <div className="flex flex-col items-center gap-3">
                  <ContactOpiekunLink />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => router.push('/carrier/delegations')}
                  >
                    {t('backToList')}
                  </Button>
                </div>
              }
            />
          </div>
        ) : (
        <form onSubmit={onSubmit}>
          <div className="bg-card rounded-lg border border-border p-5 space-y-6">
            <FormSection title={tForm('sectionVehicleAndDriver')}>
              <FormField
                label={tForm('vehicle')}
                required
                // The 409 refusal renders below with its link (same slot).
                error={
                  activeConflict ? undefined : errs.vehicleId?.message
                }
                errorId={errorId('vehicleId')}
                htmlFor="del-vehicleId"
              >
                <div>
                  {/* §7.9.22 C / §19.13.2 — tractors that cannot be picked last,
                      disabled rows with the reason as their second line
                      (`vehicleOptions`). */}
                  <Controller
                    control={form.control}
                    name="vehicleId"
                    render={({ field, fieldState }) => (
                      <SearchSelect
                        ref={field.ref}
                        id="del-vehicleId"
                        value={field.value}
                        onChange={(id) => {
                          field.onChange(id);
                          // §7.9.22 C — the deep-link note goes once another
                          // tractor is picked; BR5 — so does a «cannot go» error.
                          setDeepLinkNote(null);
                          clearUnavailableError('vehicleId');
                        }}
                        onBlur={field.onBlur}
                        options={vehicleOptions}
                        searchPlaceholder={tSearch('vehicleSearch')}
                        invalid={!!fieldState.error}
                        describedBy={vehicleDescribedBy}
                      />
                    )}
                  />
                  {/* §7.9.22 C / §19.13.2 — a deep link to a tractor that cannot
                      be picked: a neutral state, not a FieldWarning. */}
                  {deepLinkNote ? (
                    <p
                      id={VEHICLE_AWAITING_NOTE_ID}
                      className="mt-1.5 flex items-start gap-1.5 text-xs text-text-sub"
                    >
                      {deepLinkNote.reason === 'blocked' ? (
                        <FileClock size={14} className="mt-px shrink-0" aria-hidden="true" />
                      ) : (
                        <Clock size={14} className="mt-px shrink-0" aria-hidden="true" />
                      )}
                      <span>
                        <strong>{deepLinkNote.label}</strong> —{' '}
                        {deepLinkNote.reason === 'blocked'
                          ? tRecord('message', { kind: 'vehicle' })
                          : tVehicles('awaitingAssignmentMessage')}
                      </span>
                    </p>
                  ) : null}
                  {vehiclePicker.someBlocked ? (
                    <FormDescription id={unavailableHintId('vehicleId')} className="mt-1.5">
                      {tForm('someUnavailableHint', { kind: 'vehicle' })}
                    </FormDescription>
                  ) : null}
                  {vehiclePicker.someAwaiting ? (
                    <FormDescription id={VEHICLE_AWAITING_HINT_ID} className="mt-1.5">
                      {tForm('someAwaitingHint')}
                    </FormDescription>
                  ) : null}
                  {/* §22.4 — no registry GPS device in the tractor: warn, never block. */}
                  <FieldWarning
                    id="del-vehicleId-warning"
                    message={noGpsWarning ? tForm('noGpsWarning') : null}
                    hint={noGpsWarning ? tForm('noGpsHint') : null}
                  />
                  {activeConflict ? (
                    <FormMessage id={errorId('vehicleId')} className="mt-1.5">
                      {errs.vehicleId?.message}{' '}
                      <Link
                        href="/carrier/delegations"
                        className="font-semibold underline underline-offset-2"
                      >
                        {tForm('activeConflictLink')}
                      </Link>
                    </FormMessage>
                  ) : null}
                </div>
              </FormField>

              <FormGrid cols={2}>
                <FormField
                  label={tForm('driver')}
                  required
                  error={errs.driverId?.message}
                  errorId={errorId('driverId')}
                  htmlFor="del-driverId"
                >
                  <div>
                    {/* §19.13.2 — drivers that cannot be picked last, disabled
                        rows with the reason (`driverOptions`). */}
                    <Controller
                      control={form.control}
                      name="driverId"
                      render={({ field, fieldState }) => (
                        <SearchSelect
                          ref={field.ref}
                          id="del-driverId"
                          value={field.value}
                          onChange={(id) => {
                            field.onChange(id);
                            clearUnavailableError('driverId');
                          }}
                          onBlur={field.onBlur}
                          options={driverOptions}
                          invalid={!!fieldState.error}
                          describedBy={joinDescribedBy(
                            errs.driverId?.message ? errorId('driverId') : undefined,
                            driverPicker.someBlocked && unavailableHintId('driverId'),
                          )}
                        />
                      )}
                    />
                    {driverPicker.someBlocked ? (
                      <FormDescription id={unavailableHintId('driverId')} className="mt-1.5">
                        {tForm('someUnavailableHint', { kind: 'driver' })}
                      </FormDescription>
                    ) : null}
                  </div>
                </FormField>
                <FormField
                  label={tForm('trailer')}
                  required
                  error={errs.trailerId?.message}
                  errorId={errorId('trailerId')}
                  htmlFor="del-trailerId"
                >
                  <div>
                    {/* §19.13.2 — trailers that cannot be picked last, disabled
                        rows with the reason (`trailerOptions`). */}
                    <Controller
                      control={form.control}
                      name="trailerId"
                      render={({ field, fieldState }) => (
                        <SearchSelect
                          ref={field.ref}
                          id="del-trailerId"
                          value={field.value}
                          onChange={(id) => {
                            field.onChange(id);
                            clearUnavailableError('trailerId');
                          }}
                          onBlur={field.onBlur}
                          options={trailerOptions}
                          searchPlaceholder={tSearch('vehicleSearch')}
                          invalid={!!fieldState.error}
                          describedBy={joinDescribedBy(
                            errs.trailerId?.message ? errorId('trailerId') : undefined,
                            trailerPicker.someBlocked && unavailableHintId('trailerId'),
                          )}
                        />
                      )}
                    />
                    {trailerPicker.someBlocked ? (
                      <FormDescription id={unavailableHintId('trailerId')} className="mt-1.5">
                        {tForm('someUnavailableHint', { kind: 'trailer' })}
                      </FormDescription>
                    ) : null}
                  </div>
                </FormField>
              </FormGrid>
            </FormSection>

            <FormSection title={tForm('sectionDeparture')}>
              {/* Original mobile layout was 1-col (`grid-cols-1 md:grid-cols-3`);
                  FormGrid cols=3 defaults to a 2-col mobile base, so override
                  back to `grid-cols-1` to preserve the single-column phone stack
                  for these 3-field address rows. */}
              <FormGrid cols={3} className="grid-cols-1">
                <FormField
                  label={tForm('departureAt')}
                  required
                  error={errs.departureAt?.message}
                  htmlFor="del-departureAt"
                  className="md:col-span-1"
                >
                  <div>
                    <Input
                      id="del-departureAt"
                      type="datetime-local"
                      className="h-10"
                      min={departureMin}
                      aria-describedby={
                        lateNoticeWarning ? 'del-departureAt-warning' : undefined
                      }
                      {...form.register('departureAt', {
                        setValueAs: (v) => {
                          if (!v) return '';
                          // Browser <input type="datetime-local"> emits "YYYY-MM-DDThh:mm".
                          // The backend wants a full ISO datetime.
                          return new Date(v as string).toISOString();
                        },
                      })}
                    />
                    {/* §22.4 — closer than the notice threshold: warn, never block. */}
                    <FieldWarning
                      id="del-departureAt-warning"
                      message={
                        lateNoticeWarning
                          ? tForm('lateNoticeWarning', { hours: minNoticeHours })
                          : null
                      }
                    />
                  </div>
                </FormField>
                <FormField
                  label={tForm('departureCountry')}
                  required
                  error={errs.departureCountry?.message}
                  htmlFor="del-departureCountry"
                >
                  <Controller
                    control={form.control}
                    name="departureCountry"
                    render={({ field }) => (
                      <CountrySelect
                        id="del-departureCountry"
                        value={field.value}
                        // docs/41 stage 5a — the shared <CountrySelect> is a
                        // <SearchSelect>: the code, on a pick only.
                        onChange={(code) => {
                          field.onChange(code);
                          // Per-country mask changes — drop the now-incompatible
                          // postal so the user can't submit `00-001` while the
                          // country says Germany.
                          form.setValue('departurePostalCode', '', {
                            shouldDirty: true,
                            shouldValidate: false,
                          });
                        }}
                        onBlur={field.onBlur}
                        ref={field.ref}
                      />
                    )}
                  />
                </FormField>
                <FormField
                  label={tForm('departurePostalCode')}
                  required
                  error={errs.departurePostalCode?.message}
                  htmlFor="del-departurePostalCode"
                >
                  <Controller
                    control={form.control}
                    name="departurePostalCode"
                    render={({ field }) => (
                      <MaskedPostalInput
                        id="del-departurePostalCode"
                        className="h-10"
                        country={form.watch('departureCountry')}
                        value={field.value}
                        onChange={field.onChange}
                        onBlur={field.onBlur}
                        ref={field.ref}
                      />
                    )}
                  />
                </FormField>
              </FormGrid>
            </FormSection>

            <FormSection title={tForm('sectionReturn')}>
              <FormGrid cols={3} className="grid-cols-1">
                <FormField
                  label={tForm('plannedReturnAt')}
                  required
                  error={errs.plannedReturnAt?.message}
                  htmlFor="del-plannedReturnAt"
                >
                  <Input
                    id="del-plannedReturnAt"
                    type="date"
                    className="h-10"
                    {...form.register('plannedReturnAt')}
                  />
                </FormField>
                <FormField
                  label={tForm('returnCountry')}
                  required
                  error={errs.returnCountry?.message}
                  htmlFor="del-returnCountry"
                >
                  <Controller
                    control={form.control}
                    name="returnCountry"
                    render={({ field }) => (
                      <CountrySelect
                        id="del-returnCountry"
                        value={field.value}
                        onChange={(code) => {
                          field.onChange(code);
                          form.setValue('returnPostalCode', '', {
                            shouldDirty: true,
                            shouldValidate: false,
                          });
                        }}
                        onBlur={field.onBlur}
                        ref={field.ref}
                      />
                    )}
                  />
                </FormField>
                <FormField
                  label={tForm('returnPostalCode')}
                  required
                  error={errs.returnPostalCode?.message}
                  htmlFor="del-returnPostalCode"
                >
                  <Controller
                    control={form.control}
                    name="returnPostalCode"
                    render={({ field }) => (
                      <MaskedPostalInput
                        id="del-returnPostalCode"
                        className="h-10"
                        country={form.watch('returnCountry')}
                        value={field.value}
                        onChange={field.onChange}
                        onBlur={field.onBlur}
                        ref={field.ref}
                      />
                    )}
                  />
                </FormField>
              </FormGrid>
            </FormSection>

            <FormField
              label={tForm('comment')}
              error={errs.comment?.message}
              htmlFor="del-comment"
            >
              <Textarea
                id="del-comment"
                rows={3}
                {...form.register('comment')}
              />
            </FormField>
          </div>

          <div className="mt-4 flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                draft.clear();
                form.reset({ ...EMPTY_DEFAULTS });
              }}
              disabled={submitting}
            >
              {tCommon('clear')}
            </Button>
            <Button type="submit" size="lg" disabled={submitting}>
              {submitting ? t('saving') : t('registerSubmit')}
            </Button>
          </div>
        </form>
        )}
      </div>
    </CarrierPage>
  );
}
