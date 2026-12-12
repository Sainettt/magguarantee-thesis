'use client';

// Phase 3 / redesigned Phase 6.4 — DelegationDetailModal. A thin, entity-
// specific wrapper that maps a DelegationDto into the generic
// <EntityDetailModal> props (docs/14-design-system.md §6.4.1). The generic
// shell is NOT re-implemented here.
//
// Layout (§6.4.1 + §6.4.1a lifecycle-presentation redesign 2026-07-07):
//   Header  — title = vehicle label «WGM1234 · 117» (docs/32, <VehicleLabel
//             inline) + status badge ONLY (no subtitle).
//   Block A — <RouteCard> (span:'full', fullWidth row): departure circle →
//             truck + planned-duration pill → return circle. Each end now
//             carries a reported-vs-actual date pair (§6.4.1a) — the actual
//             departure/return dates fold in HERE, not in the audit chain.
//   «Stawki» — vehicle rates strip (span:'full', fullWidth row — §6.4.1,
//             positional insert 2026-07-17 BETWEEN Block A and Block B; the
//             existing A/B/C/D letters are NOT re-lettered, it is referenced
//             by name). A 4-up tile grid of the delegation vehicle's live
//             km-guarantee rates (Stawka DE/UE/eksport/import). Two-layer
//             gate: hidden for `dyspozytor` (server ALSO scrubs the four
//             fields to null) and omitted when the vehicle is absent or all
//             four rates are null (§6.4 "empty section omitted").
//   Block B — driver + vehicle strip (span:'full', fullWidth row): driver
//             name + phone | Ciągnik (inline label, docs/32) + Naczepa <plate>.
//   Block C — «Historia statusu» (§6.4.1a): a vertical 3-step audit STEPPER
//             (registered/carrier → accepted/eksport → confirmed-in-transit/
//             weryfikator), success/border dots + «— oczekuje» pending caption.
//             Only actor + timestamp live here (operational actuals moved to A).
//   Block D — «Notatki» (§6.4.1a): its own span:'full' long-text section;
//             omitted entirely when notes is empty.
//   Footer  — «Utworzono {createdAt}» meta + «Zamknij» (read-only — no onEdit).
//
// All DelegationDto fields are accounted for (see the §6.4.1/§6.4.1a mapping).
// The §6.4.1a redesign SURFACES the real weryfikator `verifiedBy/At` stamp
// (step 3, previously never rendered) and stops mislabelling the eksport
// `readyBy/At` stamp as «Zweryfikowany». The modal width is overridden to
// `max-w-[820px]` — roomier than the base 2xl for the reported-vs-actual date
// pairs + stepper, but still narrower than the dense 2-column field grids that
// the default `max-w-5xl` width exists for.
//
// Read-only consumer everywhere (carrier list, planista/dyspozytor Wyjazdy
// rows) — no `onEdit` is passed, so the footer shows only «Zamknij» (§6.6).
//
// docs/14 §22.2–§22.3 (docs/33 stage 5a, 2026-11-06):
//   Header  — + the U1 «Anulowany automatycznie» badge variant and the
//             <DelegationFlags> chips.
//   «Gwarancja i terminy» — NEW first body block (ShieldCheck), only when it
//             has a row: auto-cancel, restored, «< 48 h», «Bez GPS», «Po
//             terminie przerwy» (internal only) as full sentences.
//   Block B — internal only: «GPS {number}» of the departure snapshot.
//   Block C — + the cancel / restore steps (who / when; «System» for the
//             auto-cancel); a cancelled wyjazd draws no «— oczekuje» steps.
//   Footer  — «Przywróć» (admin, `delegations.restore`, only an auto-cancelled
//             never-restored wyjazd) → <RestoreDelegationDialog>; on success
//             the card stays open on the answered DTO, focus on «Zamknij».
// `audience` (default `'carrier'`, U6) — internal lists pass `'internal'`.
//
// docs/42 stage 7 (docs/14 §27.13): `carrierContact` — OPT-IN, a node placed
// under the carrier's auto-cancel note («Jeśli to pomyłka, skontaktuj się z
// opiekunem.»). Only the carrier's «Wyjazdy» passes <ContactOpiekunLink>;
// omitted → the card exactly as before.

import {
  AlertTriangle,
  Banknote,
  ClipboardCheck,
  Gauge,
  RotateCcw,
  ShieldCheck,
  StickyNote,
  Truck,
  User,
  Users,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRef, useState, type ReactNode } from 'react';
