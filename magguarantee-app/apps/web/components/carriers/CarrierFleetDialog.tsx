'use client';

// The fleet dialog of the carrier card (docs/14 §19.11.3, stage 6 of
// §19.11.13): Ciągniki · Naczepy · Kierowcy of ONE carrier as tabs — a compact
// list, far lighter than a list page: no filters, no columns, no row menus.
// Each row is a «stretched button» (§19.11.6 B) that the host turns into the
// record's card; its «Do uzupełnienia» badge, a sibling above the stretch, asks
// the host for the edit form at the first marked field.
//
// No host yet — stage 7 mounts it in `CarriersView`. Everything that leaves the
// dialog goes through the host: closing (×, Esc, «Wstecz») is `onOpenChange(false)`
// — one level up (§19.11.4); a row is `onOpenItem`; «Dodaj …» is `onAdd`; a
// badge is `onFillPending`. The tab is controlled so the host reopens on the
// same tab, and `focusOnOpen` puts focus back on the row (or its badge) the
// user left from. The data is the host's `useCarrierFleet` — the same call the
// card's «Flota» strip reads.
//
// The decisions (tab, row texts and names, order, search, states, gates,
// focus) live in `carrierFleetDialogModel.ts`.

import {
  ArrowLeft,
  ChevronRight,
  Container,
  Plus,
  SearchX,
  Truck,
  UserRound,
  type LucideIcon,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useId, useMemo, useRef, useState, type ReactNode } from 'react';
import type { CarrierDto, DriverDto, TrailerDto, VehicleDto } from '@magguarantee/shared';

import { VehicleStatusBadge } from '@/components/carrier/VehicleStatusBadge';
import { PendingCount } from '@/components/fleet/PendingCount';
import { PendingDataBadge } from '@/components/fleet/PendingDataBadge';
import { SecuringShortfallBadge } from '@/components/trailers/SecuringShortfall';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/Dialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { ErrorState } from '@/components/ui/ErrorState';
import { Input } from '@/components/ui/Input';
import { Skeleton } from '@/components/ui/Skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/Tabs';
import { VehicleLabel } from '@/components/vehicles/VehicleLabel';
import { useCan } from '@/lib/hooks/useCan';
import {
  CARRIER_FLEET_TYPES,
  type CarrierFleet,
  type CarrierFleetList,
  type CarrierFleetType,
} from '@/lib/hooks/useCarrierFleet';
import { queryErrorProps } from '@/lib/query/queryErrorProps';
import { cn } from '@/lib/utils';

import {
  CARRIER_FLEET_ADD_KEY,
  CARRIER_FLEET_ENTITY,
  carrierFleetBadgeProps,
  carrierFleetBodyState,
  carrierFleetDialogTab,
  carrierFleetDialogTitle,
  carrierFleetElementId,
  carrierFleetFocusIds,
  carrierFleetLimitNotice,
  carrierFleetRowFacts,
  carrierFleetSearchFor,
  carrierFleetSearchScope,
  carrierFleetStaleBanner,
  carrierFleetWriteAction,
  driverFullName,
  filterCarrierFleetRows,
  firstFocusable,
  isCarrierFleetType,
  sortCarrierFleetRows,
  type CarrierFleetFocusRequest,
  type CarrierFleetRowFacts,
  type CarrierFleetRowHandler,
  type CarrierFleetSearch,
} from './carrierFleetDialogModel';
import { carrierFleetStripEntries } from './carrierFleetStripModel';

/** The same icons as the strip and the fleet chips. */
const FLEET_ICON: Record<CarrierFleetType, LucideIcon> = {
  vehicles: Truck,
  trailers: Container,
  drivers: UserRound,
};

