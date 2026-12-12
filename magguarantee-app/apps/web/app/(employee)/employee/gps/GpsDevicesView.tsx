'use client';

// docs/14 §20.9.2 / docs/31 §6.3 (stage 11, 2026-11-05) — «Urządzenia GPS»,
// the registry of myfloat GPS trackers. Client view of `/employee/gps`;
// `page.tsx` gates it with `requirePermission('gps_devices.read')`.
//
//   header    «Urządzenia GPS» + subtitle; «Dodaj urządzenie» (`.manage`)
//   counters  4 <KpiCard> toggles — Wszystkie · Używane · Wolne · Serwis —
//             over the WHOLE registry (the api's `counts`, not the search);
//             pressing one sets `?status=`, pressing it again clears it
//   filters   search (`?q=` — number, device ID, plate / side number, carrier,
//             note; the api searches) · status <SearchSelect> (the same state
//             as the toggles; «Wszystkie statusy» pinned, docs/41 stage 5c) ·
//             «Wyczyść filtry»
//   table     <DataTable> sortable: Numer ↑ (default) · ID urządzenia (stage
//             13/17: «brak ID» when empty, empties last in both directions) ·
//             Status · Pojazd / przewoźnik · Notatka · Zmieniono · ⋯ (only
//             with `.manage`)
//
// Row actions by status (§20.9.2): `wolny` — mount… / to service / edit /
// delete; `uzywany` — unmount… / edit; `serwis` — back to free / edit /
// delete. «Edytuj» (was «Edytuj notatkę», stage 13) edits the ID and the
// note. The one-click transitions confirm with a short toast (the row
// changes its look). A row that changed under the user (another opiekun) →
// the api's 409 / 404 → toast + the registry is refetched
// (`useGpsErrorFeedback`).
//
// URL state: `?status=` and `?q=` are the source of truth (links come in with
// them — the Kontrola A2 footer, «Pokaż w rejestrze»), written with
// `router.replace`. The search box is local while typing and lands in the URL
// 300 ms after the last keystroke.

import {
  Link2,
  PackageOpen,
  Pencil,
  Plus,
  Satellite,
  SearchX,
  Trash2,
  Unlink,
  Wrench,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { GpsDeviceDto, GpsDeviceStatus } from '@magguarantee/shared';

import { VehicleStatusBadge } from '@/components/carrier/VehicleStatusBadge';
import { KpiCard, type KpiTone } from '@/components/dashboard/KpiCard';
import { GpsDeviceFormDialog } from '@/components/gps/GpsDeviceFormDialog';
import { GpsDeviceStatusBadge } from '@/components/gps/GpsDeviceStatusBadge';
import { GpsMountDialog } from '@/components/gps/GpsMountDialog';
import { GpsUnmountDialog } from '@/components/gps/GpsUnmountDialog';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { DataTable, type DataTableColumn } from '@/components/ui/DataTable';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input } from '@/components/ui/Input';
import { RowActionsMenu, type RowAction } from '@/components/ui/RowActionsMenu';
import { SearchSelect, type SearchSelectOption } from '@/components/ui/SearchSelect';
import { VehicleLabel } from '@/components/vehicles/VehicleLabel';
import { formatDateFull } from '@/lib/format/numbers';
import {
  GPS_QUERY_MAX,
  GPS_QUERY_PARAM,
  GPS_STATUS_ORDER,
  gpsRegistrySearch,
  normalizeGpsQuery,
  parseGpsRegistryUrl,
  parseGpsStatusParam,
  toggleGpsStatus,
  type GpsRegistryUrlState,
} from '@/lib/gps/url';
import { useCan } from '@/lib/hooks/useCan';
import { useGpsErrorFeedback } from '@/lib/hooks/useGpsErrorFeedback';
import {
  useDeleteGpsDevice,
  useGpsDevices,
  useSetGpsDeviceStatus,
} from '@/lib/hooks/useGpsDevices';
import { SUPPRESS_GLOBAL_ERROR } from '@/lib/query/globalErrors';
import { queryErrorProps } from '@/lib/query/queryErrorProps';

/** Search → URL delay (no request per keystroke). */
const SEARCH_DEBOUNCE_MS = 300;

const TILE: Record<GpsDeviceStatus, { tone: KpiTone; icon: typeof Satellite }> = {
  uzywany: { tone: 'green', icon: Link2 },
  wolny: { tone: 'neutral', icon: PackageOpen },
  serwis: { tone: 'orange', icon: Wrench },
};

/** Dialog / confirm target — one at a time. */
type Target =
  | { kind: 'form'; device: GpsDeviceDto | null }
  | { kind: 'mount'; device: GpsDeviceDto }
  | { kind: 'unmount'; device: GpsDeviceDto }
  | { kind: 'delete'; device: GpsDeviceDto };

