'use client';

// Phase 6 — VehicleDetailModal. A thin, entity-specific wrapper that maps a
// VehicleDto into the generic <EntityDetailModal> props (docs/14-design-system.md
// §6.9, §6.15). The generic shell is NOT re-implemented here.
//
// The section order mirrors VehicleSheet's five FormSections so the read-only
// view and the edit Sheet feel like the same object:
//   Identyfikacja · Przypisanie · Wyposażenie · Stawki · Pozwolenia.
// A trailing «Pozostałe» section carries fields with no Sheet input of their
// own (lastDroveAt is system-set, notes is free text). A final «Załączniki»
// section lists the umowa GPS / porozumienie attachments — each row carries an «Otwórz»
// action that opens the document inline in a new tab (read-only "view"
// action, the modal itself stays non-editing).
//
// Formatting reuses the shared helpers in components/ui/entity-detail-values.tsx
// and lib/format/numbers.ts — no duplicated Intl wrappers.
//
// docs/14 §17.6 — planner transfer (docs/29):
//   * a LAST section «Historia planistów» (<PlannerHistoryTimeline>) for the
//     viewers of U11 (admin, the carrier's opiekun, the current planista). A
//     carrier (`hideCarrier`) never gets it and no request is sent; a 403 hides
//     the section silently;
//   * the «Planista» row gets the pending badge while a request is open;
//   * the vehicle's CURRENT planista gets «Przekaż ciągnik» in the footer
//     (D3, via the additive `extraActions` slot) → the request dialog stacked
//     over this modal. The opiekun files from «Edytuj» instead (§17.2).
//
// docs/14 §20.9.4 (docs/31 stage 11, 2026-11-05) — «Urządzenie GPS» reads the
// registry device `vehicle.gpsDevice` (the old `gpsMobilePhone` column is
// removed, docs/31 stage 12): the number `font-mono`, and — for the registry's staff
// (`gps_devices.read`: admin, opiekun) — its status badge and «Pokaż w
// rejestrze» (`/employee/gps?q={number}`). The planista and the carrier, who
// also open this modal, see the number only (like the slim fleet modal).
// Stage 13 / 17 — under the number, «ID: {gpsId}» (`text-xs text-text-sub`)
// when the device has an ID; for everyone who sees the number.
//
// docs/14 §7.9.22 B / C (stage A, 2026-11-13) — a vehicle without a planista
// or a team: staff get «Brak planisty» / «Brak zespołu» in their own rows
// (+ one consequence line); the carrier gets one neutral row «Przypisanie w
// myfloat» instead of «Planista» / «Zespół».
//
// docs/14 §7.9.23 A / C (stage B, 2026-11-13) — «Zdejmij planistę» on the
// «Obecnie» node of the journal when the api allows it (the admin), never in
// the footer. The dialog is owned here. After a success the journal shows the
// response (the «Bez planisty» node), the card re-reads the vehicle (its copy
// is the host's list snapshot) so «Planista» turns «Brak planisty», and focus
// goes to «Zamknij» — the button that had it is gone (the §22.3 precedent).
//
// docs/14 §7.9.24 (2026-11-17) — «Zrezygnuj z ciągnika»: the vehicle's
// CURRENT planista gets it in the footer, LEFT of «Przekaż ciągnik» (ghost-
// danger, `UserMinus`), behind the same gate plus the api's `resign.allowed`
// (`detailPlannerActions`, R1–R6). It opens <PlannerResignationDialog>
// stacked over this modal (the journal's `resign.activeTrip` → its note).
// While a request is pending the buttons are gone and, for him only, a line
// under «Planista» says why: R3 somebody's transfer waits; R4 his own
// resignation waits (+ a link to «Moje wnioski», where he can cancel it). The
// pending badge of a resignation is titled `form.pendingTitleResignation`.
// After filing, focus goes to «Zamknij» (the button left with R1).
//
// docs/14 §19.11.5 (stage 3 of §19.11.13, 2026-11-19) — «Do uzupełnienia»:
// the header gains the row badge next to the status (rates and type sit below
// the first screen); it renders only with marks, as everywhere. With
// `fleet.write` AND the host's `onFillPending`, it and the bare badges of
// «Typ», «Certyfikat L» and the four rates are buttons: the header asks for
// `'first'`, a field for its own key (`pendingFill.ts`). Otherwise static —
// so also in <PlanistaVehicleDetailModal>, which renders this card.
//
// docs/14 §19.12.4 (D9, docs/37 §4.5) — the two NON-field marks sit AFTER the
// real value that raised them, never instead of it (`markedAfter`):
// `gpsAgreementScan` after «Urządzenie GPS», `countries` after «FR» (the last
// of the three flags — one badge per mark). The same gate and jump as a field.
//
// docs/42 stage 6 (docs/14 §27.10) — `audience` is passed straight to the
// header's <VehicleStatusBadge>: default `'internal'` (every internal host —
// today's badge); only the carrier portal's «Flota» passes `'carrier'`
// («Stoi od 29+ dni» instead of «Do usunięcia»). Never inferred from
// `hideCarrier` or the role.

