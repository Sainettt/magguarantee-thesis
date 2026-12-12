'use client';

// <KmBoardScreen> — the shared page body for BOTH the weryfikator editable
// km-board (`mode="edit"`) and the read-only km-report (`mode="view"`) per
// docs/14-design-system.md §7.7. One screen, gated by `mode`:
//   • header heading + subtitle (i18n `weryfikator.km.*`)
//   • <KmHeaderTiles> (kept visible during refetch)
//   • <WeekNavigator> (URL `?week=YYYY-Www` is the source of truth)
//   • edit: a «{n}/{total} uzupełnionych» progress helper (fresh-week ≠ empty)
//     view: a non-dismissible read-only banner + «Tylko jeżdżące» filter (on)
//   • <KmWeekGrid mode> + <VehicleMonthKmModal> (read-only monthly km-calendar)
//
// docs/31 (2026-11-04, docs/14 §20.7) — on every INTERNAL board (all but the
// carrier's `myKmScope="carrier"`):
//   • the «poniżej progu» cell modifier + tile 7 «PONIŻEJ PROGU»;
//   • «Sortuj: domyślnie / dni poniżej progu» (`?sort=low`, also toggled by
//     the tile);
//   • view mode: a low day opens <KmExplainDialog> (editable with the row's
//     `canExplain`);
//   • «Grupuj: — / przewoźnik / planista» (`?group=`) where the page opts in
//     (`groupControl` — opiekun / admin / weryfikator);
//   • docs/34 §23.4 — the record-source line in the cell / month-modal `title`
//     (`showSource`): who wrote a day is internal, like the classification.
//
// docs/34 stage 5 (docs/14 §23.5) — the editable board (`mode="edit"`) with
// `km.verify` (admin, weryfikator) gets «Importuj z Frame» left of the week
// navigator (narrow: full width above it) → <FrameImportDialog>. After a
// write the board jumps to the report's week (other URL params kept) and
// focus returns to the button.
//
// The week, grouping and sort live in the URL via `usePathname`/
// `useSearchParams` so a view is shareable + back-button-friendly. Cell commits
// (edit) are optimistic + silent-on-success, error-only toast + rollback
// (DS §7.7.4).
//
// docs/42 stage 6 (docs/14 §27.11) — on the carrier's board only
// (`myKmScope === 'carrier'`): tiles 3 / 4 «Z przebiegiem» / «Bez przebiegu»
// (`<KmHeaderTiles variant="carrier">`) and the filter «Tylko z przebiegiem»
// (`myKm.carrier.filterWithKm`) — the same rule, so tile = filtered rows.

import { FileSpreadsheet, Gauge, Info, Search, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  vehicleMatchesQuery,
  type FrameImportResultDto,
  type SetVehicleDailyKmDto,
  type VehicleKmBoardItemDto,
  type VehicleKmCellDto,
} from '@magguarantee/shared';

import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox';
import { EmptyState } from '@/components/ui/EmptyState';
import { ErrorState } from '@/components/ui/ErrorState';
import { Input } from '@/components/ui/Input';
import { SearchSelect, type SearchSelectOption } from '@/components/ui/SearchSelect';
import { FrameImportDialog } from '@/components/km/FrameImportDialog';
import { KmHeaderTiles } from '@/components/km/KmHeaderTiles';
import {
  KmCellEditorDialog,
  type KmEditorTarget,
} from '@/components/km/KmCellEditorDialog';
import {
  KmExplainDialog,
  type KmExplainTarget,
} from '@/components/km/KmExplainDialog';
import { KmWeekGrid } from '@/components/km/KmWeekGrid';
import { VehicleMonthKmModal } from '@/components/km/VehicleMonthKmModal';
import { WeekNavigator } from '@/components/km/WeekNavigator';
import { useAuth } from '@/lib/hooks/useAuth';
import { useCan } from '@/lib/hooks/useCan';
import {
  useClearVehicleDailyKm,
  useSetVehicleDailyKm,
  useVehicleKmBoard,
  useVehicleKmReport,
} from '@/lib/hooks/useVehicleKm';
import { reportWeekMonday } from '@/lib/km/frameImport';
import {
  KM_GROUP_BY,
  isDrivingRow,
  isFilledRow,
  lowKmTotals,
  parseKmGroupBy,
  parseKmSort,
  type KmGroupBy,
  type KmSort,
} from '@/lib/km/boardRows';
import { queryErrorProps } from '@/lib/query/queryErrorProps';
import { viewerTeams } from '@/lib/teams/viewerTeams';
import { cn } from '@/lib/utils';
import {
  formatDayMonthYear,
  isoWeekLabel,
  isoWeekParam,
  weekParamToMonday,
  weekdayIndexMonFirst,
} from '@/lib/format/week';

