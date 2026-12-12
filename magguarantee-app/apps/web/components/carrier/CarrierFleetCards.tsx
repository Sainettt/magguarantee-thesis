'use client';

// «Flota» on a phone (docs/14 §27.10, docs/42 stage 4 — decision 13): the
// cards of the three tabs, from the same rows as the tables of
// <CarrierFleetPanel> (<ResponsiveList>). READ-ONLY like the tables: the
// card's title opens the same view modal as the row click (<ListCard>
// anatomy, §27.6); the only other control is the driver's `tel:` link.
//
// | Tab       | Line 1                                   | Line 2                 | Line 3        | Line 4                               |
// |-----------|------------------------------------------|------------------------|---------------|--------------------------------------|
// | Ciągniki  | plate · side no. + status + marks        | type · EURO · ADR · fuel card | GB / IT / FR | «Ostatni przejazd {date}» · «Porozumienie: …» |
// | Naczepy   | plate + type, status + «czeka…» mark     | shortfall / mats marks | —             | —                                    |
// | Kierowcy  | name, «czeka…» mark + status             | `tel:` link            | —             | —                                    |
//
// The cell pieces the tables share (the tractor's status badge and marks, the
// porozumienie cell, the fuel card, the active badge, the trailer marks and
// type) are exported from here and used by the table columns too, so a row and
// its card cannot drift apart.
//
// docs/42 stage 6 (docs/14 §27.10, P9): the tractor's status badge is the
// carrier's (`audience="carrier"` — «Stoi od 29+ dni», never «Do usunięcia»);
// the watchdog column is «Porozumienie» (`carrier.fleet.porozumienie.*`,
// never `guarantee.fleet.*`, which the opiekun reads): `ok_active` reads
// «W trasie / zgłoszony», `inactive` «Nieaktywne», the countdown chip as it is.

import { CircleCheck, PencilLine, Phone } from 'lucide-react';
import { useTranslations } from 'next-intl';
import {
  formatVehicleLabel,
  type DriverDto,
  type GuaranteeComplianceItem,
  type TrailerDto,
  type VehicleDto,
} from '@magguarantee/shared';

import { GuaranteeCountdownBadge } from '@/components/carrier/GuaranteeCountdownBadge';
import { VehicleStatusBadge } from '@/components/carrier/VehicleStatusBadge';
import { PermitCell } from '@/components/fleet/PermitCell';
import { RecordUnavailableBadge } from '@/components/fleet/RecordUnavailableBadge';
import { showsRecordUnavailable } from '@/components/fleet/recordUnavailableModel';
import { SecuringShortfallBadge } from '@/components/trailers/SecuringShortfall';
import { Badge } from '@/components/ui/Badge';
import { AwaitingAssignmentBadge } from '@/components/vehicles/AwaitingAssignmentBadge';
import { VehicleLabel } from '@/components/vehicles/VehicleLabel';
import { formatWallClockDate } from '@/lib/format/numbers';
import { telHref } from '@/lib/format/telHref';
import { showMatsHint } from '@/lib/trailers/carrierMatsDialog';

import { ListCard, ListCardActions, ListCardOpenButton } from './ListCard';

// ── Shared cell pieces (table + card) ───────────────────────────────────────

/**
 * The tractor's marks after its label: «Brak skanu porozumienia», «czeka na
 * uzupełnienie danych w myfloat» (§19.13.3, first of the two waits — BR1),
 * «Czeka na przypisanie» (§7.9.22 C).
 */
export function CarrierVehicleMarks({ vehicle }: { vehicle: VehicleDto }) {
  const tVeh = useTranslations('vehicles');
  return (
    <>
      {vehicle.agreementScanMissing && (
        <Badge variant="warning">{tVeh('agreementScanMissing')}</Badge>
      )}
      {showsRecordUnavailable(vehicle) && <RecordUnavailableBadge kind="vehicle" />}
      {vehicle.awaitingAssignment && <AwaitingAssignmentBadge />}
    </>
  );
}

/**
 * The tractor's status badge in the carrier's words (§27.10) — the table's
 * «Status» column and line 1 of the card.
 */
export function CarrierVehicleStatus({ vehicle }: { vehicle: VehicleDto }) {
  return (
    <VehicleStatusBadge
      status={vehicle.lifecycleStatus}
      daysSinceReturn={vehicle.daysSinceReturn}
      audience="carrier"
    />
  );
}