import {
  ArrowLeftRight,
  Banknote,
  ExternalLink,
  FileText,
  History,
  Info,
  Loader2,
  Package,
  ShieldCheck,
  Truck,
  UserCog,
  UserMinus,
} from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  formatVehicleLabel,
  type PendingStateKey,
  type VehicleAttachmentDto,
  type VehicleDto,
  type VehiclePendableField,
} from '@magguarantee/shared';
import { toast } from 'sonner';

import {
  VehicleStatusBadge,
  type VehicleStatusAudience,
} from '@/components/carrier/VehicleStatusBadge';
import { PendingDataBadge } from '@/components/fleet/PendingDataBadge';
import { RecordUnavailableBadge } from '@/components/fleet/RecordUnavailableBadge';
import { showsRecordUnavailable } from '@/components/fleet/recordUnavailableModel';
import {
  pendingFieldBadgeProps,
  pendingFillAction,
  pendingHeaderBadgeProps,
  type FillPendingHandler,
} from '@/components/fleet/pendingFill';
import { GpsDeviceDetailValue } from '@/components/gps/GpsDeviceDetailValue';
import { TeamFieldValue } from '@/components/teams/TeamFieldValue';
import { PlannerHistoryTimeline } from '@/components/transfers/PlannerHistoryTimeline';
import { PlannerResignationDialog } from '@/components/transfers/PlannerResignationDialog';
import { PlannerTransferRequestDialog } from '@/components/transfers/PlannerTransferRequestDialog';
import { TransferStatusBadge } from '@/components/transfers/TransferStatusBadge';
import {
  UnassignPlannerDialog,
  type UnassignPlannerPerson,
} from '@/components/transfers/UnassignPlannerDialog';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import {
  EntityDetailModal,
  type EntityDetailModalProps,
  type EntityDetailSection,
} from '@/components/ui/EntityDetailModal';
import {
  boolValue,
  listValue,
  monoValue,
  textValue,
  wallClockDateValue,
} from '@/components/ui/entity-detail-values';
import { AwaitingAssignmentBadge } from '@/components/vehicles/AwaitingAssignmentBadge';
import { VehicleLabel } from '@/components/vehicles/VehicleLabel';
import { downloadVehicleAttachment, getVehicle } from '@/lib/api/vehicles';
import { formatDateTime, formatEur } from '@/lib/format/numbers';
import { useAuth } from '@/lib/hooks/useAuth';
import { useCan } from '@/lib/hooks/useCan';
import { useOpenBlobInTab } from '@/lib/hooks/useOpenBlobInTab';
import { useVehiclePlannerHistory } from '@/lib/hooks/usePlannerTransfers';
import { VEHICLES_KEY } from '@/lib/hooks/useVehicles';
import { pendingTransferOf } from '@/lib/transfers/plannerTimeline';
import { isHistoryForbidden } from '@/lib/transfers/transferErrors';
import { detailPlannerActions } from '@/lib/transfers/plannerResignation';
import { pendingTitle, personName } from '@/lib/transfers/transferUi';
import { staffAssignmentBadges } from '@/lib/vehicles/vehicleAssignmentBadges';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  vehicle: VehicleDto | null;
  /** Forwarded to the generic «Edytuj» action — the page opens VehicleSheet.
   *  Omit it for read-only consumers: the «Edytuj» button is then not
   *  rendered (§6.6). */
  onEdit?: () => void;
  /** Set when a carrier views their OWN fleet — they don't need to be told who
   *  the carrier is. Drops the «Przewoźnik» people row and the carrier-name
   *  subtitle; opiekun + planner + dispatchTeam stay visible. */
  hideCarrier?: boolean;
  /**
   * A «Do uzupełnienia» badge was clicked (§19.11.5): a field's badge passes
   * its key, the header badge `'first'`. The host closes the card and opens
   * VehicleFormDialog with `focusPendingField`. The badges are buttons only
   * with `fleet.write` AND this callback; otherwise static.
   */
  onFillPending?: FillPendingHandler;
  /** The footer's close button (§6.6): «Zamknij» (default) or «Wstecz» — the
   *  card nested in the carrier chain (§19.11.4). Same close either way. */
  closeVariant?: EntityDetailModalProps['closeVariant'];
  /**
   * Whose words the status badge speaks (§27.10): `'internal'` (default) or
   * `'carrier'` — the carrier portal's «Flota» only, passed explicitly.
   */
  audience?: VehicleStatusAudience;
}