const WEEKDAY_KEYS = [
  'mon',
  'tue',
  'wed',
  'thu',
  'fri',
  'sat',
  'sun',
] as const;

/**
 * §7.8 «Moje pojazdy — przebieg» role scope. When set, the screen switches its
 * chrome (heading, subtitle, read-only banner, empty-state, filter label) to
 * the `myKm.*` namespace and picks the role-specific subtitle. Unset ⇒ the
 * §7.7 weryfikator board / read-report chrome (unchanged). `carrier` is the
 * one EXTERNAL board: no low-km classification, tile, sort or grouping control.
 */
type MyKmScope = 'carrier' | 'opiekun' | 'planista' | 'dyspozytor';

interface KmBoardScreenProps {
  mode: 'edit' | 'view';
  /**
   * §7.8.5 — default state of the «Tylko jeżdżące» filter. Default `true` so
   * §7.7 callers are unchanged; the §7.8 tab passes `false` (show ALL vehicles
   * incl. parked/blank-week, the fleet-oversight purpose).
   */
  inMotionDefault?: boolean;
  /**
   * §7.8.1 / §20.7.4 — the grouping the board opens with (and falls back to
   * without `?group=`). Default `'none'`; the «Moje pojazdy» tabs pass
   * `'carrier'` (blocks only render with ≥2 distinct groups, §7.8.3).
   */
  groupDefault?: KmGroupBy;
  /**
   * §20.7.4 — show the «Grupuj» select and honour `?group=`. Opiekun / admin /
   * weryfikator boards only (docs/31 §5.5); elsewhere the default sticks.
   */
  groupControl?: boolean;
  /** §7.8 — when set, render the `myKm.*` chrome scoped to this role. */
  myKmScope?: MyKmScope;
  /**
   * docs/14 §27.3 (docs/42 stage 4) — the board draws its own page frame
   * (`mx-auto max-w-screen-2xl … py-8`, default `true`, every internal board).
   * `false` — a bare `<section>`: the caller frames it (the carrier's
   * «Przebieg» inside <CarrierPage>).
   */
  framed?: boolean;
}