export default function GpsDevicesView() {
  const t = useTranslations('gpsDevices');
  const tCommon = useTranslations('common');
  const canManage = useCan('gps_devices.manage');
  const feedback = useGpsErrorFeedback();

  // ── URL state ───────────────────────────────────────────────────────────
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const url = useMemo(() => parseGpsRegistryUrl(searchParams), [searchParams]);
  const statusOptions = useMemo<SearchSelectOption[]>(
    () => [
      { value: '', label: t('filters.statusAll'), pinned: true },
      ...GPS_STATUS_ORDER.map((s) => ({ value: s, label: t(`status.${s}`) })),
    ],
    [t],
  );

  /** Merges `patch` into the CURRENT query string (read at call time — the
   *  search timer fires after renders) and replaces the entry. */
  const replaceUrl = useCallback(
    (patch: Partial<GpsRegistryUrlState>) => {
      const current = parseGpsRegistryUrl(new URLSearchParams(window.location.search));
      const qs = gpsRegistrySearch({ ...current, ...patch });
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [router, pathname],
  );

  // ── Search box ⇄ `?q=` ──────────────────────────────────────────────────
  const [search, setSearch] = useState(url.q);
  const timerRef = useRef<number | null>(null);
  // The `q` this view wrote last, until the URL echoes it back.
  const pendingQRef = useRef<string | null>(null);

  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );

  // URL → box: a link / back-forward changed `?q=`. Our own write echoing back
  // is skipped, and text being typed right now wins.
  useEffect(() => {
    if (pendingQRef.current !== null) {
      const ours = pendingQRef.current === url.q;
      pendingQRef.current = null;
      if (ours) return;
    }
    if (timerRef.current !== null) return;
    setSearch((prev) => (normalizeGpsQuery(prev) === url.q ? prev : url.q));
  }, [url.q]);

  const onSearchChange = (value: string) => {
    setSearch(value);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      const next = normalizeGpsQuery(value);
      const current = normalizeGpsQuery(
        new URLSearchParams(window.location.search).get(GPS_QUERY_PARAM),
      );
      if (next === current) return;
      pendingQRef.current = next;
      replaceUrl({ q: next });
    }, SEARCH_DEBOUNCE_MS);
  };

  const setStatus = (status: GpsDeviceStatus | null) => replaceUrl({ status });

  const hasActiveFilters = url.status !== null || url.q !== '';
  const clearFilters = () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = null;
    pendingQRef.current = null;
    setSearch('');
    router.replace(pathname, { scroll: false });
  };

  // ── Data ────────────────────────────────────────────────────────────────
  const listQ = useGpsDevices({
    q: url.q || undefined,
    status: url.status ?? undefined,
  });
  const { data } = listQ;
  const counts = data?.counts;
  const total = counts ? counts.uzywany + counts.wolny + counts.serwis : null;

  // ── Dialogs & mutations ─────────────────────────────────────────────────
  const [target, setTarget] = useState<Target | null>(null);
  const closeTarget = (open: boolean) => {
    if (!open) setTarget(null);
  };

  const [pendingId, setPendingId] = useState<string | null>(null);
  const statusM = useSetGpsDeviceStatus({
    meta: SUPPRESS_GLOBAL_ERROR,
    onSuccess: (dto) => {
      toast.success(
        t('toast.statusChanged', { number: dto.number, status: t(`status.${dto.status}`) }),
      );
    },
    onError: (err) => {
      feedback.toast(err);
    },
    onSettled: () => setPendingId(null),
  });
  const deleteM = useDeleteGpsDevice({ meta: SUPPRESS_GLOBAL_ERROR });

  const setRowStatus = useCallback(
    (device: GpsDeviceDto, to: 'serwis' | 'wolny') => {
      setPendingId(device.id);
      statusM.mutate({ id: device.id, to });
    },
    [statusM],
  );

  // ── Table ───────────────────────────────────────────────────────────────
  const columns = useMemo<DataTableColumn<GpsDeviceDto>[]>(() => {
    const cols: DataTableColumn<GpsDeviceDto>[] = [
      {
        id: 'number',
        header: t('col.number'),
        width: 'tight',
        sortable: true,
        sortValue: (row) => row.number,
        cell: (row) => <span className="font-mono font-medium tabular-nums">{row.number}</span>,
      },
      {
        // Stage 13 — the device's own ID (free text ≤ 64, hence `break-all`).
        // No ID is legitimate (backfill, devices born in the vehicle form):
        // quiet «brak ID», no warning tone. `null` sorts last both ways.
        id: 'gpsId',
        header: t('col.gpsId'),
        className: 'min-w-[7rem] max-w-[14rem]',
        sortable: true,
        sortValue: (row) => row.gpsId,
        cell: (row) =>
          row.gpsId ? (
            <span className="break-all font-mono">{row.gpsId}</span>
          ) : (
            <span className="text-xs text-text-sub">{t('noGpsId')}</span>
          ),
      },
      {
        id: 'status',
        header: t('col.status'),
        width: 'tight',
        sortable: true,
        sortValue: (row) => GPS_STATUS_ORDER.indexOf(row.status),
        cell: (row) => <GpsDeviceStatusBadge status={row.status} />,
      },
      {
        id: 'vehicle',
        header: t('col.vehicle'),
        cell: (row) =>
          row.vehicle ? (
            <span className="flex flex-col gap-0.5">
              <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                {/* «WGM1234 · 117». Inline, not stacked: the carrier
                    already takes the cell's second line (a device row, the
                    vehicle is its context — two lines like «Zmiana»). */}
                <VehicleLabel
                  layout="inline"
                  plateNumber={row.vehicle.plateNumber}
                  sideNumber={row.vehicle.sideNumber}
                />
                {/* A wyłączona vehicle keeps its device (docs/31 §3 п. 28). */}
                {!row.vehicle.active ? <VehicleStatusBadge status="wylaczona" /> : null}
              </span>
              <span className="text-xs text-text-sub">{row.vehicle.carrier.name}</span>
            </span>
          ) : (
            <span className="text-text-sub">—</span>
          ),
      },
      {
        id: 'notes',
        header: t('col.notes'),
        width: 'flex',
        cell: (row) =>
          row.notes ? (
            <span className="line-clamp-2 break-words" title={row.notes}>
              {row.notes}
            </span>
          ) : (
            <span className="text-text-sub">—</span>
          ),
      },
      {
        id: 'changed',
        header: t('col.changed'),
        width: 'tight',
        sortable: true,
        sortDescFirst: true,
        sortValue: (row) => row.statusChangedAt,
        cell: (row) => (
          <span className="flex flex-col gap-0.5">
            <span className="tabular-nums">{formatDateFull(row.statusChangedAt)}</span>
            <span className="text-xs text-text-sub">
              {row.statusChangedBy?.name ?? t('changedBySystem')}
            </span>
          </span>
        ),
      },
    ];
    if (!canManage) return cols;
    cols.push({
      id: 'actions',
      header: <span className="sr-only">{t('col.actions')}</span>,
      align: 'right',
      width: 'tight',
      cell: (row) => {
        const busy = pendingId === row.id;
        // Stage 13 — «Edytuj»: the ID and the note (was «Edytuj notatkę»).
        const edit: RowAction = {
          key: 'edit',
          label: t('actions.edit'),
          icon: Pencil,
          onSelect: () => setTarget({ kind: 'form', device: row }),
        };
        const remove: RowAction = {
          key: 'delete',
          label: t('actions.delete'),
          icon: Trash2,
          destructive: true,
          disabled: busy,
          onSelect: () => setTarget({ kind: 'delete', device: row }),
        };
        const actions: RowAction[] =
          row.status === 'wolny'
            ? [
                {
                  key: 'mount',
                  label: t('actions.mount'),
                  icon: Link2,
                  disabled: busy,
                  onSelect: () => setTarget({ kind: 'mount', device: row }),
                },
                {
                  key: 'service',
                  label: t('actions.toService'),
                  icon: Wrench,
                  disabled: busy,
                  onSelect: () => setRowStatus(row, 'serwis'),
                },
                edit,
                remove,
              ]
            : row.status === 'uzywany'
              ? [
                  {
                    key: 'unmount',
                    label: t('actions.unmount'),
                    icon: Unlink,
                    onSelect: () => setTarget({ kind: 'unmount', device: row }),
                  },
                  edit,
                ]
              : [
                  {
                    key: 'free',
                    label: t('actions.toFree'),
                    icon: PackageOpen,
                    disabled: busy,
                    onSelect: () => setRowStatus(row, 'wolny'),
                  },
                  edit,
                  remove,
                ];
        return (
          <div className="flex items-center justify-end">
            <RowActionsMenu
              label={t('rowActions', { number: row.number })}
              actions={actions}
              // §20.9.2 — a 44 px target on touch screens.
              className="h-11 w-11 sm:h-9 sm:w-9"
            />
          </div>
        );
      },
    });
    return cols;
  }, [t, canManage, pendingId, setRowStatus]);

  const tileValue = (n: number | null | undefined) => (n == null ? '—' : String(n));
  const tilesLoading = listQ.isLoading;

  const openCreate = () => setTarget({ kind: 'form', device: null });

  return (
    <section className="px-4 sm:px-6 lg:px-10 xl:px-12 py-8">
      <div className="mb-6 flex flex-col justify-between gap-3 sm:flex-row sm:items-start">
        <div className="flex flex-col gap-1">
          <h1 className="text-2xl font-extrabold tracking-tight text-text">{t('title')}</h1>
          <p className="text-sm text-text-sub">{t('subtitle')}</p>
        </div>
        {canManage ? (
          <Button size="sm" onClick={openCreate} className="self-start">
            <Plus size={14} aria-hidden />
            {t('add')}
          </Button>
        ) : null}
      </div>

      {/* §20.9.2 / §15.3 — counters as toggles of `?status=` (whole registry). */}
      <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <KpiCard
          label={t('tiles.all')}
          value={tileValue(total)}
          loading={tilesLoading}
          icon={Satellite}
          tone="neutral"
          onClick={() => setStatus(null)}
          selected={url.status === null}
          ariaLabel={t('tiles.allAria', { label: t('tiles.all'), count: tileValue(total) })}
        />
        {GPS_STATUS_ORDER.map((status) => {
          const label = t(`status.${status}`);
          const value = tileValue(counts?.[status]);
          return (
            <KpiCard
              key={status}
              label={label}
              value={value}
              loading={tilesLoading}
              icon={TILE[status].icon}
              tone={TILE[status].tone}
              onClick={() => setStatus(toggleGpsStatus(url.status, status))}
              selected={url.status === status}
              ariaLabel={t('tiles.filterAria', { label, count: value })}
            />
          );
        })}
      </div>

      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center">
        <Input
          type="search"
          className="sm:max-w-xs"
          placeholder={t('filters.search')}
          aria-label={t('filters.search')}
          maxLength={GPS_QUERY_MAX}
          value={search}
          onChange={(e) => onSearchChange(e.target.value)}
        />
        <SearchSelect
          id="gps-status-filter"
          ariaLabel={t('filters.status')}
          className="sm:max-w-[14rem]"
          value={url.status ?? ''}
          onChange={(next) => setStatus(parseGpsStatusParam(next))}
          options={statusOptions}
        />
        {hasActiveFilters || search.trim() !== '' ? (
          <Button type="button" variant="ghost" size="sm" onClick={clearFilters} className="self-start sm:self-auto">
            {t('filters.clear')}
          </Button>
        ) : null}
      </div>

      <DataTable
        caption={t('title')}
        rows={data?.items ?? []}
        columns={columns}
        rowKey={(r) => r.id}
        defaultSort={{ id: 'number', dir: 'asc' }}
        isLoading={listQ.isLoading}
        {...queryErrorProps(listQ)}
        hasActiveFilters={hasActiveFilters}
        empty={
          <EmptyState
            icon={Satellite}
            title={t('empty.title')}
            message={t('empty.message')}
            action={
              canManage ? (
                <Button size="sm" onClick={openCreate}>
                  <Plus size={14} aria-hidden />
                  {t('add')}
                </Button>
              ) : undefined
            }
          />
        }
        emptyFiltered={
          <EmptyState
            icon={SearchX}
            title={t('empty.filtered')}
            message={t('empty.filteredMessage')}
            action={
              <Button type="button" variant="outline" size="sm" onClick={clearFilters}>
                {tCommon('clearFilters')}
              </Button>
            }
          />
        }
      />

      {canManage ? (
        <>
          <GpsDeviceFormDialog
            open={target?.kind === 'form'}
            onOpenChange={closeTarget}
            device={target?.kind === 'form' ? target.device : null}
          />
          <GpsMountDialog
            open={target?.kind === 'mount'}
            onOpenChange={closeTarget}
            device={target?.kind === 'mount' ? target.device : null}
          />
          <GpsUnmountDialog
            open={target?.kind === 'unmount'}
            onOpenChange={closeTarget}
            device={target?.kind === 'unmount' ? target.device : null}
          />
          <ConfirmDialog
            open={target?.kind === 'delete'}
            onOpenChange={closeTarget}
            title={t('delete.title', {
              number: target?.kind === 'delete' ? target.device.number : '',
            })}
            body={t('delete.body')}
            confirmLabel={t('actions.delete')}
            cancelLabel={tCommon('cancel')}
            onConfirm={async () => {
              if (target?.kind !== 'delete') return;
              const { device } = target;
              try {
                await deleteM.mutateAsync(device.id);
                toast.success(t('toast.deleted', { number: device.number }));
              } catch (err) {
                // A stale row (mounted / deleted meanwhile) is refetched and the
                // confirm closes; anything else keeps it open for a retry.
                if (!feedback.toast(err).stale) throw err;
              }
            }}
          />
        </>
      ) : null}
    </section>
  );
}
