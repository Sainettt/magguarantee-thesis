'use client';

// <KmWeekGrid mode="edit" | "view"> — the shared weekly km-matrix
// (docs/14-design-system.md §7.7.3). ONE component, two modes (the §6.5
// view/edit precedent) — never fork two grids. Frozen identity block
// (sticky-left) + 7 PN..ND day columns + trailing Σ KM / Notatka / Historia.
// It is NOT a <DataTable> (the matrix layout is too bespoke) but reuses its
// visual grammar (header `bg-bg`, `h-12` rows, `divide-y`, row hover).
//
// Edit mode (board only): clicking a cell opens the modal <KmCellEditorDialog>
// (§7.7.4 REWORK #4). The grid is a pure display surface — it owns no mutation
// and no keyboard cell-chaining; it just reports which (vehicle, cell) was
// activated via `onOpenEditor`, and the screen owns the dialog + commits.
//
// docs/31 (2026-11-04, docs/14 §20.7):
//   • `lowKmMarks` — the «poniżej progu» cell modifier (internal boards only);
//     in view mode a low day opens <KmExplainDialog> via `onOpenExplain`.
//   • `groupBy` — §7.8.1 blocks by carrier OR by planista («Grupuj»);
//     `sort` — «Sortuj: dni poniżej progu». The arrangement is the pure
//     `arrangeKmRows` (lib/km/boardRows.ts).
//
// docs/34 (2026-11-09, docs/14 §23): km are fractional (`632,7` — `formatKm`);
// a past Sunday without a row gets the `idleDefault` look on every board (edit:
// still a button into the editor); `showSource` (internal boards) adds the
// record-source line to the cell `title`.

import { History, StickyNote, Truck, UserRound } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Fragment, useMemo, useState } from 'react';
import {
  formatVehicleLabel,
  isPastBusinessDay,
  type VehicleKmBoardItemDto,
  type VehicleKmCellDto,
} from '@magguarantee/shared';

import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from '@/components/ui/Popover';
import { KmCell } from '@/components/km/KmCell';
import { VehicleLabel } from '@/components/vehicles/VehicleLabel';
import { groupAccent } from '@/lib/format/carrier-accent';
import { formatKm } from '@/lib/format/numbers';
import {
  formatDayMonth,
  todayIso,
  weekDays,
  weekdayIndexMonFirst,
} from '@/lib/format/week';
import { useKmCellLabels } from '@/lib/hooks/useKmCellLabels';
import {
  arrangeKmRows,
  type KmGroupBy,
  type KmRowGroup,
  type KmSort,
} from '@/lib/km/boardRows';
import { isIdleDefaultCell } from '@/lib/km/dailyKm';
import { cn } from '@/lib/utils';

/** Total column count of the grid (identity + 7 days + Σ + note + history). */
const TOTAL_COLUMNS = 11;

const WEEKDAY_KEYS = [
  'mon',
  'tue',
  'wed',
  'thu',
  'fri',
  'sat',
  'sun',
] as const;