export function KmBoardScreen({
  mode,
  inMotionDefault = true,
  groupDefault = 'none',
  groupControl = false,
  myKmScope,
  framed = true,
}: KmBoardScreenProps) {
  const t = useTranslations('weryfikator.km');
  const tMyKm = useTranslations('myKm');
  const tCommon = useTranslations('common');
  const tWeekday = useTranslations('weryfikator.km.weekday');

  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { user } = useAuth();

  // docs/31 D6 — the low-km classification is internal: every board but the
  // carrier's shows it (the api sends the carrier `lowKm=false` anyway).
  const lowKmMarks = myKmScope !== 'carrier';

  // Week = URL source of truth. Resolve `?week=YYYY-Www` → Monday `YYYY-MM-DD`.
  const weekParam = searchParams.get('week');
  const weekStart = useMemo(() => weekParamToMonday(weekParam), [weekParam]);
  const query = useMemo(() => ({ week: isoWeekParam(weekStart) }), [weekStart]);

  // «Grupuj» / «Sortuj» — URL too (`?group=`, `?sort=low`), next to `?week=`.
  // A default value is never written (clean URLs); unknown values fall back.
  const groupBy: KmGroupBy = groupControl
    ? parseKmGroupBy(searchParams.get('group'), groupDefault)
    : groupDefault;
  const sort: KmSort = lowKmMarks ? parseKmSort(searchParams.get('sort')) : 'default';

  const replaceParams = useCallback(
    (mutate: (params: URLSearchParams) => void, scroll = true) => {
      const params = new URLSearchParams(searchParams.toString());
      mutate(params);
      const qs = params.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll });
    },
    [pathname, router, searchParams],
  );

  const setWeek = useCallback(
    (mondayIso: string) =>
      replaceParams((params) => params.set('week', isoWeekParam(mondayIso))),
    [replaceParams],
  );
  // Re-arranging the rows keeps the scroll position — it refines this view.
  const setGroup = useCallback(
    (next: KmGroupBy) =>
      replaceParams((params) => {
        if (next === groupDefault) params.delete('group');
        else params.set('group', next);
      }, false),
    [replaceParams, groupDefault],
  );
  const setSort = useCallback(
    (next: KmSort) =>
      replaceParams((params) => {
        if (next === 'low') params.set('sort', 'low');
        else params.delete('sort');
      }, false),
    [replaceParams],
  );
  const groupOptions = useMemo<SearchSelectOption[]>(
    () => KM_GROUP_BY.map((value) => ({ value, label: t(`group.${value}`) })),
    [t],
  );
  const sortOptions = useMemo<SearchSelectOption[]>(
    () => [
      { value: 'default', label: t('sort.default') },
      { value: 'low', label: t('sort.low') },
    ],
    [t],
  );

  // «Importuj z Frame» (§23.5) — the editable board, `km.verify` only.
  const canVerifyKm = useCan('km.verify');
  const canImport = mode === 'edit' && canVerifyKm;
  const [importOpen, setImportOpen] = useState(false);
  const importButtonRef = useRef<HTMLButtonElement>(null);
  const onImportOpenChange = useCallback((open: boolean) => {
    setImportOpen(open);
    // Back to the button after the dialog (also when the click did not focus
    // it, e.g. Safari); the board re-renders on the week jump, the button stays.
    if (!open) requestAnimationFrame(() => importButtonRef.current?.focus());
  }, []);
  // §23.0 V11 — the board shows the report's week; group / sort / search stay.
  const onImported = useCallback(
    (result: FrameImportResultDto) => setWeek(reportWeekMonday(result.date)),
    [setWeek],
  );

  // Board (edit) vs report (view) — distinct endpoints, same envelope. Only the
  // mode-relevant query is `enabled`: the km-board is `weryfikator`/`admin`-only,
  // so firing it in `view` mode would 403 for the other roles. The disabled
  // query reports `isLoading: true` (status `pending` + `fetchStatus: idle`), so
  // `isLoading`/`data` MUST be read off `activeQ` (always the enabled one) only.
  const boardQ = useVehicleKmBoard(query, { enabled: mode === 'edit' });
  const reportQ = useVehicleKmReport(query, { enabled: mode === 'view' });
  const activeQ = mode === 'edit' ? boardQ : reportQ;
  const data = activeQ.data;
  const isLoading = activeQ.isLoading;
  const kmLowThreshold = data?.kmLowThreshold ?? null;

  // Optimistic save + clear mutations (edit only). Both are silent on success
  // (the optimistic cache patch is the feedback); the modal surfaces its own
  // error banner on reject, so no toast here. The mutations resolve/reject so
  // the dialog can await them and close-on-resolve / stay-open-on-reject.
  const setCellM = useSetVehicleDailyKm(query);
  const clearCellM = useClearVehicleDailyKm(query, {
    onError: () => toast.error(t('clear.error')),
  });

  const onSaveCell = useCallback(
    async (id: string, body: SetVehicleDailyKmDto) => {
      await setCellM.mutateAsync({ id, body });
    },
    [setCellM],
  );
  const onClearCell = useCallback(
    async (id: string, date: string) => {
      await clearCellM.mutateAsync({ id, date });
    },
    [clearCellM],
  );

  // Which (vehicle, cell) is open in the modal editor (edit/board only).
  const [editorTarget, setEditorTarget] = useState<KmEditorTarget | null>(null);
  const onOpenEditor = useCallback(
    (vehicle: VehicleKmBoardItemDto, cell: VehicleKmCellDto) => {
      const wdIdx = weekdayIndexMonFirst(cell.date);
      setEditorTarget({
        vehicleId: vehicle.id,
        plateNumber: vehicle.plateNumber,
        sideNumber: vehicle.sideNumber ?? null,
        carrierName: vehicle.carrier?.name ?? null,
        hasActiveDelegation: vehicle.hasActiveDelegation,
        cell,
        weekday: tWeekday(WEEKDAY_KEYS[wdIdx]),
        dateLabel: formatDayMonthYear(cell.date),
      });
    },
    [tWeekday],
  );

  // Which low day is open in «Wyjaśnij» (view boards only, §20.7.3).
  const [explainTarget, setExplainTarget] = useState<KmExplainTarget | null>(null);
  const onOpenExplain = useCallback(
    (vehicle: VehicleKmBoardItemDto, cell: VehicleKmCellDto) => {
      setExplainTarget({
        vehicleId: vehicle.id,
        plateNumber: vehicle.plateNumber,
        sideNumber: vehicle.sideNumber ?? null,
        carrierName: vehicle.carrier?.name ?? null,
        cell,
        weekday: tWeekday(WEEKDAY_KEYS[weekdayIndexMonFirst(cell.date)]),
        dateLabel: formatDayMonthYear(cell.date),
        canExplain: vehicle.canExplain,
      });
    },
    [tWeekday],
  );

  // Read-report «Tylko jeżdżące» filter — default ON in §7.7 (the report exists
  // for the vehicles that actually moved). The §7.8 tab passes
  // `inMotionDefault={false}` so the landing view shows the FULL fleet. Hides
  // rows with zero `drove` cells when on.
  const [inMotionOnly, setInMotionOnly] = useState(inMotionDefault);

  // Client-side row search — plate / side number / carrier. Lets the user jump
  // to a specific vehicle without scanning the list by eye, especially after a
  // week switch. Filters the visible rows only (no refetch).
  // docs/42 stage 3 (docs/14 §27.11): the carrier's own board searches the
  // plate / side number only — his rows all carry his own name — and says so
  // in the placeholder; the other five boards are unchanged.
  const [search, setSearch] = useState('');
  const searchNeedle = search.trim().toLowerCase();
  const searchCarrierName = myKmScope !== 'carrier';

  const allItems = useMemo(() => data?.items ?? [], [data]);
  const visibleItems: VehicleKmBoardItemDto[] = useMemo(() => {
    let rows = allItems;
    if (mode === 'view' && inMotionOnly) {
      rows = rows.filter(isDrivingRow);
    }
    if (searchNeedle) {
      // The shared vehicle matcher (plate + side number, docs/32) + carrier.
      rows = rows.filter(
        (v) =>
          vehicleMatchesQuery(v, searchNeedle) ||
          (searchCarrierName &&
            (v.carrier?.name?.toLowerCase().includes(searchNeedle) ?? false)),
      );
    }
    return rows;
  }, [allItems, mode, inMotionOnly, searchNeedle, searchCarrierName]);

  // Edit-mode progress helper: vehicles with ≥1 RECORDED day this week (a
  // «nie jeździ (domyślnie)» Sunday is not a record — docs/14 §23.3).
  const checked = allItems.filter(isFilledRow).length;

  // Tile 7 «PONIŻEJ PROGU» — over the whole board, like the other tiles.
  const lowTotals = useMemo(() => lowKmTotals(allItems), [allItems]);

  const [historyTarget, setHistoryTarget] =
    useState<VehicleKmBoardItemDto | null>(null);

  // Filtered-empty: the board HAS vehicles, but the active client filters
  // (in-motion and/or the search needle) left nothing visible — distinct from
  // a genuinely empty board. The search-driven case applies in BOTH modes.
  const filteredEmpty =
    !isLoading && allItems.length > 0 && visibleItems.length === 0;
  // Which message to show: search-needle takes priority over the in-motion note.
  const filteredEmptyMessage = searchNeedle
    ? t('search.noResults')
    : t('empty.noMotion');

  return (
    <section
      className={
        framed ? 'mx-auto max-w-screen-2xl px-4 sm:px-6 lg:px-10 xl:px-12 py-8' : undefined
      }
    >
      <header className="mb-6">
        <h1 className="text-2xl font-extrabold tracking-tight text-text">
          {myKmScope
            ? tMyKm('title')
            : mode === 'edit'
              ? t('title.board')
              : t('title.report')}
        </h1>
        <p className="mt-1 text-sm text-text-sub">
          {myKmScope
            ? // `count` — the viewer's teams: the dyspozytor's subtitle is an
              // ICU plural on it (T3, §7.9.21); the other scopes ignore it.
              tMyKm(`subtitle.${myKmScope}`, {
                week: isoWeekLabel(weekStart),
                count: viewerTeams(user).length,
              })
            : t('subtitle', { week: isoWeekLabel(weekStart) })}
        </p>
      </header>

      <KmHeaderTiles
        items={allItems}
        weekStart={weekStart}
        loading={isLoading}
        // §27.11 — «Z przebiegiem» / «Bez przebiegu» on the carrier's board only.
        variant={myKmScope === 'carrier' ? 'carrier' : 'default'}
        lowKm={
          lowKmMarks
            ? {
                count: lowTotals.low,
                unexplained: lowTotals.unexplained,
                threshold: kmLowThreshold,
                sortActive: sort === 'low',
                onToggleSort: () => setSort(sort === 'low' ? 'default' : 'low'),
              }
            : undefined
        }
      />

      {/* Read-only banner (report only) — §7.7.1b: the data-lag note JOINS this
          block as a consolidated second line (`lagNoteShort`, no lock clause —
          read-only cells aren't lockable), not a separate stacked note. */}
      {mode === 'view' ? (
        <div
          className="mb-4 rounded-lg border border-border bg-card px-4 py-3 text-sm text-text-sub"
          role="note"
        >
          <p>{myKmScope ? tMyKm('readOnlyBanner') : t('readOnlyBanner')}</p>
          <p className="mt-1 flex items-center gap-1.5 text-xs text-text-sub">
            <Info size={14} aria-hidden="true" className="shrink-0" />
            {t('lagNoteShort')}
          </p>
        </div>
      ) : null}

      {/* Control row — week nav + (edit) lag note + progress / (view) filter.
          §7.7.1b: on the EDIT board the data-lag note (fuller `lagNote`, incl.
          the today/future-locked clause) stands ALONE in the header control
          area, left slot beside <WeekNavigator>; it wraps to its own line on
          narrow widths. */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        {mode === 'view' ? (
          <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-border bg-input px-3 py-2 text-sm text-text">
            <Checkbox
              checked={inMotionOnly}
              onChange={(e) => setInMotionOnly(e.target.checked)}
            />
            {myKmScope === 'carrier'
              ? tMyKm('carrier.filterWithKm')
              : myKmScope
                ? tMyKm('filter.inMotionOnly')
                : t('filter.inMotionOnly')}
          </label>
        ) : (
          <div className="flex flex-col gap-1">
            <p
              className="flex items-center gap-1.5 text-xs text-text-sub"
              role="note"
            >
              <Info size={14} aria-hidden="true" className="shrink-0" />
              {t('lagNote')}
            </p>
            {!isLoading && allItems.length > 0 ? (
              <p className="text-sm text-text-sub" role="status">
                {t('progress', { checked, total: allItems.length })}
              </p>
            ) : null}
          </div>
        )}

        {/* §23.5 — right group: [Importuj z Frame] [week navigator]; below
            `sm` it wraps under the note, the button full width on top. */}
        <div
          className={cn(
            'flex flex-wrap items-center gap-2',
            canImport && 'w-full sm:w-auto',
          )}
        >
          {canImport ? (
            <Button
              ref={importButtonRef}
              type="button"
              size="sm"
              onClick={() => setImportOpen(true)}
              className="w-full sm:w-auto pointer-coarse:min-h-[44px]"
            >
              <FileSpreadsheet size={14} aria-hidden="true" />
              {t('import.action')}
            </Button>
          ) : null}
          <WeekNavigator weekStart={weekStart} onChange={setWeek} />
        </div>
      </div>

      {/* Vehicle search — filters the visible rows by plate / side / carrier so
          the user can jump straight to a vehicle after switching weeks — and,
          on internal boards, «Grupuj» / «Sortuj» (§20.7.4) on the same row. */}
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="relative w-full max-w-md sm:flex-1">
          <Search
            size={16}
            aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-sub"
          />
          <Input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={
              myKmScope === 'carrier'
                ? tMyKm('carrier.searchPlaceholder')
                : t('search.placeholder')
            }
            aria-label={t('search.label')}
            className="pl-9 pr-9"
          />
          {search ? (
            <button
              type="button"
              onClick={() => setSearch('')}
              aria-label={tCommon('clear')}
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1 text-text-sub hover:bg-input hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
            >
              <X size={14} aria-hidden="true" />
            </button>
          ) : null}
        </div>

        {/* docs/41 stage 5c — <SearchSelect>s named by the visible label
            (`<label htmlFor>` + its id, §26.5); no «all» row — every value is
            an arrangement, the URL wiring unchanged. */}
        {groupControl ? (
          <div className="flex items-center gap-2 text-sm text-text-sub">
            <label htmlFor="km-board-group" id="km-board-group-label">
              {t('group.label')}
            </label>
            <SearchSelect
              id="km-board-group"
              value={groupBy}
              onChange={(next) => setGroup(parseKmGroupBy(next, groupDefault))}
              options={groupOptions}
              className="w-auto min-w-[10rem]"
            />
          </div>
        ) : null}

        {lowKmMarks ? (
          <div className="flex items-center gap-2 text-sm text-text-sub">
            <label htmlFor="km-board-sort" id="km-board-sort-label">
              {t('sort.label')}
            </label>
            <SearchSelect
              id="km-board-sort"
              value={sort}
              onChange={(next) => setSort(parseKmSort(next))}
              options={sortOptions}
              className="w-auto min-w-[10rem]"
            />
          </div>
        ) : null}
      </div>

      {activeQ.isError && !data ? (
        // Load failure is not «no vehicles» — show it as an error with retry.
        <div className="rounded-xl border border-border bg-card shadow-card">
          <ErrorState {...queryErrorProps(activeQ)} />
        </div>
      ) : filteredEmpty ? (
        <div className="rounded-xl border border-border bg-card p-6 shadow-card">
          <EmptyState icon={Gauge} message={filteredEmptyMessage} />
        </div>
      ) : (
        <KmWeekGrid
          items={visibleItems}
          weekStart={weekStart}
          mode={mode}
          isLoading={isLoading}
          groupBy={groupBy}
          sort={sort}
          lowKmMarks={lowKmMarks}
          kmLowThreshold={kmLowThreshold}
          showSource={lowKmMarks}
          emptyTitle={
            myKmScope ? tMyKm('title') : t('empty.noVehicles')
          }
          emptyMessage={
            myKmScope
              ? myKmScope === 'carrier'
                ? tMyKm('empty.noVehicles.carrier')
                : tMyKm('empty.noVehicles.scoped')
              : mode === 'edit'
                ? t('empty.noVehicles')
                : t('empty.noAssigned')
          }
          onOpenEditor={mode === 'edit' ? onOpenEditor : undefined}
          onOpenExplain={mode === 'view' && lowKmMarks ? onOpenExplain : undefined}
          onOpenHistory={setHistoryTarget}
        />
      )}

      {/* Modal cell editor — board (edit) only */}
      {mode === 'edit' ? (
        <KmCellEditorDialog
          target={editorTarget}
          onOpenChange={(open) => {
            if (!open) setEditorTarget(null);
          }}
          onSave={onSaveCell}
          onClear={onClearCell}
        />
      ) : null}

      {/* «Importuj z Frame» — board (edit) + km.verify only (§23.5–§23.6) */}
      {canImport ? (
        <FrameImportDialog
          open={importOpen}
          onOpenChange={onImportOpenChange}
          onImported={onImported}
        />
      ) : null}

      {/* «Wyjaśnij» — view boards with the low-km modifier (§20.7.3) */}
      {mode === 'view' && lowKmMarks ? (
        <KmExplainDialog
          target={explainTarget}
          kmLowThreshold={kmLowThreshold}
          onOpenChange={(open) => {
            if (!open) setExplainTarget(null);
          }}
        />
      ) : null}

      <VehicleMonthKmModal
        vehicle={historyTarget}
        lowKmMarks={lowKmMarks}
        kmLowThreshold={kmLowThreshold}
        showSource={lowKmMarks}
        onOpenChange={(open) => {
          if (!open) setHistoryTarget(null);
        }}
      />
    </section>
  );
}