import type {
  DelegationDto,
  VehicleDispatchTeamDto,
} from '@magguarantee/shared';

import { CarrierArchivedBadge } from '@/components/carriers/CarrierArchivedBadge';
import { DelegationFlags } from '@/components/delegations/DelegationFlags';
import {
  DelegationGuaranteeNotice,
  hasGuaranteeNotice,
} from '@/components/delegations/DelegationGuaranteeNotice';
import { DelegationKmCalendar } from '@/components/delegations/DelegationKmCalendar';
import { DelegationStatusBadge } from '@/components/delegations/DelegationStatusCell';
import { RestoreDelegationDialog } from '@/components/delegations/RestoreDelegationDialog';
import { RouteCard } from '@/components/delegations/RouteCard';
import { TeamMembers } from '@/components/teams/TeamMembers';
import { Button } from '@/components/ui/Button';
import {
  EntityDetailModal,
  type EntityDetailRow,
  type EntityDetailSection,
} from '@/components/ui/EntityDetailModal';
import { textValue } from '@/components/ui/entity-detail-values';
import { VehicleLabel } from '@/components/vehicles/VehicleLabel';
import {
  delegationHistorySteps,
  gpsStripNumber,
  showRestoreAction,
  type DelegationFlagsAudience,
  type DelegationHistoryStep,
  type DelegationHistoryStepKind,
  type DelegationHistoryTone,
} from '@/lib/delegations/delegationFlags';
import { formatDateTime, formatEur } from '@/lib/format/numbers';
import { useCan } from '@/lib/hooks/useCan';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  delegation: DelegationDto | null;
  /**
   * Who reads the card (docs/14 U6). Default `'carrier'`: no «Po terminie
   * przerwy», no GPS device number. Internal lists pass `'internal'`. The
   * carrier-only chip «Powrót opóźniony» needs an explicit `'carrier'`.
   */
  audience?: DelegationFlagsAudience;
  /** `{hours}` of the «< 48 h» texts — the carrier's eligibility threshold. */
  minNoticeHours?: number;
  /**
   * OPT-IN (docs/14 §27.13): under the carrier's auto-cancel note of
   * «Gwarancja i terminy». Omitted → nothing there, as before.
   */
  carrierContact?: ReactNode;
}

/**
 * Reads the CURRENT dispatch team off the delegation's vehicle (resolved live
 * by `vehicleId`, not a delegation-time snapshot — §7.9.7).
 *
 * The `DelegationDto.vehicle` mini-shape is `{ id, plateNumber }` TODAY — it
 * does NOT yet carry `dispatchTeam`. This narrows for the field defensively so
 * the «ZESPÓŁ PROWADZĄCY» block lights up the instant api-agent widens the
 * delegation vehicle mini with `dispatchTeam` (additive, non-sensitive), and
 * stays absent (`undefined`) until then. See the report's api follow-up.
 */
function readVehicleDispatchTeam(
  delegation: DelegationDto,
): VehicleDispatchTeamDto | null | undefined {
  const vehicle = delegation.vehicle as
    | { dispatchTeam?: VehicleDispatchTeamDto | null }
    | null;
  return vehicle?.dispatchTeam;
}

const STRIP_MINI_LABEL =
  'text-[11px] font-semibold uppercase tracking-[0.08em] text-text-sub';

/**
 * The driver + vehicle strip (§6.4.1 Block B). Driver name + phone on the left
 * (where the driver lives now that it's out of the header), vehicle label +
 * «Naczepa {plate}» on the right. Lives inline — not catalogue-worthy.
 */