interface KmWeekGridProps {
  items: VehicleKmBoardItemDto[];
  /** Monday `YYYY-MM-DD` of the visible week. */
  weekStart: string;
  mode: 'view' | 'edit';
  isLoading?: boolean;
  /** Empty-state when the board/report returns zero rows. */
  emptyTitle: string;
  emptyMessage: string;
  /** Open the modal cell-editor — edit mode only. The screen owns the dialog. */
  onOpenEditor?: (vehicle: VehicleKmBoardItemDto, cell: VehicleKmCellDto) => void;
  /** Open the per-vehicle history dialog. */
  onOpenHistory: (vehicle: VehicleKmBoardItemDto) => void;
  /**
   * §7.8.1 / §20.7.4 grouping. Default `'none'` (the §7.7 board, untouched).
   * `'carrier'` / `'planista'` render contiguous blocks with a group-header
   * row + a 2px accent border on the frozen identity cell, and drop the
   * segment the header already names from the row meta line. Fewer than two
   * distinct blocks collapse to the plain grid (§7.8.3).
   */
  groupBy?: KmGroupBy;
  /** §20.7.4 «Sortuj» — `'low'` puts the most days below the threshold first. */
  sort?: KmSort;
  /**
   * §20.7.1 — render the «poniżej progu» modifier on `cell.lowKm` days and the
   * per-block low count. Internal boards only; the carrier's board omits it.
   */
  lowKmMarks?: boolean;
  /** The envelope's `kmLowThreshold` — printed in the cell title / aria. */
  kmLowThreshold?: number | null;
  /** View mode — a low day opens <KmExplainDialog>. The screen owns it. */
  onOpenExplain?: (vehicle: VehicleKmBoardItemDto, cell: VehicleKmCellDto) => void;
  /**
   * §23.4 — the record-source line («Źródło: GPS (import) · kto · kiedy») as
   * the last line of a recorded cell's `title`. Internal boards only; the
   * carrier's board never passes it (staff identity is internal, §23.0 V6).
   */
  showSource?: boolean;
}

