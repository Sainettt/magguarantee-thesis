'use client';

// <ImportRowsTable> — the matched rows of the import preview (docs/14 §23.6
// states 3.5–3.6): the «Wszystkie / Konflikty / Poza wyjazdem» filter (a
// summary tile may set another one — Km / 0 km / Nie jeździ / Brak danych —
// then no segment is pressed and «Wszystkie» clears it), then a
// `<DataTable>`-grammar table from `md` (sticky header inside the dialog's
// scrolling body) and a `divide-y` list below `md`. Both are rendered; CSS
// shows one (the hidden one is `display: none` — out of the a11y tree).
//
// Rows arrive already sorted (`sortImportRows`: conflicts → outside a trip →
// the rest, by plate). «Nadpisz» exists only on conflicts; the header's
// tri-state checkbox ticks / clears ALL conflicts, whatever the filter. All
// state (filter, ticks) belongs to the dialog — this component only renders
// and reports.

import { Check, ParkingSquare, RouteOff } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useRef } from 'react';
import { formatVehicleLabel, type FrameImportRow } from '@magguarantee/shared';

import { Checkbox } from '@/components/ui/Checkbox';
import { VehicleLabel } from '@/components/vehicles/VehicleLabel';
import { formatKm } from '@/lib/format/numbers';
import {
  FRAME_IMPORT_FILTERS,
  conflictNote,
  filterImportRows,
  importFilterCounts,
  importRowKey,
  importWriteView,
  type FrameImportFilter,
  type TickAllState,
} from '@/lib/km/frameImport';
import { cn } from '@/lib/utils';

/** `useTranslations('weryfikator.km.import')`, passed down to the cell helpers. */
type Translate = (key: string, values?: Record<string, string | number>) => string;

interface ImportRowsTableProps {
  /** Matched rows, already in display order. */
  rows: readonly FrameImportRow[];
  filter: FrameImportFilter;
  onFilterChange: (filter: FrameImportFilter) => void;
  /** Ticked conflicts (vehicle ids). */
  overwrite: ReadonlySet<string>;
  onToggleOverwrite: (vehicleId: string, checked: boolean) => void;
  /** State of the «all conflicts» checkbox (`tickAllState`). */
  tickAll: TickAllState;
  onToggleAll: () => void;
  /** While saving — every control is off. */
  disabled: boolean;
}

const TH =
  'sticky top-0 z-10 border-b border-border bg-bg px-3 py-2 text-xs font-bold uppercase tracking-wider text-text-sub';
const TD = 'px-3 py-2 h-12 align-middle';