export interface CarrierFleetDialogProps {
  open: boolean;
  /** Only ever `false` (×, Esc, the overlay, «Wstecz») — the host goes one level up (§19.11.4). */
  onOpenChange: (open: boolean) => void;
  /** Whose fleet: `name ?? login` for the title, `pendingFleet` for the tab markers. */
  carrier: Pick<CarrierDto, 'name' | 'login' | 'pendingFleet'>;
  /** The host's `useCarrierFleet(carrier.id, …)` — shared with the card's «Flota» strip. */
  fleet: CarrierFleet;
  /** The shown tab (controlled). Not readable → the first readable one is shown instead. */
  tab: CarrierFleetType;
  onTabChange: (tab: CarrierFleetType) => void;
  /** A row's main action — the host opens the record's card. */
  onOpenItem: CarrierFleetRowHandler;
  /** «Dodaj …» of the shown tab — rendered only with `fleet.write` AND this callback. */
  onAdd?: (type: CarrierFleetType) => void;
  /**
   * A row's «Do uzupełnienia» badge — the host opens the edit form at the FIRST
   * marked field (`focusPendingField="first"`). A button only with `fleet.write`
   * AND this callback; otherwise the badge is static.
   */
  onFillPending?: CarrierFleetRowHandler;
  /**
   * Where focus lands when the dialog opens: the row's main button or its
   * badge (badge gone → the row's button). Read once, at open. Missing / for
   * another tab / the row is gone → the selected tab.
   */
  focusOnOpen?: CarrierFleetFocusRequest | null;
}