/** The fuel card's state; nothing without a card. */
export function CarrierFuelCardBadge({ vehicle }: { vehicle: VehicleDto }) {
  const tVeh = useTranslations('vehicles');
  if (!vehicle.fuelCard) return null;
  return vehicle.fuelCardBlocked ? (
    <Badge variant="danger">{tVeh('fuelCardStatus.blocked')}</Badge>
  ) : (
    <Badge variant="success">{tVeh('fuelCardStatus.active')}</Badge>
  );
}

/**
 * The porozumienie-watchdog cell (§12.3, §27.10): «—» for a tractor outside
 * the porozumienie, calm text for `inactive` («Nieaktywne») and `ok_active`
 * («W trasie / zgłoszony» — a trip that stops the counter is on the road or
 * reported, P9), the countdown chip for `counting` / `violated`. The text
 * size follows the host (table row / card line).
 */
export function CarrierPorozumienieCell({ item }: { item: GuaranteeComplianceItem | undefined }) {
  const t = useTranslations('carrier.fleet.porozumienie');
  if (!item) return <span className="text-text-sub">—</span>;
  if (item.state === 'inactive') {
    return <span className="text-text-sub">{t('inactive')}</span>;
  }
  if (item.state === 'ok_active') {
    return (
      <span className="inline-flex items-center gap-1 whitespace-nowrap text-success-dark dark:text-success">
        <CircleCheck size={14} aria-hidden="true" />
        {t('okActive')}
      </span>
    );
  }
  // counting / violated → worded countdown chip (its own tone).
  return <GuaranteeCountdownBadge daysLeft={item.daysLeft ?? 0} />;
}

/** «Aktywny» / «Nieaktywny» of a driver or a trailer. */
export function ActiveStatusBadge({ active }: { active: boolean }) {
  const tCommon = useTranslations('common');
  return active ? (
    <Badge variant="success">{tCommon('active')}</Badge>
  ) : (
    <Badge variant="muted">{tCommon('inactive')}</Badge>
  );
}

/** «[SC] name», the name, or «—». */
export function trailerTypeText(trailer: TrailerDto): string {
  return trailer.trailerType?.shortCode
    ? `[${trailer.trailerType.shortCode}] ${trailer.trailerType.name}`
    : (trailer.trailerType?.name ?? '—');
}

/**
 * The trailer's marks after the «czeka…» badge: the red securing shortfall
 * (§13.4.1) and «Uzupełnij maty» (§19.14.3 — info, not a block).
 */
export function CarrierTrailerMarks({
  trailer,
  canWriteMats,
}: {
  trailer: TrailerDto;
  canWriteMats: boolean;
}) {
  const tMats = useTranslations('trailers.carrierMats');
  return (
    <>
      <SecuringShortfallBadge trailer={trailer} />
      {showMatsHint(trailer, canWriteMats) && (
        <Badge variant="info" className="gap-1 whitespace-nowrap">
          <PencilLine size={11} aria-hidden />
          {tMats('hint')}
        </Badge>
      )}
    </>
  );
}

/** GB / IT / FR as a chip: the code, a check or a dash; «GB: Tak / Nie» to a screen reader. */
function PermitChip({ code, value }: { code: string; value: boolean | null | undefined }) {
  const tCommon = useTranslations('common');
  return (
    <li className="inline-flex items-center gap-1 rounded-md border border-border px-1.5 py-0.5 text-xs font-medium text-text">
      <span aria-hidden="true">{code}</span>
      <PermitCell value={value} label={`${code}: ${tCommon('yes')}`} />
      {value ? null : <span className="sr-only">{`${code}: ${tCommon('no')}`}</span>}
    </li>
  );
}

// ── Cards ───────────────────────────────────────────────────────────────────