/** Roll-up notes popover for one row (the NOTATKA column entry-point). */
function RowNotes({ vehicle }: { vehicle: VehicleKmBoardItemDto }) {
  const t = useTranslations('weryfikator.km');
  const tWeekday = useTranslations('weryfikator.km.weekday');
  const [open, setOpen] = useState(false);

  const noted = vehicle.cells.filter((c) => c.notes && c.notes.trim());
  if (noted.length === 0) {
    return (
      <span className="text-text-sub" aria-hidden="true">
        —
      </span>
    );
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor>
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-label={t('notesPopover.title')}
          className="rounded p-1 text-info hover:bg-input focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
        >
          <StickyNote size={14} aria-hidden="true" />
        </button>
      </PopoverAnchor>
      <PopoverContent className="w-64 p-3">
        <p className="mb-2 text-xs font-semibold text-text-sub">
          {t('notesPopover.title')}
        </p>
        <ul className="space-y-2">
          {noted.map((cell) => (
            <li key={cell.date} className="text-sm">
              <span className="mr-2 font-medium tabular-nums text-text">
                {tWeekday(WEEKDAY_KEYS[weekdayIndexMonFirst(cell.date)])}{' '}
                {formatDayMonth(cell.date)}
              </span>
              <span className="text-text-sub">{cell.notes}</span>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

export function KmWeekGrid({
  items,
  weekStart,
  mode,
  isLoading,
  emptyTitle,
  emptyMessage,
  onOpenEditor,
  onOpenHistory,
  groupBy = 'none',
  sort = 'default',
  lowKmMarks = false,
  kmLowThreshold = null,
  onOpenExplain,
  showSource = false,
}: KmWeekGridProps) {
  const t = useTranslations('weryfikator.km');
  const tMyKm = useTranslations('myKm');
  const tWeekday = useTranslations('weryfikator.km.weekday');
  const labels = useKmCellLabels(kmLowThreshold);

  const days = weekDays(weekStart);
  const today = todayIso();

  // §7.8.1 / §20.7.4 — blocks (carrier / planista) or one list, sorted per
  // «Sortuj». Single-block collapse (§7.8.3) is decided from the data.
  const layout = useMemo(
    () => arrangeKmRows(items, groupBy, lowKmMarks ? sort : 'default'),
    [items, groupBy, sort, lowKmMarks],
  );

  // ── Loading skeleton (grid body only; day headers retained by caller) ──
  const skeletonRows = isLoading
    ? Array.from({ length: 7 }).map((_, r) => (
        <tr key={`sk-${r}`} className="h-12">
          <td className="sticky left-0 z-10 bg-card px-3 py-2">
            <div className="h-4 w-24 rounded bg-input animate-pulse" />
            <div className="mt-1 h-3 w-32 rounded bg-input animate-pulse" />
          </td>
          {days.map((d) => (
            <td key={d} className="px-1.5 py-1 text-center">
              <div className="mx-auto h-5 w-10 rounded bg-input animate-pulse" />
            </td>
          ))}
          <td className="bg-input px-3 py-2">
            <div className="ml-auto h-4 w-12 rounded bg-input animate-pulse" />
          </td>
          <td className="px-3 py-2" />
          <td className="px-3 py-2" />
        </tr>
      ))
    : null;

  const showEmpty = !isLoading && items.length === 0;

  // The segment the group header already names is dropped from the row meta
  // line (§7.8.1c — carrier; §20.7.4 — planista).
  const droppedSegment = layout.grouped ? layout.groupBy : null;

  // One vehicle row — shared by the plain and grouped renderings. In grouped
  // mode (`accentBorder` provided) the frozen identity cell carries a 2px
  // accent border (§7.8.1b).
  const renderVehicleRow = (
    vehicle: VehicleKmBoardItemDto,
    accentBorder: string | null,
  ) => {
    const cellByDate = new Map(vehicle.cells.map((c) => [c.date, c]));
    const vehicleLabel = formatVehicleLabel(vehicle);
    // §20.7.4 — `przewoźnik · planista · opiekun` (the DTO has no dispatcher);
    // the labelled full line goes to `title`.
    const meta = [
      droppedSegment === 'carrier' ? null : vehicle.carrier?.name,
      droppedSegment === 'planista' ? null : vehicle.planner,
      vehicle.opiekun?.name,
    ]
      .filter(Boolean)
      .join(' · ');
    const metaTitle = [
      vehicle.carrier?.name ? `${t('col.carrier')}: ${vehicle.carrier.name}` : null,
      vehicle.planner ? `${t('col.planista')}: ${vehicle.planner}` : null,
      vehicle.opiekun?.name ? `${t('col.opiekun')}: ${vehicle.opiekun.name}` : null,
    ]
      .filter(Boolean)
      .join(' · ');
    return (
      <tr
        key={vehicle.id}
        className="h-12 hover:bg-brand-50 dark:hover:bg-brand/10"
      >
        {/* Identity block — sticky-left (+ accent border in grouped mode) */}
        <td
          className={cn(
            'sticky left-0 z-10 bg-card px-3 py-2 group-hover:bg-card',
            accentBorder && `border-l-2 ${accentBorder}`,
          )}
        >
          {/* «WGM1234 · 117»: the plate first, the side number
              quieter. Inline (not stacked) — the meta line is the 2nd line. */}
          <div className="text-text">
            <VehicleLabel
              layout="inline"
              plateNumber={vehicle.plateNumber}
              sideNumber={vehicle.sideNumber}
            />
          </div>
          <p
            className="max-w-[16rem] truncate text-xs text-text-sub"
            title={metaTitle || undefined}
          >
            {meta || '—'}
          </p>
        </td>

        {/* 7 day cells */}
        {days.map((d) => {
          const cell: VehicleKmCellDto = cellByDate.get(d) ?? {
            date: d,
            state: null,
            km: null,
            notes: null,
          };
          const wdIdx = weekdayIndexMonFirst(d);
          // §20.7.1 — the modifier is the api's `lowKm` (never recomputed),
          // shown only where the board asks for it.
          const isLow = lowKmMarks && cell.lowKm === true && cell.state === 'drove';
          // §23.3 — a past Sunday without a row: «nie jeździ (domyślnie)».
          // A look only (the cell stays `state = null`), so it is counted in no
          // Σ, tile, «uzupełnionych» or «Tylko jeżdżące». Same Warsaw «today»
          // as the header highlight and the lock.
          const idleDefault = isIdleDefaultCell(cell, today);
          const dateLabel = formatDayMonth(d);
          const baseAria = labels.ariaLabel(
            vehicleLabel,
            cell,
            dateLabel,
            isLow,
            idleDefault,
          );
          // A view-mode low day is a button into <KmExplainDialog>; with the
          // right to explain it says so (the dialog is then editable).
          const ariaLabel =
            isLow && mode === 'view' && vehicle.canExplain
              ? `${baseAria} — ${t('explain.action')}`
              : baseAria;
          // §7.7.1a — lock modifier: edit board only, today + future days
          // (strictly-past days stay editable). `isPastBusinessDay` is the same
          // Europe/Warsaw predicate the server's 422 guard uses, so the lock
          // boundary matches the backend exactly.
          const isLocked = mode === 'edit' && !isPastBusinessDay(d);
          const lockedAriaLabel = isLocked
            ? t('aria.cellLocked', {
                vehicle: vehicleLabel,
                weekday: labels.weekday(d),
                date: dateLabel,
                state: labels.stateLabel(cell),
              })
            : undefined;
          const cellTitle = labels.cellTitle(cell, {
            idleDefault,
            editable: mode === 'edit',
            showSource,
          });
          return (
            <KmCell
              key={d}
              cell={cell}
              mode={mode}
              isWeekend={wdIdx >= 5}
              isLocked={isLocked}
              low={isLow ? { title: labels.lowTitle(cell) } : null}
              idleDefault={idleDefault}
              title={cellTitle}
              ariaLabel={ariaLabel}
              lockedAriaLabel={lockedAriaLabel}
              onOpenEditor={
                mode === 'edit' && !isLocked
                  ? (c) => onOpenEditor?.(vehicle, c)
                  : undefined
              }
              onOpenExplain={
                mode === 'view' && onOpenExplain
                  ? (c) => onOpenExplain(vehicle, c)
                  : undefined
              }
            />
          );
        })}

        {/* Σ KM */}
        <td className="bg-input px-3 py-2 text-right">
          {vehicle.kmSum > 0 ? (
            <span className="whitespace-nowrap font-mono font-semibold tabular-nums text-text">
              {formatKm(vehicle.kmSum)}
            </span>
          ) : (
            <span className="text-text-sub">0</span>
          )}
        </td>

        {/* Notatka roll-up */}
        <td className="px-3 py-2 text-center">
          <RowNotes vehicle={vehicle} />
        </td>

        {/* Historia */}
        <td className="px-3 py-2 text-right">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="gap-1 text-xs"
            onClick={() => onOpenHistory(vehicle)}
          >
            <History size={14} aria-hidden="true" />
            {t('col.history')}
          </Button>
        </td>
      </tr>
    );
  };

  // §7.8.1a/d2 — the group section-header row, on the bg-card body surface
  // (NOT bg-input), set apart structurally by border-b + the accent rail.
  const renderGroupHeader = (
    group: KmRowGroup,
    by: 'carrier' | 'planista',
    accentBar: string,
  ) => {
    const name =
      by === 'planista' && group.id === null
        ? t('group.noPlanista')
        : (group.name ?? '—');
    const Icon = by === 'carrier' ? Truck : UserRound;
    return (
      <tr
        className="bg-card"
        aria-label={
          by === 'carrier'
            ? tMyKm('aria.carrierGroup', {
                carrier: name,
                count: group.items.length,
              })
            : tMyKm('aria.planistaGroup', {
                name,
                count: group.items.length,
              })
        }
      >
        <td
          colSpan={TOTAL_COLUMNS}
          className="sticky left-0 z-10 h-9 border-b border-border bg-card px-3"
        >
          <div className="flex items-center gap-2">
            <span
              aria-hidden="true"
              className={cn('h-5 w-1 shrink-0 rounded-full', accentBar)}
            />
            <Icon
              size={14}
              className="shrink-0 text-text-sub"
              aria-hidden="true"
            />
            <span className="text-sm font-semibold text-text">{name}</span>
            <span className="ml-auto text-xs tabular-nums text-text-sub">
              {tMyKm('group.summary', {
                count: group.items.length,
                sum: formatKm(group.kmSum),
              })}
              {lowKmMarks && group.low > 0 ? (
                <>
                  {' · '}
                  <span className="text-warning-dark dark:text-warning">
                    {t('group.lowSummary', { count: group.low })}
                  </span>
                </>
              ) : null}
            </span>
          </div>
        </td>
      </tr>
    );
  };

  return (
    <div className="rounded-xl border border-border bg-card shadow-card">
      {showEmpty ? (
        <div className="p-6">
          <EmptyState icon={Truck} title={emptyTitle} message={emptyMessage} />
        </div>
      ) : (
        // Dual-axis scroll box: horizontal for the wide matrix, vertical-capped
        // (viewport-relative max-height) so the long vehicle list scrolls WITHIN
        // the box. That makes the day-header <thead> the sticky context's top,
        // so it pins (`sticky top-0`) while the rows scroll under it — the user
        // always sees which weekday column they're filling. `rounded-xl` here
        // (the card no longer clips) keeps the corners clean under both scrolls.
        <div className="max-h-[calc(100vh-18rem)] overflow-auto rounded-xl">
          <table
            className="w-full border-collapse text-sm"
            aria-label={t('aria.grid')}
          >
            <thead>
              <tr className="sticky top-0 z-20 bg-bg">
                <th
                  scope="col"
                  className="sticky left-0 z-30 bg-bg px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-[0.08em] text-text-sub"
                >
                  {t('col.vehicle')}
                </th>
                {days.map((d) => {
                  const isToday = d === today;
                  const wdIdx = weekdayIndexMonFirst(d);
                  const isWeekend = wdIdx >= 5;
                  return (
                    <th
                      key={d}
                      scope="col"
                      className={cn(
                        // `bg-bg` keeps the pinned header opaque over scrolling
                        // rows; weekend cells override to the `bg-input` wash.
                        'px-1.5 py-2 text-center align-bottom bg-bg',
                        isWeekend && 'bg-input',
                        isToday && 'border-b-2 border-brand',
                      )}
                    >
                      <span className="block text-xs font-bold uppercase text-text">
                        {tWeekday(WEEKDAY_KEYS[wdIdx])}
                      </span>
                      <span
                        className={cn(
                          'block text-[11px] tabular-nums',
                          isToday
                            ? 'font-semibold text-brand'
                            : 'text-text-sub',
                        )}
                      >
                        {formatDayMonth(d)}
                      </span>
                    </th>
                  );
                })}
                <th
                  scope="col"
                  className="bg-input px-3 py-2 text-right text-[11px] font-semibold uppercase tracking-[0.08em] text-text-sub"
                >
                  {t('col.sumKm')}
                </th>
                <th
                  scope="col"
                  className="px-3 py-2 text-center text-[11px] font-semibold uppercase tracking-[0.08em] text-text-sub"
                >
                  {t('col.note')}
                </th>
                <th
                  scope="col"
                  className="px-3 py-2 text-right text-[11px] font-semibold uppercase tracking-[0.08em] text-text-sub"
                >
                  {t('col.history')}
                </th>
              </tr>
            </thead>

            <tbody className="divide-y divide-border">
              {skeletonRows}
              {!isLoading && !layout.grouped
                ? layout.rows.map((vehicle) => renderVehicleRow(vehicle, null))
                : null}
              {!isLoading && layout.grouped
                ? layout.groups.map((group, index) => {
                    const accent = groupAccent(group.id);
                    return (
                      <Fragment key={group.key}>
                        {/* §7.8.1d1 — inter-block spacer: 12px canvas-tone gap
                            between blocks (before every header except the first).
                            sticky-left bg-bg cell prevents a frozen-column seam
                            on horizontal scroll; aria-hidden + no content. */}
                        {index > 0 ? (
                          <tr aria-hidden="true" className="h-3 bg-bg">
                            <td
                              colSpan={TOTAL_COLUMNS}
                              className="sticky left-0 bg-bg p-0"
                            />
                          </tr>
                        ) : null}
                        {renderGroupHeader(group, layout.groupBy, accent.accentBar)}
                        {group.items.map((vehicle) =>
                          renderVehicleRow(vehicle, accent.accentBorder),
                        )}
                      </Fragment>
                    );
                  })
                : null}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