export function CarrierFleetDialog({
  open,
  onOpenChange,
  carrier,
  fleet,
  tab,
  onTabChange,
  onOpenItem,
  onAdd,
  onFillPending,
  focusOnOpen,
}: CarrierFleetDialogProps) {
  const t = useTranslations();
  const canWrite = useCan('fleet.write');
  const baseId = useId();
  const listId = `${baseId}-list`;
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const shown = carrierFleetDialogTab(tab, fleet);
  const entries = carrierFleetStripEntries(t, fleet, carrier.pendingFleet);
  const add = carrierFleetWriteAction(canWrite, onAdd);
  const fill = carrierFleetWriteAction(canWrite, onFillPending);

  // A new scope (tab change, close, reopen) empties the search DURING render,
  // so the first frame after a (re)open — and the focus request below — sees
  // every row.
  const scope = carrierFleetSearchScope(open, shown);
  const [searchState, setSearchState] = useState<CarrierFleetSearch>({ scope, value: '' });
  const search = carrierFleetSearchFor(searchState, scope);
  if (search !== searchState) setSearchState(search);

  const clearSearch = () => {
    setSearchState({ scope, value: '' });
    // The «Wyczyść filtry» button goes away with the miss — keep focus in the dialog.
    searchRef.current?.focus();
  };

  // §19.11.4 — back to the row (or its badge) the user left from; otherwise
  // the selected tab, not the dialog's first button (an unselected tab).
  const handleOpenAutoFocus = (event: Event) => {
    const target =
      firstFocusable(carrierFleetFocusIds(baseId, shown, focusOnOpen), focusableButton) ??
      rootRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]') ??
      null;
    if (target === null) return;
    event.preventDefault();
    target.focus();
  };

  const rowHint = t('pendingData.rowHint');
  const placeholder = shown ? t(`carrierFleet.search.${shown}`) : '';

  let list: ReactNode = null;
  if (shown === 'vehicles') {
    list = (
      <FleetList
        key="vehicles"
        list={fleet.vehicles}
        kit={VEHICLE_KIT}
        query={search.value}
        listId={listId}
        baseId={baseId}
        rowHint={rowHint}
        onOpen={(row) => onOpenItem('vehicles', row)}
        onFill={fill && ((row) => fill('vehicles', row))}
        onAdd={add && (() => add('vehicles'))}
        onClearSearch={clearSearch}
      />
    );
  } else if (shown === 'trailers') {
    list = (
      <FleetList
        key="trailers"
        list={fleet.trailers}
        kit={TRAILER_KIT}
        query={search.value}
        listId={listId}
        baseId={baseId}
        rowHint={rowHint}
        onOpen={(row) => onOpenItem('trailers', row)}
        onFill={fill && ((row) => fill('trailers', row))}
        onAdd={add && (() => add('trailers'))}
        onClearSearch={clearSearch}
      />
    );
  } else if (shown === 'drivers') {
    list = (
      <FleetList
        key="drivers"
        list={fleet.drivers}
        kit={DRIVER_KIT}
        query={search.value}
        listId={listId}
        baseId={baseId}
        rowHint={rowHint}
        onOpen={(row) => onOpenItem('drivers', row)}
        onFill={fill && ((row) => fill('drivers', row))}
        onAdd={add && (() => add('drivers'))}
        onClearSearch={clearSearch}
      />
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* A list, not a record — a plain <Dialog>, not `EntityDetailModal`. The
          stable minimum height sits on the container (not the body) so a short
          viewport never pushes the footer out of `max-h-[85vh]`. */}
      <DialogContent
        onOpenAutoFocus={handleOpenAutoFocus}
        className="flex max-h-[85vh] min-h-[min(36rem,85vh)] w-[calc(100%-2rem)] max-w-2xl flex-col p-0"
      >
        <div ref={rootRef} className="flex min-h-0 flex-1 flex-col">
          {/* ── Header (fixed) ── */}
          <div className="shrink-0 px-6 pt-6 pb-3 pr-12">
            <DialogTitle className="text-[17px] font-bold leading-tight text-text">
              {carrierFleetDialogTitle(t, carrier)}
            </DialogTitle>
            <DialogDescription className="sr-only">{t('carrierFleet.description')}</DialogDescription>
          </div>

          {shown ? (
            <Tabs
              value={shown}
              onValueChange={(value) => {
                if (isCarrierFleetType(value) && value !== shown) onTabChange(value);
              }}
              className="flex min-h-0 flex-1 flex-col"
            >
              {/* ── Tabs (fixed); scroll sideways below `sm` ── */}
              <TabsList
                aria-label={t('carrierFleet.strip')}
                className="shrink-0 overflow-x-auto overflow-y-hidden px-6"
              >
                {entries.map(({ type, label, count, pending, ariaLabel }) => (
                  <TabsTrigger
                    key={type}
                    value={type}
                    aria-label={ariaLabel}
                    className="inline-flex shrink-0 items-center whitespace-nowrap"
                  >
                    {label}
                    {count.kind === 'shown' ? (
                      <span className="ml-1.5 tabular-nums text-text-sub">{count.text}</span>
                    ) : count.kind === 'loading' ? (
                      <Skeleton aria-hidden className="ml-1.5 inline-block h-3.5 w-4" />
                    ) : null}
                    <PendingCount count={pending} />
                  </TabsTrigger>
                ))}
              </TabsList>

              {/* `tabIndex={-1}`: the search comes first in the panel, so the
                  panel itself is no extra (ring-less) Tab stop. */}
              <TabsContent value={shown} tabIndex={-1} className="flex min-h-0 flex-1 flex-col">
                {/* ── Toolbar (fixed) ── */}
                <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-6 py-3">
                  <Input
                    ref={searchRef}
                    type="search"
                    autoComplete="off"
                    value={search.value}
                    onChange={(e) => setSearchState({ scope, value: e.target.value })}
                    placeholder={placeholder}
                    aria-label={placeholder}
                    aria-controls={listId}
                    className="min-w-0 grow basis-48"
                  />
                  {add ? <AddFleetButton type={shown} onAdd={() => add(shown)} className="ml-auto" /> : null}
                </div>

                {/* ── List (the only scroller) ── */}
                {list}
              </TabsContent>
            </Tabs>
          ) : (
            // No readable type (rights still loading, or none at all).
            <div className="min-h-0 flex-1 px-6 py-3">
              {CARRIER_FLEET_TYPES.some((type) => fleet[type].isLoading) ? <SkeletonRows /> : null}
            </div>
          )}

          {/* ── Footer (fixed): back one level, no primary action ── */}
          <div className="shrink-0 border-t border-border px-6 py-4">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="min-h-[44px] gap-1.5 sm:min-h-0"
              onClick={() => onOpenChange(false)}
            >
              <ArrowLeft size={14} aria-hidden="true" />
              {t('entityDetail.back')}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default CarrierFleetDialog;

/** A row's main button or badge, when it is there and can take focus. */
function focusableButton(id: string): HTMLButtonElement | null {
  const element = document.getElementById(id);
  return element instanceof HTMLButtonElement && !element.disabled ? element : null;
}

// ─── Rows per type ───────────────────────────────────────

/** What every fleet DTO has. */
interface FleetRowBase {
  id: string;
  active: boolean;
  pendingFields: string[];
}

/** How one type renders its row (the texts and the order are the model's). */
interface RowKit<T> {
  type: CarrierFleetType;
  facts: (row: T, rowHint: string) => CarrierFleetRowFacts;
  /** The main text; `inactive` → `text-text-sub` (never `opacity`, §19.11.3). */
  main: (row: T, inactive: boolean) => ReactNode;
  status: (row: T) => ReactNode;
}

/**
 * `<VehicleLabel stacked>` paints its plate `text-text` itself; the
 * child selector outranks it so an inactive tractor reads `text-text-sub`
 * like the other types (the side-number line is `text-text-sub` already).
 */
const INACTIVE_VEHICLE_LABEL = 'text-text-sub [&>span]:text-text-sub';

const VEHICLE_KIT: RowKit<VehicleDto> = {
  type: 'vehicles',
  facts: carrierFleetRowFacts.vehicles,
  // Plate large, side number under it; without a side number — the plate alone
  // (owner decision 4; plate first since 2026-11-19).
  main: (vehicle, inactive) => (
    <VehicleLabel
      plateNumber={vehicle.plateNumber}
      sideNumber={vehicle.sideNumber}
      layout="stacked"
      className={inactive ? INACTIVE_VEHICLE_LABEL : undefined}
    />
  ),
  status: (vehicle) => (
    <VehicleStatusBadge status={vehicle.lifecycleStatus} daysSinceReturn={vehicle.daysSinceReturn} />
  ),
};

const TRAILER_KIT: RowKit<TrailerDto> = {
  type: 'trailers',
  facts: carrierFleetRowFacts.trailers,
  main: (trailer) => <span className="font-mono font-semibold">{trailer.plateNumber}</span>,
  // docs/14 §13.4.1 — pasy / maty / belki below 3 next to the status (display only).
  status: (trailer) => (
    <>
      <ActiveBadge active={trailer.active} />
      <SecuringShortfallBadge trailer={trailer} />
    </>
  ),
};

const DRIVER_KIT: RowKit<DriverDto> = {
  type: 'drivers',
  facts: carrierFleetRowFacts.drivers,
  main: (driver) => <span className="font-semibold">{driverFullName(driver)}</span>,
  status: (driver) => <ActiveBadge active={driver.active} />,
};

function ActiveBadge({ active }: { active: boolean }) {
  const t = useTranslations('common');
  return active ? (
    <Badge variant="success">{t('active')}</Badge>
  ) : (
    <Badge variant="muted">{t('inactive')}</Badge>
  );
}

function AddFleetButton({
  type,
  onAdd,
  className,
}: {
  type: CarrierFleetType;
  onAdd: () => void;
  className?: string;
}) {
  const t = useTranslations();
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className={cn('max-sm:min-h-11', className)}
      onClick={onAdd}
    >
      <Plus size={14} aria-hidden />
      {t(CARRIER_FLEET_ADD_KEY[type])}
    </Button>
  );
}

