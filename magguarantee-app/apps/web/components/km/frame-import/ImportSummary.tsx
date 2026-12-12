// <ImportSummary> — the seven counters of the import preview (docs/14 §23.6
// state 3.4). The numbers are the server's `summary`: the first four split
// the matched rows by the file value (their sum = matched rows), «Konflikty»
// is a subset of them, «Nie znaleziono» / «Pominięto» are the lists below the
// table. Small neutral tiles, not `<KpiCard>` (that one is page-sized); a
// tile turns warning-toned only for «Nie znaleziono» / «Konflikty» above 0.
//
// Every tile is a button (2026-11-10, user request — scrolling 190 rows to
// find the 0 km ones is tiring):
//   • a ROW tile (Km / 0 km / Nie jeździ / Brak danych / Konflikty) toggles the
//     table filter to its rows (`aria-pressed`); a second click → «Wszystkie».
//     «Konflikty» is the same filter as the segment under the tiles;
//   • a LIST tile (Nie znaleziono / Pominięto) has no rows in the table — it
//     opens its list under the table and scrolls there.
// A tile at 0 is disabled, like a segment at 0. Hover / selected follow the
// `<KpiCard>` in-page-filter recipe (docs/14 §15).

import {
  AlertTriangle,
  Check,
  CircleSlash,
  Minus,
  ParkingSquare,
  SearchX,
  type LucideIcon,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { FrameImportSummary } from '@magguarantee/shared';

import type { FrameImportFilter, FrameImportListTile } from '@/lib/km/frameImport';
import { cn } from '@/lib/utils';

type TileAction =
  | { kind: 'filter'; filter: FrameImportFilter }
  | { kind: 'list'; list: FrameImportListTile };

interface Tile {
  key: keyof FrameImportSummary;
  icon: LucideIcon;
  /** Icon tone of a neutral tile. */
  iconClass: string;
  /** Warning tone when the count is above 0. */
  alertAboveZero?: boolean;
  action: TileAction;
}

const TILES: readonly Tile[] = [
  { key: 'km', icon: Check, iconClass: 'text-success', action: { kind: 'filter', filter: 'km' } },
  { key: 'zeroKm', icon: Check, iconClass: 'text-text-sub', action: { kind: 'filter', filter: 'zeroKm' } },
  { key: 'idle', icon: ParkingSquare, iconClass: 'text-text-sub', action: { kind: 'filter', filter: 'idle' } },
  { key: 'noData', icon: Minus, iconClass: 'text-text-sub', action: { kind: 'filter', filter: 'noData' } },
  {
    key: 'notFound',
    icon: SearchX,
    iconClass: 'text-text-sub',
    alertAboveZero: true,
    action: { kind: 'list', list: 'notFound' },
  },
  { key: 'skipped', icon: CircleSlash, iconClass: 'text-text-sub', action: { kind: 'list', list: 'skipped' } },
  {
    key: 'conflicts',
    icon: AlertTriangle,
    iconClass: 'text-text-sub',
    alertAboveZero: true,
    action: { kind: 'filter', filter: 'conflicts' },
  },
];

interface ImportSummaryProps {
  summary: FrameImportSummary;
  /** The table filter now — a row tile with this filter is pressed. */
  filter: FrameImportFilter;
  /** A row tile was clicked (the dialog toggles: same tile again → «Wszystkie»). */
  onFilter: (filter: FrameImportFilter) => void;
  /** A list tile was clicked — open that list under the table and scroll to it. */
  onShowList: (list: FrameImportListTile) => void;
  /** While saving — every tile is off. */
  disabled: boolean;
}

export function ImportSummary({ summary, filter, onFilter, onShowList, disabled }: ImportSummaryProps) {
  const t = useTranslations('weryfikator.km.import.summary');
  return (
    <ul
      aria-label={t('label')}
      className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7"
    >
      {TILES.map(({ key, icon: Icon, iconClass, alertAboveZero, action }) => {
        const n = summary[key];
        const alert = alertAboveZero === true && n > 0;
        const pressed = action.kind === 'filter' ? filter === action.filter : undefined;
        const hint =
          action.kind === 'list' ? t('listHint') : pressed ? t('clearHint') : t('filterHint');
        return (
          <li key={key}>
            <button
              type="button"
              aria-pressed={pressed}
              disabled={disabled || n === 0}
              title={n === 0 ? undefined : hint}
              onClick={() =>
                action.kind === 'filter' ? onFilter(action.filter) : onShowList(action.list)
              }
              className={cn(
                'h-full w-full rounded-md border px-2.5 py-2 text-left',
                'transition-[background-color,border-color] duration-150',
                'focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-brand/40 focus-visible:border-brand/60',
                'enabled:cursor-pointer enabled:hover:border-brand/40 enabled:hover:bg-brand-50/30 dark:enabled:hover:bg-brand/5',
                'disabled:cursor-default',
                alert ? 'border-warning/40 bg-warning/10' : 'border-border bg-input',
                pressed && 'border-brand/60 bg-brand-50/40 dark:bg-brand/10',
              )}
            >
              <span className="flex items-center gap-1.5">
                <Icon
                  size={14}
                  aria-hidden="true"
                  className={cn(
                    'shrink-0',
                    alert ? 'text-warning-dark dark:text-warning' : iconClass,
                  )}
                />
                <span
                  className={cn(
                    'text-lg font-semibold leading-tight tabular-nums',
                    alert ? 'text-warning-dark dark:text-warning' : 'text-text',
                  )}
                >
                  {n}
                </span>
              </span>
              <span className="block text-xs text-text-sub">{t(key)}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