export function VehicleDetailModal({
  open,
  onOpenChange,
  vehicle: vehicleProp,
  onEdit,
  hideCarrier = false,
  onFillPending,
  closeVariant = 'close',
  audience = 'internal',
}: Props) {
  const t = useTranslations('vehicles');
  const tCommon = useTranslations('common');
  const tDetail = useTranslations('entityDetail');
  const tMark = useTranslations('pendingData.markLabels');
  const qc = useQueryClient();

  // §7.9.23 C — the vehicle re-read after a removal. It wins over the prop
  // for the same vehicle unless the prop is newer (the host refreshed it).
  const [refreshed, setRefreshed] = useState<VehicleDto | null>(null);
  const vehicle =
    vehicleProp &&
    refreshed &&
    refreshed.id === vehicleProp.id &&
    refreshed.updatedAt >= vehicleProp.updatedAt
      ? refreshed
      : vehicleProp;
  // «Zdejmij planistę» — the planista of the «Obecnie» node it was opened
  // from (`null` = closed).
  const [unassignPlanner, setUnassignPlanner] = useState<UnassignPlannerPerson | null>(
    null,
  );
  const closeRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!open) {
      setUnassignPlanner(null);
      setRefreshed(null);
      setResignOpen(false);
    }
  }, [open]);

  const reloadVehicle = async (id: string) => {
    try {
      setRefreshed(
        await qc.fetchQuery({
          queryKey: [...VEHICLES_KEY, 'detail', id],
          queryFn: () => getVehicle(id),
        }),
      );
    } catch {
      // The card keeps its copy; the journal already shows the truth.
    }
  };

  // Popup-blocker-safe "open in new tab" flow, shared with future entities.
  // The toast messages are localized here and passed into the generic hook.
  const popupBlocked = t('attachmentPopupBlocked');
  const loadFailed = t('attachmentOpenError');
  const blobMessages = useMemo(
    () => ({ popupBlocked, loadFailed }),
    [popupBlocked, loadFailed],
  );
  const { open: openAttachment, isPending: isAttachmentPending } =
    useOpenBlobInTab(toast.error, blobMessages);

  // ── Planner history (docs/14 §17.6) — own loading, independent of the
  //    modal. Never requested for a carrier viewing its own fleet. ─────────
  const tTransfers = useTranslations('transfers');
  const { user } = useAuth();
  // `vehicles.planner_history.read` — admin, opiekun, planista (docs/29 U11);
  // false while `/auth/me` loads.
  const canReadHistory = useCan('vehicles.planner_history.read');
  // §20.9.4 — badge + registry link only for the registry's staff.
  const canReadGps = useCan('gps_devices.read');
  // §19.11.9 — «Do uzupełnienia» badges are buttons only with `fleet.write`.
  const canWriteFleet = useCan('fleet.write');
  const historyEnabled = open && !hideCarrier && canReadHistory;
  const historyQ = useVehiclePlannerHistory(vehicle?.id ?? null, {
    enabled: historyEnabled,
  });
  const historyForbidden = historyQ.isError && isHistoryForbidden(historyQ.error);
  const pending = pendingTransferOf(historyQ.data);
  const [requestOpen, setRequestOpen] = useState(false);
  const [resignOpen, setResignOpen] = useState(false);

  // The modal is only rendered with a target; bail defensively so the hooks
  // above still run unconditionally (rules-of-hooks safe).
  if (!vehicle) return null;

  // §7.9.22 C — the carrier looking at his own vehicle (`hideCarrier` is his
  // flag; the role check keeps any other carrier entry point safe too).
  const carrierViewer = hideCarrier || user?.role === 'przewoznik';

  const f = (key: string) => t(`fields.${key}`);
  const yes = tCommon('yes');
  const no = tCommon('no');
  const bool = (v: boolean | null | undefined) => boolValue(v, yes, no);
  // §19.11.9 — the badges' fill action, or `undefined` → all static.
  const fill = pendingFillAction(canWriteFleet, onFillPending);

  // ── Header badge row — the delegation-driven lifecycle status (§6.3.6),
  //    replacing the retired active/inactive flag (`active=false` surfaces as
  //    «Wyłączona»). No onboarding chips. §19.11.5 — the row «Do
  //    uzupełnienia» badge next to it, only when the vehicle has marks.
  //    §19.13.3 (BR7) — the CARRIER instead reads «Czeka na uzupełnienie
  //    danych w myfloat» (his `pendingFields` is always `[]`); staff never
  //    get it. «Przypisanie w myfloat» below stays (both waits show, BR1). ──
  const badges: ReactNode = (
    <>
      <VehicleStatusBadge
        status={vehicle.lifecycleStatus}
        daysSinceReturn={vehicle.daysSinceReturn}
        audience={audience}
      />
      {carrierViewer && showsRecordUnavailable(vehicle) ? (
        <RecordUnavailableBadge kind="vehicle" />
      ) : null}
      <PendingDataBadge
        entity="vehicle"
        pendingFields={vehicle.pendingFields}
        {...pendingHeaderBadgeProps(fill, 'vehicle', vehicle.pendingFields)}
      />
    </>
  );

  // §19.10.1 — a marked field shows «Do uzupełnienia», never its import
  // placeholder (`STD` / «Nie»; a rate left `NULL`, decision 15). The carrier
  // always gets `[]`; the api drops rate marks for a viewer without the rates.
  // §19.11.5 — with `fill`, a button to THIS field, named after its row.
  const marked = (key: VehiclePendableField, value: ReactNode): ReactNode =>
    vehicle.pendingFields.includes(key) ? (
      <PendingDataBadge {...pendingFieldBadgeProps(fill, key, f(key))} />
    ) : (
      value
    );

  // §19.12.4 (D9) — a NON-field mark: the device / the flag are real data, so
  // the bare badge comes AFTER the value (named after the mark, not the row).
  const markedAfter = (key: PendingStateKey<'vehicle'>, value: ReactNode): ReactNode =>
    vehicle.pendingFields.includes(key) ? (
      <span className="flex flex-wrap items-center gap-2">
        {value}
        <PendingDataBadge {...pendingFieldBadgeProps(fill, key, tMark(key))} />
      </span>
    ) : (
      value
    );

  // ── Subtitle — carrier name (or login). Dropped when `hideCarrier` (a
  //    carrier viewing its own fleet already knows who it is). ───────────
  const subtitle = hideCarrier
    ? undefined
    : vehicle.carrier?.name || vehicle.carrier?.login || undefined;

  /**
   * €/km rate — `formatEur` already renders its own em-dash for null. A marked
   * rate (decision 15 — left `NULL` by the import) shows «Do uzupełnienia»
   * instead (§19.10.1); the api drops rate marks for a viewer without the
   * rates, who sees «—» as before.
   */
  const rateValue = (
    key: 'rateDe' | 'rateUe' | 'rateExport' | 'rateImport',
  ): ReactNode =>
    marked(key, <span className="tabular-nums">{formatEur(vehicle[key])}</span>);

  // ── «Przypisanie» (people) rows — carrier · opiekun · planner ·
  //    dispatchTeam. The carrier row is omitted when `hideCarrier`; opiekun /
  //    planner / dispatchTeam are always shown. Built as a filtered array so we
  //    don't duplicate the whole `sections` definition. ───────────────────
  //
  //    §7.9.22 (stage A, 2026-11-13) — a vehicle without a planista / team:
  //      * the CARRIER (his own vehicle, `awaitingAssignment`): «Planista» and
  //        «Zespół» are replaced by ONE row «Przypisanie w myfloat» — the
  //        neutral badge + message, no «planista» / «zespół» (rule 3; the api
  //        nulls both for him anyway);
  //      * staff: «Brak planisty» badge in «Planista», the amber «Brak
  //        zespołu» box in «Zespół», and the consequence line under the FIRST
  //        missing one only. An inactive team is a team — no badge (rule 5).
  const carrierAwaiting = carrierViewer && vehicle.awaitingAssignment;
  const staffBadges = carrierViewer ? null : staffAssignmentBadges(vehicle);
  const unassignedWarning = t('unassigned.warning');
  const plannerName = textValue(vehicle.planner?.name ?? vehicle.planner?.login);

  // ── Planista actions + hints (§17.6.3, §7.9.24 A — R1–R6). One gate for
  //    «Przekaż ciągnik» and «Zrezygnuj z ciągnika»: only the CURRENT planista,
  //    enabled vehicle, journal answered, nothing pending; the resignation
  //    also needs the api's `resign.allowed`. ──────────────────────────────
  // scope: role + id pick the ONE entry point per role (planista here, the
  // edit form for opiekun/admin — D9); see `canTransferFromDetail`.
  const plannerActions = detailPlannerActions({
    viewerRole: user?.role,
    viewerId: user?.id,
    vehicle: { plannerId: vehicle.plannerId, active: vehicle.active },
    historyReady: historyQ.isSuccess,
    resign: historyQ.data?.resign,
    pending,
  });
  const pendingBadgeTitle = pending ? pendingTitle(pending) : null;
  const plannerHint: ReactNode =
    plannerActions.hint === 'pendingOther' ? (
      <span className="mt-1 text-xs text-text-sub">
        {tTransfers('resign.pendingOtherHint')}
      </span>
    ) : plannerActions.hint === 'pendingOwn' ? (
      <span className="mt-1 text-xs text-text-sub">
        {tTransfers('resign.pendingOwnHint')}{' '}
        {/* A real link (§7.9.24 D) — cancelling happens on «Moje wnioski». */}
        <Link
          href="/planista/przekazania"
          className="rounded-sm text-xs font-semibold text-brand hover:underline focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-brand/40"
        >
          {tTransfers('resign.pendingOwnLink')}
        </Link>
      </span>
    ) : null;

  const plannerValue: ReactNode = staffBadges?.noPlanner ? (
    <span className="flex flex-col items-start">
      <Badge variant="warning" title={unassignedWarning}>
        {t('unassigned.noPlanner')}
      </Badge>
      {staffBadges.consequenceUnder === 'planner' ? (
        <span className="mt-1 text-xs text-text-sub">{unassignedWarning}</span>
      ) : null}
    </span>
  ) : pendingBadgeTitle ? (
    // §17.6.3 — a pending request is visible here without scrolling down to
    // the journal; for the current planista, R3 / R4 say what that means.
    <span className="flex flex-col items-start">
      <span className="flex flex-wrap items-center gap-2">
        {plannerName}
        <TransferStatusBadge
          status="pending"
          title={
            pendingBadgeTitle.key === 'pendingTitle'
              ? tTransfers('form.pendingTitle', pendingBadgeTitle.values)
              : tTransfers('form.pendingTitleResignation')
          }
        />
      </span>
      {plannerHint}
    </span>
  ) : (
    plannerName
  );
  const assignmentRows: EntityDetailSection['rows'] = carrierAwaiting
    ? [
        {
          label: t('awaitingAssignmentRowLabel'),
          value: (
            <span className="flex flex-col items-start">
              {/* The message is visible right below — no sr-only copy. */}
              <AwaitingAssignmentBadge announce={false} />
              <span className="mt-1 text-xs text-text-sub">
                {t('awaitingAssignmentMessage')}
              </span>
            </span>
          ),
        },
      ]
    : [
        { label: f('planner'), value: plannerValue },
        {
          label: f('dispatchTeam'),
          value: (
            <TeamFieldValue
              team={vehicle.dispatchTeam}
              label={f('dispatchTeam')}
              hint={
                staffBadges?.consequenceUnder === 'team' ? unassignedWarning : undefined
              }
            />
          ),
          fullWidth: true,
        },
      ];
  const peopleRows: EntityDetailSection['rows'] = [
    hideCarrier
      ? null
      : {
          label: f('carrier'),
          value: textValue(vehicle.carrier?.name ?? vehicle.carrier?.login),
        },
    {
      label: f('opiekun'),
      value: textValue(vehicle.opiekun?.name ?? vehicle.opiekun?.login),
    },
    ...assignmentRows,
  ].filter((row): row is NonNullable<typeof row> => row !== null);

  // ── 5 + 1 + 1 sections — mirrors the VehicleSheet FormSection order ──
  const sections: EntityDetailSection[] = [
    {
      title: t('sections.identification'),
      icon: Truck,
      rows: [
        { label: f('plateNumber'), value: monoValue(vehicle.plateNumber) },
        // «Numer boczny» — the company's own name for the truck. Shown to every
        // viewer, the carrier-self viewer included (docs/32 D4 + D5: detail
        // modals keep both rows; the former carrier-self hide is gone).
        { label: f('sideNumber'), value: textValue(vehicle.sideNumber) },
        // `type` (MEGA/STD/COIL) and `euro` (V/VI) are raw enum codes — the
        // form/table render them verbatim, so do the same here.
        // §19.10.1 — a marked field shows «Do uzupełnienia» (`marked`).
        { label: f('type'), value: marked('type', textValue(vehicle.type)) },
        { label: f('euro'), value: textValue(vehicle.euro) },
        {
          label: f('certificateL'),
          value: marked('certificateL', bool(vehicle.certificateL)),
        },
      ],
    },
    {
      title: t('sections.people'),
      icon: UserCog,
      // The «Zespół» team-composition row needs full width (avatars + chips) —
      // span the whole section so the <TeamMembers> chips row isn't squeezed
      // into the value column (§6.4.2, §7.9.6).
      span: 'full',
      rows: peopleRows,
    },
    {
      title: t('sections.equipment'),
      icon: Package,
      rows: [
        // §20.9.4 — the registry device (`gpsDevice`); «—» without one.
        {
          label: f('gpsDeviceDetail'),
          value: markedAfter(
            'gpsAgreementScan',
            <GpsDeviceDetailValue device={vehicle.gpsDevice} withRegistry={canReadGps} />,
          ),
        },
        {
          label: f('agreement'),
          // Amber «Brak skanu porozumienia» soft warning (§13.2.3), non-blocking.
          value: (
            <span className="flex flex-wrap items-center gap-2">
              {bool(vehicle.agreement)}
              {vehicle.agreementScanMissing && (
                <Badge variant="warning">{t('agreementScanMissing')}</Badge>
              )}
            </span>
          ),
        },
        {
          label: f('fuelCard'),
          // Live fuel-card status badge (§13.2.3) alongside the bool.
          value: (
            <span className="flex flex-wrap items-center gap-2">
              {bool(vehicle.fuelCard)}
              {vehicle.fuelCard &&
                (vehicle.fuelCardBlocked ? (
                  <Badge variant="danger">{t('fuelCardStatus.blocked')}</Badge>
                ) : (
                  <Badge variant="success">{t('fuelCardStatus.active')}</Badge>
                ))}
            </span>
          ),
        },
      ],
    },
    {
      title: t('sections.rates'),
      icon: Banknote,
      rows: [
        { label: f('rateDe'), value: rateValue('rateDe') },
        { label: f('rateUe'), value: rateValue('rateUe') },
        { label: f('rateExport'), value: rateValue('rateExport') },
        { label: f('rateImport'), value: rateValue('rateImport') },
        // «+ opłaty drogowe» — one note under all four rates, ONLY when ticked
        // (user decision 2026-11-05: nothing is shown when it is not). `null`
        // (viewer without `vehicles.rates.read`) renders nothing either.
        ...(vehicle.ratesPlusTolls === true
          ? [
              {
                label: f('ratesPlusTolls'),
                value: (
                  <span className="font-semibold text-text">
                    {f('ratesPlusTolls')}
                  </span>
                ),
                fullWidth: true,
              },
            ]
          : []),
      ],
    },
    {
      title: t('sections.permissions'),
      icon: ShieldCheck,
      // 6 rows — too tall to pair with a sibling in the 2-col grid (§6.15).
      span: 'full',
      rows: [
        { label: f('adr'), value: bool(vehicle.adr) },
        { label: f('wasteAllowed'), value: bool(vehicle.wasteAllowed) },
        { label: f('wasteCountries'), value: listValue(vehicle.wasteCountries) },
        { label: f('gb'), value: bool(vehicle.gb) },
        { label: f('it'), value: bool(vehicle.it) },
        // §19.12.4 — `countries` («< 2 z GB / IT / FR») after the last flag.
        { label: f('fr'), value: markedAfter('countries', bool(vehicle.fr)) },
      ],
    },
    {
      title: t('sections.other'),
      icon: Info,
      rows: [
        // `lastDroveAt` = copied wall-clock-labelled-UTC `actualReturnAt` or a
        // UTC-midnight km day → UTC-pinned date helper (docs/19 #16).
        {
          label: f('lastDroveAt'),
          value: wallClockDateValue(vehicle.lastDroveAt),
        },
        { label: f('notes'), value: textValue(vehicle.notes) },
      ],
    },
  ];

  // ── Attachments — each row shows the localized category label and an
  //    «Otwórz» action that opens the document inline in a new tab. Section
  //    is rendered only when files exist. ────────────────────────────────
  if (vehicle.attachments && vehicle.attachments.length > 0) {
    sections.push({
      title: t('sections.attachments'),
      icon: FileText,
      // Attachment rows carry tall «Otwórz» buttons that need horizontal
      // room — span the full grid row (§6.15).
      span: 'full',
      rows: vehicle.attachments.map((att) => ({
        label: t(`attachmentCategory.${att.category}`),
        value: (
          <AttachmentRowValue
            vehicleId={vehicle.id}
            attachment={att}
            openLabel={t('attachmentOpen')}
            pending={isAttachmentPending(att.id)}
            onOpen={openAttachment}
          />
        ),
      })),
    });
  }

  // ── «Historia planistów» — the LAST section (§17.6.3). Omitted for the
  //    carrier and, silently, for a 403 (viewer outside U11). ─────────────
  if (historyEnabled && !historyForbidden) {
    sections.push({
      title: tTransfers('history.title'),
      icon: History,
      span: 'full',
      rows: [
        {
          label: tTransfers('history.title'),
          value: (
            <PlannerHistoryTimeline
              plate={formatVehicleLabel(vehicle)}
              history={historyQ.data}
              isLoading={historyQ.isLoading}
              error={historyQ.error}
              onRetry={() => void historyQ.refetch()}
              isRetrying={historyQ.isFetching}
              // §7.9.23 A, point 2 — shown only when the api allows it.
              onUnassign={(p) =>
                setUnassignPlanner({ id: p.id, name: p.name, login: p.login })
              }
            />
          ),
          fullWidth: true,
        },
      ],
    });
  }

  // ── Footer meta line — created / updated timestamps (§6.6) ──────────
  const meta: ReactNode = (
    <>
      {tDetail('createdAt')} {formatDateTime(vehicle.createdAt)}
      {' · '}
      {tDetail('updatedAt')} {formatDateTime(vehicle.updatedAt)}
    </>
  );

  // ── Footer: «Zrezygnuj z ciągnika» (ghost-danger, LEFT — a rare action
  //    with a heavy outcome does not take the most prominent right-most slot)
  //    and «Przekaż ciągnik» — see `plannerActions` above. ────────────────
  const showTransfer = plannerActions.transfer;
  const showResign = plannerActions.resign;
  const extraActions =
    showTransfer || showResign ? (
      <>
        {showResign ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="min-h-[44px] gap-1.5 text-danger hover:bg-danger/10 hover:text-danger sm:min-h-0"
            onClick={() => setResignOpen(true)}
          >
            <UserMinus size={14} aria-hidden="true" />
            {tTransfers('resign.button')}
          </Button>
        ) : null}
        {showTransfer ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="min-h-[44px] gap-1.5 sm:min-h-0"
            onClick={() => setRequestOpen(true)}
          >
            <ArrowLeftRight size={14} aria-hidden="true" />
            {tTransfers('request.buttonPlanista')}
          </Button>
        ) : null}
      </>
    ) : undefined;

  return (
    <>
      <EntityDetailModal
        open={open}
        onOpenChange={onOpenChange}
        // «WGM1234 · 117»: the plate first, the side number quieter.
        title={
          <VehicleLabel
            layout="inline"
            plateNumber={vehicle.plateNumber}
            sideNumber={vehicle.sideNumber}
          />
        }
        subtitle={subtitle}
        badges={badges}
        sections={sections}
        meta={meta}
        onEdit={onEdit}
        extraActions={extraActions}
        closeButtonRef={closeRef}
        closeVariant={closeVariant}
      />
      {showTransfer || requestOpen ? (
        <PlannerTransferRequestDialog
          open={requestOpen && open}
          onOpenChange={setRequestOpen}
          vehicle={{
            id: vehicle.id,
            plateNumber: vehicle.plateNumber,
            sideNumber: vehicle.sideNumber,
            carrierName: vehicle.carrier ? personName(vehicle.carrier) : null,
            plannerName: personName(vehicle.planner),
          }}
        />
      ) : null}
      {showResign || resignOpen ? (
        <PlannerResignationDialog
          open={resignOpen && open}
          onOpenChange={setResignOpen}
          vehicle={{
            id: vehicle.id,
            plateNumber: vehicle.plateNumber,
            sideNumber: vehicle.sideNumber,
            carrierName: vehicle.carrier ? personName(vehicle.carrier) : null,
            dispatchTeam: vehicle.dispatchTeam,
          }}
          activeTrip={historyQ.data?.resign.activeTrip === true}
          // The trigger leaves with R1 (now R4) — focus «Zamknij» (§7.9.24 D).
          onSubmitted={() => requestAnimationFrame(() => closeRef.current?.focus())}
          onNotCurrent={() => void reloadVehicle(vehicle.id)}
        />
      ) : null}
      {historyEnabled ? (
        <UnassignPlannerDialog
          open={open && unassignPlanner !== null}
          onOpenChange={(next) => {
            if (!next) setUnassignPlanner(null);
          }}
          vehicle={{
            id: vehicle.id,
            plateNumber: vehicle.plateNumber,
            sideNumber: vehicle.sideNumber,
            dispatchTeam: vehicle.dispatchTeam,
          }}
          planner={unassignPlanner}
          onUnassigned={() => {
            void reloadVehicle(vehicle.id);
            // The trigger left with the «Obecnie» node; the dialog's own focus
            // return lands on nothing (§22.3 precedent).
            requestAnimationFrame(() => closeRef.current?.focus());
          }}
          onStale={() => void reloadVehicle(vehicle.id)}
        />
      ) : null}
    </>
  );
}