const SKELETON_ROWS = [0, 1, 2, 3] as const;

function SkeletonRows() {
  return (
    <div aria-hidden className="space-y-1">
      {SKELETON_ROWS.map((i) => (
        <Skeleton key={i} className="h-12 rounded-lg" />
      ))}
    </div>
  );
}

/**
 * The stretched main button (§19.11.6 B): its `::after` covers the whole `<li>`
 * (the nearest positioned ancestor — the button itself is NOT positioned), and
 * carries the focus ring. Full width below `sm` so the badges wrap under the
 * text; from `sm` it takes what the badges leave, at least 10rem.
 */
const ROW_BUTTON_CLASS =
  'flex min-w-0 basis-full flex-wrap items-center gap-x-3 gap-y-0.5 text-left ' +
  'sm:min-w-40 sm:basis-0 sm:grow ' +
  "after:absolute after:inset-0 after:rounded-lg after:content-[''] " +
  'focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-brand';

interface FleetListProps<T extends FleetRowBase> {
  list: CarrierFleetList<T>;
  kit: RowKit<T>;
  query: string;
  /** Target of the search's `aria-controls` — the scroller, present in every state. */
  listId: string;
  baseId: string;
  rowHint: string;
  onOpen: (row: T) => void;
  /** Gated and bound to the type; `undefined` → static badges. */
  onFill?: (row: T) => void;
  /** Gated and bound to the type; `undefined` → no «Dodaj …» in the empty state. */
  onAdd?: () => void;
  onClearSearch: () => void;
}