function DriverVehicleStrip({
  delegation,
  audience,
}: {
  delegation: DelegationDto;
  audience: DelegationFlagsAudience;
}) {
  const tForm = useTranslations('carrier.delegations.form');
  const tStrip = useTranslations('carrier.delegations.strip');

  const driverFullName = delegation.driver
    ? `${delegation.driver.firstName} ${delegation.driver.lastName}`.trim()
    : delegation.driverNameSnapshot;
  // §22.2 Block B — the GPS device of the departure snapshot, internal only.
  // No snapshot → nothing here (the «Bez GPS» chip already says it).
  const gpsNumber = gpsStripNumber(delegation, audience);

  // No own border/padding — fills the shell's section card (§6.20 pattern),
  // same as <RouteCard>. The section header supplies the label.
  return (
    <div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {/* Driver half */}
        <div className="flex items-center gap-3">
          <span
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-input text-text-sub"
            aria-hidden="true"
          >
            <User size={18} />
          </span>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-text">
              {driverFullName?.trim() || '—'}
            </p>
            <p className="truncate font-mono text-xs text-text-sub">
              {delegation.driverPhoneSnapshot?.trim() || '—'}
            </p>
          </div>
        </div>

        {/* Vehicle half */}
        <div className="flex flex-col gap-1.5 sm:items-end sm:text-right">
          <div className="flex items-baseline gap-2 sm:flex-row-reverse">
            {/* The plate first, the side number quieter (inline). */}
            {delegation.vehicle ? (
              <VehicleLabel
                layout="inline"
                className="text-text"
                plateNumber={delegation.vehicle.plateNumber}
                sideNumber={delegation.vehicle.sideNumber}
              />
            ) : (
              <span className="font-semibold text-text">—</span>
            )}
            <span className={STRIP_MINI_LABEL}>{tForm('vehicle')}</span>
          </div>
          <span className="font-mono text-sm text-text-sub">
            {tStrip('trailer', {
              plate: delegation.trailer?.plateNumber ?? '—',
            })}
          </span>
          {gpsNumber ? (
            <span className="font-mono text-xs text-text-sub">
              {tStrip('gps', { number: gpsNumber })}
            </span>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/**
 * The «Stawki» rates strip (§6.4.1 — positional insert between Block A «Trasa»
 * and Block B «Pojazd i kierowca», 2026-07-17). A 4-up tile grid of the
 * delegation vehicle's LIVE km-guarantee rates (Stawka DE/UE/eksport/import),
 * EUR-formatted with `formatEur` (renders its own em-dash for null). Reuses the
 * §6.15 vehicle «Stawki» presentation (icon + i18n) on the delegation surface.
 *
 * Fields come straight off the shared `DelegationDto.vehicle` mini (which now
 * carries the four rates) — NO defensive cast. Role/data gating (dyspozytor-omit
 * + at-least-one-non-null) lives at the call site; this only renders. Fills the
 * shell's section card (§6.20 pattern) — no own border/padding, same as the
 * other fullWidth strips.
 */
function RatesStrip({
  vehicle,
}: {
  vehicle: NonNullable<DelegationDto['vehicle']>;
}) {
  const tField = useTranslations('vehicles.fields');

  const tiles: { label: string; value: number | null }[] = [
    { label: tField('rateDe'), value: vehicle.rateDe },
    { label: tField('rateUe'), value: vehicle.rateUe },
    { label: tField('rateExport'), value: vehicle.rateExport },
    { label: tField('rateImport'), value: vehicle.rateImport },
  ];

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        {tiles.map((tile) => (
          <div key={tile.label} className="flex flex-col gap-1">
            <span className={STRIP_MINI_LABEL}>{tile.label}</span>
            {/* Mirrors VehicleDetailModal's `rateValue` helper — formatEur +
                tabular-nums so values align across the strip. */}
            <span className="text-sm font-semibold tabular-nums text-text">
              {formatEur(tile.value)}
            </span>
          </div>
        ))}
      </div>
      {/* «+ opłaty drogowe» — ONE note for all four tiles, only when ticked
          (2026-11-05); `false` and the dyspozytor-scrubbed `null` show nothing. */}
      {vehicle.ratesPlusTolls === true && (
        <span className="text-sm font-semibold text-text">
          {tField('ratesPlusTolls')}
        </span>
      )}
    </div>
  );
}

/** Label key (`carrier.delegations.audit.*`) of each history step. */
const STEP_LABEL_KEY: Record<DelegationHistoryStepKind, string> = {
  registered: 'registeredBy',
  readied: 'readiedBy',
  confirmedInTransit: 'confirmedInTransit',
  cancelledAuto: 'autoCancelled',
  cancelledManual: 'cancelledBy',
  restored: 'restoredBy',
};

/** Dot colour per step tone (§22.2: cancel `bg-danger`, restore `bg-info`). */
const STEP_DOT: Record<DelegationHistoryTone, string> = {
  success: 'bg-success',
  danger: 'bg-danger',
  info: 'bg-info',
  pending: 'bg-border',
};

/**
 * «Historia statusu» — the delegation lifecycle audit chain (§6.4.1a Block C),
 * rendered as a vertical stepper. The ordering carries meaning, so this is a
 * stepper, NOT a two-column <dl>.
 *
 * Per step: a status dot on a hairline spine, then the action label + actor
 * name, and a right-aligned timestamp. Steps not reached yet render greyed with
 * a «— oczekuje» caption (the chain communicates progress). Step 1
 * (`reportedAt`) is always populated.
 *
 * docs/14 §22.2 / U13 (docs/33): the cancel and restore events are steps too —
 * «Anulowany automatycznie» by «System», «Anulowany przez» {who} (unknown →
 * «—»), «Przywrócony przez» {admin}; every event in time order, then the steps
 * not reached yet. A cancelled wyjazd draws no pending steps — they will not
 * come. The steps come from `delegationHistorySteps` (lib/delegations).
 *
 * Presentation-only + role-neutral: shared read-only across carrier / planista /
 * dyspozytor / eksport / weryfikator; no role gains or loses visibility.
 */
function StatusHistoryStepper({ steps }: { steps: DelegationHistoryStep[] }) {
  const tAudit = useTranslations('carrier.delegations.audit');

  return (
    <ol className="flex flex-col">
      {steps.map((step, i) => {
        const done = step.at != null;
        const isLast = i === steps.length - 1;
        const actorName = !done
          ? null
          : step.actor === 'system'
            ? tAudit('system')
            : (step.actor?.name ?? step.actor?.login);

        return (
          <li key={step.kind} className="flex gap-3">
            {/* Spine — dot + connecting hairline to the next step. */}
            <div className="flex flex-col items-center">
              <span
                className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${STEP_DOT[step.tone]}`}
                aria-hidden="true"
              />
              {!isLast && (
                <span
                  className="w-px flex-1 bg-border"
                  aria-hidden="true"
                />
              )}
            </div>

            {/* Action label + actor | right-aligned timestamp. Trailing gap on
                all but the last step keeps the spine hairline running between
                dots without dangling space after the final step. */}
            <div
              className={`flex min-w-0 flex-1 items-start justify-between gap-3 ${
                isLast ? '' : 'pb-4'
              }`}
            >
              <div className="min-w-0">
                <p
                  className={`text-sm font-medium ${
                    done ? 'text-text' : 'text-text-sub'
                  }`}
                >
                  {tAudit(STEP_LABEL_KEY[step.kind])}
                </p>
                {done ? (
                  <p className="truncate text-xs text-text-sub">
                    {actorName || '—'}
                  </p>
                ) : (
                  <p className="text-xs text-text-sub">{tAudit('pending')}</p>
                )}
              </div>
              {done && (
                <span className="shrink-0 whitespace-nowrap text-xs tabular-nums text-text-sub">
                  {formatDateTime(step.at)}
                </span>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

export function DelegationDetailModal({
  open,
  onOpenChange,
  delegation: delegationProp,
  audience: audienceProp,
  minNoticeHours,
  carrierContact,
}: Props) {
  // U6 — the carrier rules unless an internal list says otherwise. The chips
  // get the prop as passed: only an explicit `'carrier'` shows «Powrót
  // opóźniony» (docs/42 stage 3, §27.6) — never a card of an internal screen.
  const audience: DelegationFlagsAudience = audienceProp ?? 'carrier';
  const t = useTranslations('carrier.delegations');
  const tSections = useTranslations('carrier.delegations.sections');
  const tAudit = useTranslations('carrier.delegations.audit');
  const tRestore = useTranslations('carrier.delegations.restore');
  const tDetail = useTranslations('entityDetail');
  const tKmCal = useTranslations('delegation.kmCalendar');
  const tTeam = useTranslations('team');
  const tRates = useTranslations('vehicles.sections');
  // Viewer permission — drives the «Stawki» UI gate (§6.4.1). Called
  // unconditionally at the top (rules-of-hooks safe), before the null bail
  // below. False while `/auth/me` loads.
  const canReadRates = useCan('vehicles.rates.read');
  // §22.3 — «Przywróć» is admin-only (`delegations.restore`).
  const canRestore = useCan('delegations.restore');

  // §22.3 — after «Przywróć» the card stays open on the api's answer. The
  // callers pass a row snapshot that does not change (and may even drop out
  // of a filtered list), so the answered DTO is kept here and wins while it
  // is the same wyjazd and not older than the prop.
  const [restored, setRestored] = useState<DelegationDto | null>(null);
  const [restoreOpen, setRestoreOpen] = useState(false);
  const closeRef = useRef<HTMLButtonElement | null>(null);

  const delegation =
    restored &&
    delegationProp &&
    restored.id === delegationProp.id &&
    restored.updatedAt >= delegationProp.updatedAt
      ? restored
      : delegationProp;

  // The modal is only rendered with a target; bail defensively so the hooks
  // above still run unconditionally (rules-of-hooks safe).
  if (!delegation) return null;

  // ── «Stawki» visibility gate (§6.4.1 — two conditions, both required) ────
  //   1. Viewer permission `vehicles.rates.read`: every delegation-reading
  //      role holds it EXCEPT dyspozytor (whose rates the server ALSO scrubs
  //      to null — this is the 2nd layer).
  //   2. Data: a resolvable vehicle AND at least one non-null rate (per §6.4
  //      "empty section omitted" — no all-em-dash block). Read straight off the
  //      shared mini — no defensive cast (unlike `readVehicleDispatchTeam`,
  //      which predated its field).
  const ratesVehicle = delegation.vehicle;
  const showRates =
    canReadRates &&
    ratesVehicle != null &&
    (ratesVehicle.rateDe != null ||
      ratesVehicle.rateUe != null ||
      ratesVehicle.rateExport != null ||
      ratesVehicle.rateImport != null);

  // ── Header badge row — the status badge + the chips, like the list
  //    column (§22.2). No subtitle (the driver moved into Block B — §6.4.1). ──
  const badges: ReactNode = (
    <>
      <DelegationStatusBadge delegation={delegation} />
      <DelegationFlags
        delegation={delegation}
        audience={audienceProp}
        minNoticeHours={minNoticeHours}
      />
      {/* docs/14 §19.17.6 — the card names no carrier, so the mark of an
          archived one (docs/39) joins the badge row; its title says whose. */}
      {delegation.carrierArchived ? <CarrierArchivedBadge /> : null}
    </>
  );

  // ── Sections — all span:'full' so the body is a single column ──────────
  const sections: EntityDetailSection[] = [
    // «Gwarancja i terminy» (§22.2) — FIRST in the body, above «Trasa», only
    // when it has at least one row. Full sentences of the badge / chips (U7).
    ...(hasGuaranteeNotice(delegation, audience)
      ? [
          {
            title: tSections('guarantee'),
            icon: ShieldCheck,
            span: 'full',
            rows: [
              {
                label: tSections('guarantee'),
                value: (
                  <DelegationGuaranteeNotice
                    delegation={delegation}
                    audience={audience}
                    canRestore={canRestore}
                    minNoticeHours={minNoticeHours}
                    carrierContact={carrierContact}
                  />
                ),
                fullWidth: true,
              },
            ],
          } satisfies EntityDetailSection,
        ]
      : []),
    // Block A — RouteCard (fullWidth row in a full-span section).
    {
      title: tSections('route'),
      icon: Truck,
      span: 'full',
      rows: [
        {
          label: tSections('route'),
          value: <RouteCard delegation={delegation} />,
          fullWidth: true,
        },
      ],
    },
    // «Stawki» — vehicle rates strip (§6.4.1, positional insert 2026-07-17
    // BETWEEN Block A «Trasa» and Block B «Pojazd i kierowca»; A/B/C/D letters
    // are NOT re-numbered — referenced by name). A full-span section holding a
    // single fullWidth 4-up tile strip. Spread-in only when `showRates` (the
    // dyspozytor-omit + at-least-one-rate gate above), preserving this position
    // — NOT pushed to the end. `showRates && ratesVehicle` narrows the vehicle
    // to non-null for <RatesStrip> with no cast.
    ...(showRates && ratesVehicle
      ? [
          {
            title: tRates('rates'),
            icon: Banknote,
            span: 'full',
            rows: [
              {
                label: tRates('rates'),
                value: <RatesStrip vehicle={ratesVehicle} />,
                fullWidth: true,
              },
            ],
          } satisfies EntityDetailSection,
        ]
      : []),
    // Block B — driver + vehicle strip (fullWidth row in a full-span section).
    {
      title: tSections('vehicleAndDriver'),
      icon: User,
      span: 'full',
      rows: [
        {
          label: tSections('vehicleAndDriver'),
          value: (
            <DriverVehicleStrip delegation={delegation} audience={audience} />
          ),
          fullWidth: true,
        },
      ],
    },
    // Block C — «Historia statusu» lifecycle audit chain (§6.4.1a). A vertical
    // stepper (registered → accepted/eksport → confirmed-in-transit/weryfikator),
    // NOT a flat <dl>: the ordering carries meaning. Operational actuals
    // (`actualReturnAt`, `actualDepartureAt`) now live in the RouteCard above —
    // only actor + timestamp stamps live here. The three stamps are ALL genuine
    // datetimes → `dateTimeValue` (inside the stepper). `createdAt`/`updatedAt`
    // stay in the footer meta line — they are NOT stepper rows (§6.4.1a).
    {
      title: tSections('audit'),
      icon: ClipboardCheck,
      span: 'full',
      rows: [
        {
          label: tSections('audit'),
          // Lifecycle: registered (carrier, `reportedAt` — always set) →
          // «Zaakceptowany (eksport)» (the readyBy/At stamp) → confirmed in
          // transit (the weryfikator's verifiedBy/At), plus the cancel /
          // restore events (§22.2) — ordered by `delegationHistorySteps`.
          value: (
            <StatusHistoryStepper steps={delegationHistorySteps(delegation)} />
          ),
          // Bespoke stepper block spans the section, no label gutter (§6.20).
          fullWidth: true,
        },
        // «Nr zlecenia ze spedu» — the SpedTrans order number captured by
        // eksport at the załadowany (readyBy) step above. A plain labelled
        // field, rendered only when present (per §6.4 "empty section omitted").
        ...(delegation.spedOrderNumber
          ? [
              {
                label: tAudit('spedOrderNumber'),
                value: textValue(delegation.spedOrderNumber),
              } satisfies EntityDetailRow,
            ]
          : []),
      ],
    },
  ];

  // Block D — «Notatki» (§6.4.1a). Its own `span:'full'` long-text section
  // (§6.20). Omitted entirely when notes is empty (per §6.4 "empty section
  // omitted") — no dangling «Notatki: —».
  if (delegation.notes?.trim()) {
    sections.push({
      title: tSections('notes'),
      icon: StickyNote,
      span: 'full',
      rows: [
        {
          // sr-only <dt> caption for SR users; the section header carries the
          // visible «Notatki» label (§6.20 fullWidth long-text).
          label: tSections('notes'),
          value: textValue(delegation.notes),
          fullWidth: true,
        },
      ],
    });
  }

  // Block D — «Przebieg w trakcie wyjazdu» km-calendar (§7.7.9). A 4th body
  // section, fullWidth, AFTER «STATUS I AUDYT». Omitted entirely when the
  // delegation has no resolvable vehicle (per §6.4 "empty section omitted").
  // When a vehicle IS attached but no km rows fall in the window, the calendar
  // renders all-`empty` tiles + a «brak danych» caption (handled inside the
  // component) — informative, so it is shown rather than omitted. The km query
  // lives inside <DelegationKmCalendar>, gated on the vehicleId, so non-carrier
  // contexts (planista/dyspozytor reusing this modal) get the same read-only
  // window without extra wiring and without breaking those contexts.
  if (delegation.vehicleId) {
    sections.push({
      title: tKmCal('title'),
      icon: Gauge,
      span: 'full',
      rows: [
        {
          label: tKmCal('title'),
          value: <DelegationKmCalendar delegation={delegation} />,
          fullWidth: true,
        },
      ],
    });
  }

  // Block E — «ZESPÓŁ PROWADZĄCY» (§7.9.7). A `span:'full'` block AFTER the
  // km-calendar, so the reading order ends with "who is steering this trip".
  // The header deliberately mirrors the Google Chat trip-notification heading.
  //
  // Shows the CURRENT `Vehicle.dispatchTeam` (live, not a snapshot). Omitted
  // entirely when there is no resolvable vehicle (per §6.4 "empty section
  // omitted"). When the vehicle exists but carries no team → the «Brak zespołu
  // dyspozytorów» amber box.
  //
  // NOTE: until the DelegationDto vehicle mini is widened with `dispatchTeam`
  // (api follow-up), `currentTeam` is `undefined` and the block is omitted —
  // it lights up automatically once the field lands. When the field IS present
  // but `null`, the "no team" amber box renders.
  const currentTeam = delegation.vehicleId
    ? readVehicleDispatchTeam(delegation)
    : undefined;
  if (delegation.vehicleId && currentTeam !== undefined) {
    sections.push({
      title: tTeam('leadingTeamHeader'),
      icon: Users,
      span: 'full',
      rows: [
        {
          label: tTeam('leadingTeamHeader'),
          value: currentTeam ? (
            <TeamMembers team={currentTeam} variant="list" size="md" />
          ) : (
            <div className="inline-flex items-center gap-1.5 rounded-md border border-warning/40 bg-warning/10 px-2 py-1 text-xs font-bold text-warning">
              <AlertTriangle size={12} aria-hidden="true" />
              {tTeam('noTeam')}
            </div>
          ),
          fullWidth: true,
        },
        // Planista — the snapshot of the trip period (docs/29 R5,
        // `delegation.planner`), NOT the vehicle's live planista: after a
        // transfer a `w_trasie` trip is still led by the previous one (R6).
        // When they differ, one quiet line names who plans the vehicle now
        // (docs/14 §17.8) — otherwise that case would look like an error.
        {
          label: tTeam('planista'),
          value: (() => {
            const tripPlanner = delegation.planner;
            const nowPlanner = delegation.vehicle?.planner ?? null;
            const showNow =
              tripPlanner !== null &&
              nowPlanner !== null &&
              tripPlanner.id !== nowPlanner.id;
            return (
              <span className="flex flex-col gap-0.5">
                <span>{textValue(tripPlanner?.name ?? tripPlanner?.login)}</span>
                {showNow ? (
                  <span className="text-xs text-text-sub">
                    {tTeam('planistaNow', {
                      name: nowPlanner.name ?? nowPlanner.login,
                    })}
                  </span>
                ) : null}
              </span>
            );
          })(),
        },
        // Eksport grouped with the dispatchers — the staff steering this outing.
        // Same person shown as «Zweryfikowany przez» above (readyBy).
        {
          label: tTeam('eksport'),
          value: textValue(
            delegation.readyBy?.name ?? delegation.readyBy?.login,
          ),
        },
      ],
    });
  }

  // ── Footer meta line — created / updated timestamps (§6.6) ──────────
  const meta: ReactNode = (
    <>
      {tDetail('createdAt')} {formatDateTime(delegation.createdAt)}
      {' · '}
      {tDetail('updatedAt')} {formatDateTime(delegation.updatedAt)}
    </>
  );

  // ── Footer action — «Przywróć» (§22.3, U8): admin with
  //    `delegations.restore`, auto-cancelled and never restored. Only here,
  //    never in a table row. The card stays read-only for everyone else. ────
  const restoreAction = showRestoreAction(delegation, canRestore) ? (
    <Button
      type="button"
      size="sm"
      className="min-h-[44px] gap-1.5 sm:min-h-0"
      onClick={() => setRestoreOpen(true)}
    >
      <RotateCcw size={14} aria-hidden="true" />
      {tRestore('action')}
    </Button>
  ) : undefined;

  const handleRestored = (dto: DelegationDto) => {
    setRestored(dto);
    // The «Przywróć» button is gone with the new status; the dialog's own
    // focus return lands on nothing, so hand focus to «Zamknij» (§22.3) once
    // the dialog has unmounted.
    requestAnimationFrame(() => closeRef.current?.focus());
  };

  return (
    <>
      <EntityDetailModal
        open={open}
        onOpenChange={(next) => {
          // A closing card never leaves the restore dialog armed for the next open.
          if (!next) setRestoreOpen(false);
          onOpenChange(next);
        }}
        closeButtonRef={closeRef}
        extraActions={restoreAction}
        // Single-column route view: ~820px — roomier than the base 2xl for the
        // reported-vs-actual date pairs + stepper, but still narrower than the
        // dense 2-col field grids the default `max-w-5xl` exists for (§6.4.1).
        className="max-w-[820px]"
        // «WGM1234 · 117»: the plate first, the side number quieter.
        title={
          delegation.vehicle ? (
            <VehicleLabel
              layout="inline"
              plateNumber={delegation.vehicle.plateNumber}
              sideNumber={delegation.vehicle.sideNumber}
            />
          ) : (
            t('title')
          )
        }
        // Subtitle omitted — the driver moved into Block B (§6.4.1 header change).
        subtitle={undefined}
        badges={badges}
        sections={sections}
        meta={meta}
      />
      {restoreAction || restoreOpen ? (
        <RestoreDelegationDialog
          open={restoreOpen && open}
          onOpenChange={setRestoreOpen}
          delegation={delegation}
          onRestored={handleRestored}
        />
      ) : null}
    </>
  );
}