interface AttachmentRowValueProps {
  vehicleId: string;
  attachment: VehicleAttachmentDto;
  /** Localized «Otwórz» / «Open» action label. */
  openLabel: string;
  /** `true` while this row's file is being fetched. */
  pending: boolean;
  /** The `open` callback from `useOpenBlobInTab`. */
  onOpen: (args: {
    key: string;
    fetcher: () => Promise<Blob>;
    mimeType?: string;
  }) => Promise<void>;
}

/**
 * The `value` cell of an attachment row: a ghost button that opens the file
 * inline in a new tab. Shows the file name + an external-link icon, swapped
 * for a spinner while that specific download is in flight.
 */
function AttachmentRowValue({
  vehicleId,
  attachment,
  openLabel,
  pending,
  onOpen,
}: AttachmentRowValueProps) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      disabled={pending}
      aria-busy={pending}
      aria-label={`${openLabel} — ${attachment.fileName}`}
      className="-mx-2 max-w-full justify-start font-normal"
      onClick={() =>
        void onOpen({
          key: attachment.id,
          fetcher: () =>
            downloadVehicleAttachment(vehicleId, attachment.id),
          mimeType: attachment.mimeType,
        })
      }
    >
      {pending ? (
        <Loader2 size={14} className="shrink-0 animate-spin" aria-hidden />
      ) : (
        <ExternalLink size={14} className="shrink-0" aria-hidden />
      )}
      <span className="truncate">{attachment.fileName}</span>
    </Button>
  );
}