function FleetList<T extends FleetRowBase>({
  list,
  kit,
  query,
  listId,
  baseId,
  rowHint,
  onOpen,
  onFill,
  onAdd,
  onClearSearch,
}: FleetListProps<T>) {
  const t = useTranslations();
  const rows = useMemo(
    () => sortCarrierFleetRows(list.items.map((row) => ({ row, facts: kit.facts(row, rowHint) }))),
    [list.items, kit, rowHint],
  );
  const visible = filterCarrierFleetRows(rows, query);
  const state = carrierFleetBodyState({
    isLoading: list.isLoading,
    isError: list.query.isError,
    total: list.total,
    shown: visible.length,
  });
  const entity = CARRIER_FLEET_ENTITY[kit.type];

  let body: ReactNode;
  if (state === 'loading') {
    body = <SkeletonRows />;
  } else if (state === 'error') {
    body = <ErrorState {...queryErrorProps(list.query)} />;
  } else if (state === 'empty') {
    body = (
      <EmptyState
        icon={FLEET_ICON[kit.type]}
        title={t(`carrierFleet.empty.${kit.type}.title`)}
        message={t(`carrierFleet.empty.${kit.type}.message`)}
        action={onAdd ? <AddFleetButton type={kit.type} onAdd={onAdd} /> : undefined}
      />
    );
  } else {
    body = (
      <>
        {carrierFleetStaleBanner(state, list.query.isError) ? (
          <ErrorState variant="banner" {...queryErrorProps(list.query)} className="mb-2" />
        ) : null}
        {state === 'noResults' ? (
          <EmptyState
            icon={SearchX}
            title={t('carrierFleet.noResults')}
            action={
              <Button type="button" variant="outline" size="sm" onClick={onClearSearch}>
                {t('common.clearFilters')}
              </Button>
            }
          />
        ) : (
          <ul role="list" className="space-y-0.5 text-sm">
            {visible.map(({ row, facts }) => {
              const badge = carrierFleetBadgeProps(onFill && (() => onFill(row)), entity, row.pendingFields);
              return (
                <li
                  key={facts.id}
                  className="relative flex min-h-12 items-center gap-x-3 rounded-lg px-3 py-2 hover:bg-input"
                >
                  <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
                    <button
                      id={carrierFleetElementId(baseId, kit.type, facts.id, 'row')}
                      type="button"
                      aria-label={facts.name}
                      onClick={() => onOpen(row)}
                      className={ROW_BUTTON_CLASS}
                    >
                      <span className={cn('min-w-0', facts.active ? 'text-text' : 'text-text-sub')}>
                        {kit.main(row, !facts.active)}
                      </span>
                      {facts.secondary != null ? (
                        <span className="text-xs text-text-sub">{facts.secondary}</span>
                      ) : null}
                    </button>
                    {/* Not positioned: a click on the status goes to the row. */}
                    {kit.status(row)}
                    {/* A sibling, never inside the row button; above the stretch
                        only as a button (a static badge lets the click through). */}
                    <PendingDataBadge
                      id={carrierFleetElementId(baseId, kit.type, facts.id, 'badge')}
                      entity={entity}
                      pendingFields={row.pendingFields}
                      context="card"
                      className={badge.onSelect ? 'relative z-10' : undefined}
                      {...badge}
                    />
                  </div>
                  <ChevronRight size={16} aria-hidden className="shrink-0 text-text-sub" />
                </li>
              );
            })}
          </ul>
        )}
        {carrierFleetLimitNotice(state, list.overflow) ? (
          <p className="px-3 pt-2 text-xs text-text-sub">{t('carrierFleet.limitNotice')}</p>
        ) : null}
      </>
    );
  }

  return (
    <div
      id={listId}
      aria-busy={state === 'loading' || undefined}
      className="min-h-0 flex-1 overflow-y-auto px-3 py-2"
    >
      {body}
    </div>
  );
}