export function ImportRowsTable({
  rows,
  filter,
  onFilterChange,
  overwrite,
  onToggleOverwrite,
  tickAll,
  onToggleAll,
  disabled,
}: ImportRowsTableProps) {
  const t = useTranslations('weryfikator.km.import');
  const counts = importFilterCounts(rows);
  const visible = filterImportRows(rows, filter);
  const hasConflicts = counts.conflicts > 0;

  return (
    <div className="space-y-3">
      {/* Filter — a single-choice segmented control (aria-pressed buttons). */}
      <div
        role="group"
        aria-label={t('filter.label')}
        className="inline-flex flex-wrap gap-0.5 rounded-[10px] border border-border bg-input p-0.5"
      >
        {FRAME_IMPORT_FILTERS.map((value) => (
          <button
            key={value}
            type="button"
            aria-pressed={filter === value}
            disabled={disabled || counts[value] === 0}
            onClick={() => onFilterChange(value)}
            className={cn(
              'h-8 rounded-md px-3 text-[13px] font-semibold transition-colors pointer-coarse:h-11',
              'focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-brand/40',
              'disabled:cursor-not-allowed disabled:opacity-50',
              filter === value
                ? 'bg-card text-text shadow-sm'
                : 'text-text-sub hover:text-text',
            )}
          >
            {t(`filter.${value}`, { n: counts[value] })}
          </button>
        ))}
      </div>

      {/* ≥ md — table */}
      <table className="hidden w-full text-sm md:table" aria-label={t('tableLabel')}>
        <thead>
          <tr>
            <th scope="col" className={cn(TH, 'text-left')}>
              {t('col.vehicle')}
            </th>
            <th scope="col" className={cn(TH, 'text-left')}>
              {t('col.gps')}
            </th>
            <th scope="col" className={cn(TH, 'text-right')}>
              {t('col.fileKm')}
            </th>
            <th scope="col" className={cn(TH, 'text-left')}>
              {t('col.write')}
            </th>
            <th scope="col" className={cn(TH, 'text-left')}>
              {t('col.current')}
            </th>
            {hasConflicts ? (
              <th scope="col" className={cn(TH, 'w-px whitespace-nowrap text-center')}>
                <span className="inline-flex items-center gap-2">
                  {t('col.overwrite')}
                  <TriStateCheckbox
                    state={tickAll}
                    onToggle={onToggleAll}
                    label={t('overwriteAllAria')}
                    disabled={disabled}
                  />
                </span>
              </th>
            ) : null}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {visible.map((row) => (
            <tr
              key={importRowKey(row)}
              title={row.vehicle.carrier?.name ?? undefined}
              className={cn(row.conflict && 'bg-warning/5')}
            >
              <td className={TD}>
                <VehicleLabel
                  layout="stacked"
                  plateNumber={row.vehicle.plateNumber}
                  sideNumber={row.vehicle.sideNumber}
                />
              </td>
              <td className={TD}>
                <span className="font-mono text-xs text-text">{row.number}</span>
                {row.matchedByPlate ? (
                  <span className="block text-[11px] text-text-sub">
                    {t('matchedByPlate')}
                  </span>
                ) : null}
              </td>
              <td className={cn(TD, 'text-right font-mono tabular-nums text-text')}>
                {formatKm(row.fileKm)}
              </td>
              <td className={TD}>
                <WriteCell row={row} overwrite={overwrite} t={t} />
              </td>
              <td className={TD}>
                <CurrentCell row={row} t={t} />
              </td>
              {hasConflicts ? (
                <td className={cn(TD, 'text-center')}>
                  {row.conflict ? (
                    <Checkbox
                      checked={overwrite.has(row.vehicle.id)}
                      onChange={(e) => onToggleOverwrite(row.vehicle.id, e.target.checked)}
                      disabled={disabled}
                      aria-label={t('overwriteAria', {
                        vehicle: formatVehicleLabel(row.vehicle),
                      })}
                    />
                  ) : null}
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>

      {/* < md — list */}
      <div className="md:hidden">
        {hasConflicts ? (
          <label className="flex min-h-[44px] items-center gap-2 border-b border-border text-sm font-semibold text-text">
            <TriStateCheckbox
              state={tickAll}
              onToggle={onToggleAll}
              label={t('overwriteAllAria')}
              disabled={disabled}
            />
            {t('overwriteAllAria')}
          </label>
        ) : null}
        <ul className="divide-y divide-border" aria-label={t('tableLabel')}>
          {visible.map((row) => (
            <li
              key={importRowKey(row)}
              title={row.vehicle.carrier?.name ?? undefined}
              className={cn('space-y-0.5 py-2', row.conflict && '-mx-2 bg-warning/5 px-2')}
            >
              <div className="flex flex-wrap items-center gap-2 text-sm text-text">
                <VehicleLabel
                  layout="inline"
                  plateNumber={row.vehicle.plateNumber}
                  sideNumber={row.vehicle.sideNumber}
                />
                {row.outsideTrip ? <OutsideTripChip t={t} /> : null}
              </div>
              <p className="text-xs text-text-sub">
                {t('mobile.fileLine', {
                  gps: row.matchedByPlate
                    ? `${row.number} (${t('matchedByPlate')})`
                    : row.number,
                  km: formatKm(row.fileKm),
                  write: writeText(row, t),
                })}
              </p>
              {row.conflict ? (
                <label className="flex min-h-[44px] items-center justify-between gap-3">
                  <span className="text-xs text-text-sub">
                    {t('mobile.now', { value: currentText(row, t) })}
                    <ConflictNoteLine row={row} overwrite={overwrite} t={t} />
                  </span>
                  <span className="flex shrink-0 items-center gap-2 text-sm font-semibold text-text">
                    <Checkbox
                      checked={overwrite.has(row.vehicle.id)}
                      onChange={(e) => onToggleOverwrite(row.vehicle.id, e.target.checked)}
                      disabled={disabled}
                      aria-label={t('overwriteAria', {
                        vehicle: formatVehicleLabel(row.vehicle),
                      })}
                    />
                    {t('col.overwrite')}
                  </span>
                </label>
              ) : null}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

// ── Cells ───────────────────────────────────────────────────────────────────

/** The «Zapis» mini-cell + the «poza wyjazdem» chip + a conflict's note. */
function WriteCell({
  row,
  overwrite,
  t,
}: {
  row: FrameImportRow;
  overwrite: ReadonlySet<string>;
  t: Translate;
}) {
  const view = importWriteView(row);
  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {view.kind === 'drove' ? (
          <span className="inline-flex items-center gap-1 whitespace-nowrap">
            <Check size={12} aria-hidden="true" className="shrink-0 text-success" />
            <span className="font-mono tabular-nums text-text">
              {t('kmValue', { km: formatKm(view.km) })}
            </span>
            {view.onTrip ? (
              <span className="text-xs text-text-sub">{t('write.onTrip')}</span>
            ) : null}
          </span>
        ) : view.kind === 'idle' ? (
          <span className="inline-flex items-center gap-1 whitespace-nowrap text-text-sub">
            <ParkingSquare size={12} aria-hidden="true" className="shrink-0" />
            {t('write.idle')}
          </span>
        ) : view.kind === 'noData' ? (
          <span className="whitespace-nowrap text-text-sub">
            <span aria-hidden="true">— </span>
            <span className="text-xs">{t('write.noData')}</span>
          </span>
        ) : (
          <span className="text-text-sub">{t('write.unchanged')}</span>
        )}
        {row.outsideTrip ? <OutsideTripChip t={t} /> : null}
      </div>
      <ConflictNoteLine row={row} overwrite={overwrite} t={t} block />
    </div>
  );
}

/** «nie zostanie zapisane» / «nadpisze wpis ręczny» under a conflict. */
function ConflictNoteLine({
  row,
  overwrite,
  t,
  block = false,
}: {
  row: FrameImportRow;
  overwrite: ReadonlySet<string>;
  t: Translate;
  block?: boolean;
}) {
  const note = conflictNote(row, overwrite);
  if (!note) return null;
  return (
    <span
      className={cn(
        'block text-xs',
        !block && 'mt-0.5',
        note === 'kept' ? 'text-text-sub' : 'text-warning-dark dark:text-warning',
      )}
    >
      {t(note === 'kept' ? 'write.conflictKept' : 'write.conflictOverwrite')}
    </span>
  );
}

/** §22.1 warning chip «jeździ poza wyjazdem» (explanation in `title`). */
function OutsideTripChip({ t }: { t: Translate }) {
  return (
    <span
      title={t('outsideTripTitle')}
      className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-warning/40 bg-transparent px-1.5 py-0.5 text-xs font-medium text-warning-dark dark:text-warning"
    >
      <RouteOff size={12} aria-hidden="true" className="shrink-0" />
      {t('outsideTrip')}
    </span>
  );
}

const SOURCE_KEY = {
  manual: 'current.manual',
  gps_import: 'current.gpsImport',
  gps: 'current.gps',
} as const;

/** «Teraz» — the cell now («—» when empty, incl. a default Sunday) + its source. */
function CurrentCell({ row, t }: { row: FrameImportRow; t: Translate }) {
  const { current } = row;
  if (current == null) return <span className="text-text-sub">—</span>;
  return (
    <span className="block">
      {current.state === 'drove' ? (
        <span className="whitespace-nowrap font-mono tabular-nums text-text">
          {t('kmValue', { km: formatKm(current.km) })}
        </span>
      ) : (
        <span className="text-text-sub">{t('write.idle')}</span>
      )}
      <span className="block text-[11px] text-text-sub">
        {t(SOURCE_KEY[current.source])}
      </span>
    </span>
  );
}

// ── Plain strings of the narrow list ────────────────────────────────────────

function writeText(row: FrameImportRow, t: Translate): string {
  const view = importWriteView(row);
  switch (view.kind) {
    case 'drove': {
      const km = t('kmValue', { km: formatKm(view.km) });
      return view.onTrip ? `${km} (${t('write.onTrip')})` : km;
    }
    case 'idle':
      return t('write.idle');
    case 'noData':
      return t('write.noData');
    default:
      return t('write.unchanged');
  }
}

function currentText(row: FrameImportRow, t: Translate): string {
  const { current } = row;
  if (current == null) return '—';
  const value =
    current.state === 'drove'
      ? t('kmValue', { km: formatKm(current.km) })
      : t('write.idle');
  return `${value} · ${t(SOURCE_KEY[current.source])}`;
}

// ── Tri-state checkbox ──────────────────────────────────────────────────────

/** Native checkbox with `indeterminate` for «some» (exposed as «mixed»). */
function TriStateCheckbox({
  state,
  onToggle,
  label,
  disabled,
}: {
  state: TickAllState;
  onToggle: () => void;
  label: string;
  disabled: boolean;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = state === 'some';
  }, [state]);
  return (
    <Checkbox
      ref={ref}
      checked={state === 'all'}
      onChange={onToggle}
      disabled={disabled}
      aria-label={label}
    />
  );
}