export function CarrierVehicleCard({
  vehicle,
  guarantee,
  onOpen,
}: {
  vehicle: VehicleDto;
  /** The tractor's watchdog row of `GET /guarantee-compliance/me`, if guaranteed. */
  guarantee: GuaranteeComplianceItem | undefined;
  onOpen: () => void;
}) {
  const tA11y = useTranslations('fleet.a11y');
  const tCols = useTranslations('carrier.fleet.vehicles.columns');
  const tPorozumienie = useTranslations('carrier.fleet.porozumienie');
  return (
    <ListCard>
      <div className="flex items-start justify-between gap-3">
        <ListCardOpenButton
          onClick={onOpen}
          ariaLabel={tA11y('showDetails', { name: formatVehicleLabel(vehicle) })}
        >
          <VehicleLabel
            layout="inline"
            plateNumber={vehicle.plateNumber}
            sideNumber={vehicle.sideNumber}
          />
        </ListCardOpenButton>
        <div className="flex flex-wrap justify-end gap-1.5">
          <CarrierVehicleStatus vehicle={vehicle} />
          <CarrierVehicleMarks vehicle={vehicle} />
        </div>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-sm text-text-sub">
        <span>{vehicle.type ?? '—'}</span>
        {vehicle.euro ? <Badge variant="muted">{vehicle.euro}</Badge> : null}
        {vehicle.adr ? <Badge variant="warning">ADR</Badge> : null}
        <CarrierFuelCardBadge vehicle={vehicle} />
      </div>

      <ul role="list" className="mt-2 flex flex-wrap gap-1.5">
        <PermitChip code={tCols('gb')} value={vehicle.gb} />
        <PermitChip code={tCols('it')} value={vehicle.it} />
        <PermitChip code={tCols('fr')} value={vehicle.fr} />
      </ul>

      <div className="mt-2 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-text-sub">
        <span>
          {tCols('lastDroveAt')}{' '}
          <span className="tabular-nums text-text">{formatWallClockDate(vehicle.lastDroveAt)}</span>
        </span>
        <span aria-hidden="true">·</span>
        <span className="inline-flex items-center gap-1">
          {tPorozumienie('column')}: <CarrierPorozumienieCell item={guarantee} />
        </span>
      </div>
    </ListCard>
  );
}

export function CarrierTrailerCard({
  trailer,
  canWriteMats,
  onOpen,
}: {
  trailer: TrailerDto;
  /** `fleet.carrier_fields.write` — «Uzupełnij maty» (docs/38). */
  canWriteMats: boolean;
  onOpen: () => void;
}) {
  const tA11y = useTranslations('fleet.a11y');
  return (
    <ListCard>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <ListCardOpenButton
            onClick={onOpen}
            ariaLabel={tA11y('showDetails', { name: trailer.plateNumber })}
          >
            <span className="font-mono font-semibold">{trailer.plateNumber}</span>
          </ListCardOpenButton>
          <p className="text-sm text-text-sub">{trailerTypeText(trailer)}</p>
        </div>
        <div className="flex flex-wrap justify-end gap-1.5">
          {showsRecordUnavailable(trailer) && <RecordUnavailableBadge kind="trailer" />}
          <ActiveStatusBadge active={trailer.active} />
        </div>
      </div>
      {/* Empty (no shortfall, no mats hint) → the line takes no room. */}
      <div className="mt-2 flex flex-wrap gap-1.5 empty:hidden">
        <CarrierTrailerMarks trailer={trailer} canWriteMats={canWriteMats} />
      </div>
    </ListCard>
  );
}

export function CarrierDriverCard({
  driver,
  onOpen,
}: {
  driver: DriverDto;
  onOpen: () => void;
}) {
  const tA11y = useTranslations('fleet.a11y');
  const name = `${driver.firstName} ${driver.lastName}`;
  const href = telHref(driver.phone);
  return (
    <ListCard>
      <div className="flex items-start justify-between gap-3">
        <ListCardOpenButton onClick={onOpen} ariaLabel={tA11y('showDetails', { name })}>
          <span className="font-semibold">{name}</span>
        </ListCardOpenButton>
        <div className="flex flex-wrap justify-end gap-1.5">
          {showsRecordUnavailable(driver) && <RecordUnavailableBadge kind="driver" />}
          <ActiveStatusBadge active={driver.active} />
        </div>
      </div>
      {driver.phone ? (
        href ? (
          <ListCardActions className="mt-1">
            <a
              href={href}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-sm text-sm font-medium text-brand hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
            >
              <Phone size={14} aria-hidden="true" />
              <span className="tabular-nums">{driver.phone}</span>
            </a>
          </ListCardActions>
        ) : (
          <p className="mt-1 text-sm tabular-nums text-text-sub">{driver.phone}</p>
        )
      ) : null}
    </ListCard>
  );
}
