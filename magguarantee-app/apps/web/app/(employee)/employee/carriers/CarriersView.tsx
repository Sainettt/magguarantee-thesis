'use client';

// Admin CRUD — carriers.
//
// Client view of `/employee/carriers`; the route's own `page.tsx` (same
// directory) gates it server-side with `requirePermission('carriers.read',
// { onDenied: 'forbidden' })`, mirrored at the edge by `PATH_PERMISSIONS` in
// `lib/roles.ts` (UWAGI #17). The opiekun reaches it too (Phase 5.1) — rows
// are ownership-scoped by the API.
//
// Carrier card relay (docs/14 §19.9.1, 2026-11-12): a «brak» of the card — a
// «Brak: …» chip or a «Brakujące dokumenty» row — closes the card and opens
// the single create form (`lockedCarrier`) or <CarrierDocumentUploadDialog>.
// «Anuluj» / Esc / × of that form reopen the card at once; a save reopens it
// once the carrier is refetched (`refreshCarrier`), so the fixed brak never
// blinks. The card reads the carrier BY ID from the live cache (`detailId`),
// not from the clicked row's snapshot. No chaining: the remaining braki in the
// reopened card are the next step. The table's chips stay static (§19.9.7).
//
// Carrier chain (docs/14 §19.11.4, stage 7 of §19.11.13, 2026-11-19) — that
// relay generalised: carrier card → fleet dialog (tab) → item card → item
// form, ONE dialog open at a time. One state (`carrierChainReducer`) says
// what is open and what it keeps of its parents; ×, Esc and «Zamknij» /
// «Wstecz» go one level up. The card's «Flota» strip (`useCarrierFleet`, on
// while any level is open or a return waits) opens <CarrierFleetDialog> on its
// tab; a row opens the editable item card (footer «Wstecz»); its «Edytuj»
// (`fleet.write`) opens the edit form, which returns to that card — at once on
// a cancel, after the refetch on a save (the ticket: any other action of the
// page drops the return); a record that is gone → the fleet dialog, same tab.
// «Dodaj …» → the create form (`lockedCarrier`) → the fleet dialog, same tab,
// focus on the new row. The §19.9.1 relay is the same step under the card. The
// carrier card's «Edytuj» → the edit sheet → the table, as before (decision
// 15). «Saved» of an edit is read from the mutation cache (`savedSince`, W15),
// a create reports its record through `onCompleted`.
//
// «Do uzupełnienia» (docs/14 §19.11.5, stage 8, 2026-11-19) — every badge of
// the page joins the chain (the hosts pass `onFillPending`; the cards and the
// fleet dialog gate the write right, §19.11.9):
//   - the card's header / field badge → the chain's carrier form at the first
//     / that field → the REFRESHED card (a cancel at once), focus on the first
//     remaining badge;
//   - the carrier ROW badge (`context="tableRow"`, stops row activation):
//     case 1 (own marks + `carriers.write`) → the carrier form, no card → the
//     table; case 2 (fleet marks, or no `carriers.write`) → the fleet dialog on
//     the first marked readable tab, the card its unseen parent; otherwise
//     static. A chain begun there ends on the row's `<tr>` (`tableFocus`);
//   - a fleet row's badge → the item form → the fleet dialog, same tab, focus
//     on that badge (gone → its row);
//   - an item card's badges → the item form → the refreshed card.
// The row's name says it is marked (`rowHint`). Decisions: `carrierChainModel.ts`.
//
// The archive (docs/39, docs/14 §19.17, 2026-11-25) — «Robocze / Archiwum»
// tabs (`?view=archive`), each its own list, columns and row menu. A working
// row: «Archiwizuj» (`carriers.archive`) and «Usuń trwale» (`carriers.delete`);
// an archived row opens the read-only card page (`/employee/opieka/carriers/
// {login}?id=`) and offers «Przywróć» / «Usuń trwale». The dialogs and their
// 409 steps: <CarrierArchiveDialogs>. The «Aktywny» column and filter are gone
// — a carrier is working or archived.

import {
  Archive,
  ArchiveRestore,
  Building2,
  FileText,
  KeyRound,
  Pencil,
  PlayCircle,
  Plus,
  SearchX,
  Trash2,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { CarrierDto } from '@magguarantee/shared';

import { Button } from '@/components/ui/Button';
import { DataTable, type DataTableColumn } from '@/components/ui/DataTable';
import { RowActionsMenu, type RowAction } from '@/components/ui/RowActionsMenu';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input } from '@/components/ui/Input';
import { SearchSelect, type SearchSelectOption } from '@/components/ui/SearchSelect';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/Tabs';
import { CarrierOnboardingWizard } from '@/components/carrier-onboarding/CarrierOnboardingWizard';
import {
  CarrierOnboardingProvider,
  useCarrierOnboarding,
} from '@/components/carrier-onboarding/useCarrierOnboarding';
import { CarrierArchiveDialogs } from '@/components/carriers/CarrierArchiveDialogs';
import {
  CARRIERS_VIEW_PARAM,
  carrierArchiveTarget,
  carrierCardHref,
  carriersViewFromParam,
  carriersViewHref,
  type CarrierArchiveRequest,
  type CarrierLifecycleAction,
} from '@/components/carriers/carrierArchiveModel';
import { CarrierDetailModal } from '@/components/carriers/CarrierDetailModal';
import { CarrierDocumentUploadDialog } from '@/components/carriers/CarrierDocumentUploadDialog';
import { CarrierFleetDialog } from '@/components/carriers/CarrierFleetDialog';
import { CarrierResetPasswordDialogs } from '@/components/carriers/CarrierResetPasswordDialogs';
import {
  CARRIER_CHAIN_CLOSED,
  NO_FLEET_RECORDS,
  carrierChainAfterRefresh,
  carrierChainItemRecord,
  carrierChainReducer,
  carrierChainRefreshPlan,
  carrierChainReturn,
  carrierChainView,
  carrierFleetHas,
  carrierRowAriaLabel,
  carrierRowBadgeAction,
  carrierRowBadgeProps,
  refreshCarrierChain,
  returnTickets,
  withFleetRecord,
  type CarrierCardTask,
  type CarrierChainRefreshDeps,
  type CarrierFleetRecords,
  type CarrierRowRights,
} from '@/components/carriers/carrierChainModel';
import type {
  CarrierFleetRowArgs,
  CarrierFleetRowHandler,
} from '@/components/carriers/carrierFleetDialogModel';
import { MissingDocumentsChip } from '@/components/carriers/MissingDocumentsChip';
import { DriverDetailModal } from '@/components/drivers/DriverDetailModal';
import { PendingDataBadge } from '@/components/fleet/PendingDataBadge';
import { pendingFleetTotal } from '@/components/fleet/pendingDataLabels';
import { OnboardingMissingBadge } from '@/components/carriers/OnboardingMissingBadge';
import { TrailerDetailModal } from '@/components/trailers/TrailerDetailModal';
import { VehicleDetailModal } from '@/components/vehicles/VehicleDetailModal';
import { getDriver } from '@/lib/api/drivers';
import { getTrailer } from '@/lib/api/trailers';
import { getVehicle } from '@/lib/api/vehicles';
import {
  focusTableRow,
  rowAnchorProps,
  savedSince,
  type FleetEditOutcome,
} from '@/lib/forms/fleetEditRelay';
import type { LockedCarrier } from '@/lib/forms/fleetFormMode';
import { PENDING_JUMP_FIRST, type PendingJumpRequest } from '@/lib/forms/pendingJump';
import { formatDateTime } from '@/lib/format/numbers';
import { useAuth } from '@/lib/hooks/useAuth';
import { useCan } from '@/lib/hooks/useCan';
import { useArchivedCarriers } from '@/lib/hooks/useCarrierArchive';
import { useCarrierFleet, type CarrierFleetType } from '@/lib/hooks/useCarrierFleet';
import { refreshCarrier, useCarrier, useCarriers } from '@/lib/hooks/useCarriers';
import { useOpiekuni } from '@/lib/hooks/useLookups';
import { queryErrorProps } from '@/lib/query/queryErrorProps';
import { personOptions } from '@/lib/search/options/personOption';

import { DriverFormDialog } from '@/app/(employee)/employee/drivers/DriverFormDialog';
import { TrailerFormDialog } from '@/app/(employee)/employee/trailers/TrailerFormDialog';
import { VehicleFormDialog } from '@/app/(employee)/employee/vehicles/VehicleFormDialog';

import { CarrierFormDialog } from './CarrierFormDialog';

/** `login — name` — the carrier text of the wizard and the fleet forms. */
function carrierLabelOf(row: Pick<CarrierDto, 'login' | 'name'>): string {
  return row.login + (row.name ? ` — ${row.name}` : '');
}

/** The refetch before a save's return (§19.9.1 п. 4) — the real api and caches. */
const CHAIN_REFRESH: CarrierChainRefreshDeps = {
  refreshCarrier,
  fetchOne: { vehicles: getVehicle, trailers: getTrailer, drivers: getDriver },
};

/** The fleet dialog is always mounted (W6) — closed, before any carrier is in play. */
const NO_FLEET_CARRIER: Pick<CarrierDto, 'name' | 'login' | 'pendingFleet'> = {
  name: null,
  login: '',
  pendingFleet: { vehicles: 0, trailers: 0, drivers: 0 },
};

/** One opening of a form of the chain (or the upload dialog) — read and cleared once by its close. */
interface FormSession {
  openedAt: number;
  /** The record an edit form changes (`savedSince`); `null` — a create / an upload. */
  recordId: string | null;
}

export default function CarriersView() {
  // The wizard's state lives in a Context so the page, the table cells
  // (Continue setup button), and the wizard itself all share the same store.
  return (
    <CarrierOnboardingProvider>
      <CarriersViewInner />
      <CarrierOnboardingWizard />
    </CarrierOnboardingProvider>
  );
}

function CarriersViewInner() {
  const t = useTranslations('carriers');
  const tWizard = useTranslations();
  const tCommon = useTranslations('common');
  const tConfirm = useTranslations('confirmDelete');
  const tReset = useTranslations('carriers.resetPassword');
  const tA11y = useTranslations('fleet.a11y');
  const tPending = useTranslations('pendingData');
  const { user } = useAuth();
  // scope: opiekun's list endpoint is auto-scoped to their own carriers
  // (Phase 5.1 backend), so the "filter by opiekun" select is meaningless for
  // them — they would only ever see themselves in the dropdown. A data-scope
  // question (whose carriers the list holds), not a permission.
  const isOpiekun = user?.role === 'opiekun';
  // docs/39 (§19.17): a carrier's lifecycle is «Archiwizuj» / «Przywróć»
  // (`carriers.archive` — admin and the opiekun of his own carriers) and
  // «Usuń trwale» (`carriers.delete` — admin only). There is no «Aktywny»
  // any more: a carrier is working or in the archive.
  const canArchive = useCan('carriers.archive');
  const canHardDelete = useCan('carriers.delete');
  const [search, setSearch] = useState('');
  const [opiekunId, setOpiekunId] = useState<string>('');
  // Onboarding-completeness filter — single boolean (replaces the old
  // enum-backed multi-select). Maps directly to the API's `onboardingComplete`
  // query param (see CarrierFiltersSchema in @magguarantee/shared). «Robocze»
  // only; switching the view clears it.
  const [onboardingFilter, setOnboardingFilter] = useState<
    '' | 'true' | 'false'
  >('');

  // §19.17.1 (D1) — «Robocze / Archiwum»: two lists with their own columns
  // and actions, picked by `?view=archive` (none = «Robocze») so «Wróć do
  // archiwum» of the archived card lands back here. Only the shown list runs.
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const listView = carriersViewFromParam(searchParams.get(CARRIERS_VIEW_PARAM));
  const isArchive = listView === 'archive';
  const searchTerm = search.length >= 2 ? search : undefined;

  const listQ = useCarriers(
    {
      q: searchTerm,
      opiekunId: opiekunId || undefined,
      onboardingComplete:
        onboardingFilter === '' ? undefined : onboardingFilter === 'true',
      limit: 50,
    },
    { enabled: !isArchive },
  );
  const { data, isLoading } = listQ;
  // Newest archives first, as the api orders them; no sorting here.
  const archiveQ = useArchivedCarriers(
    { q: searchTerm, opiekunId: opiekunId || undefined, limit: 50 },
    { enabled: isArchive },
  );

  const opiekuniQ = useOpiekuni();
  // docs/41 stage 5c (docs/14 §26.9) — the two filters are <SearchSelect>s,
  // the local state unchanged; «Wszyscy …» / «Onboarding: wszyscy» a pinned
  // row with `value=""` (SS3). An opiekun reads «name», his login below.
  const opiekunOptions = useMemo<SearchSelectOption[]>(
    () => [
      { value: '', label: t('filters.allOpiekun'), pinned: true },
      ...personOptions(opiekuniQ.data ?? []),
    ],
    [opiekuniQ.data, t],
  );
  const onboardingOptions = useMemo<SearchSelectOption[]>(
    () => [
      { value: '', label: t('filters.allOnboarding'), pinned: true },
      { value: 'false', label: t('filters.onlyIncomplete') },
      { value: 'true', label: t('filters.onlyCompleteOnboarding') },
    ],
    [t],
  );

  const wizard = useCarrierOnboarding();

  // Edit-mode sheet stays separate from the wizard — they have different
  // success semantics (edit toasts + closes; wizard chains forward).
  const [sheetOpen, setSheetOpen] = useState(false);
  const [target, setTarget] = useState<CarrierDto | null>(null);

  // Phase 6 — read-only detail modal. A plain row click opens this; its
  // «Edytuj» action closes it and opens the edit Sheet (docs/14 §6.11). It
  // is never open at the same time as the Sheet or another dialog of the
  // chain (§19.11.4 — one state says which one is open).
  //
  // §19.9.1 п. 4 — the card shows the carrier BY ID from the live cache: the
  // list row (refetched after every change), else — when a change took the
  // carrier out of the filtered list — its detail entry; the clicked row is
  // only the last resort while that loads. The chain keeps its carrier after
  // it closes, so the card (and the dialogs under it) stay mounted closed and
  // the next open gets the dialog's initial focus (W6).
  const qc = useQueryClient();
  const canWriteFleet = useCan('fleet.write');
  const canWriteCarrier = useCan('carriers.write');
  const [chain, dispatch] = useReducer(carrierChainReducer, CARRIER_CHAIN_CLOSED);
  const view = carrierChainView(chain);
  const carrierId = chain.carrierId;
  const [detailSnapshot, setDetailSnapshot] = useState<CarrierDto | null>(null);
  const listCarrier =
    carrierId !== null ? (data?.items.find((c) => c.id === carrierId) ?? null) : null;
  const detailFallbackQ = useCarrier(
    view.fleetEnabled && carrierId !== null && listCarrier === null ? carrierId : null,
  );
  const detailCarrier =
    carrierId !== null ? (listCarrier ?? detailFallbackQ.data ?? detailSnapshot) : null;
  // The card and the chain's carrier form stay mounted closed (W6) — primed
  // with the list's first row until the chain has a carrier of its own.
  const cardCarrier = detailCarrier ?? data?.items[0] ?? null;
  const lockedCarrier = useMemo<LockedCarrier | null>(
    () =>
      detailCarrier
        ? {
            id: detailCarrier.id,
            label: carrierLabelOf(detailCarrier),
            name: detailCarrier.name ?? detailCarrier.login,
          }
        : null,
    [detailCarrier],
  );

  // §19.11.2 — the carrier's fleet: the card's strip and the fleet dialog read
  // the same lists, on while ANY level of the chain is open or a return waits
  // (stage 6 note 2) — so a save's invalidation refetches them.
  const fleet = useCarrierFleet(carrierId, { enabled: view.fleetEnabled });
  // §19.11.9 — what the carrier ROW badge may open (case 1: `carriers.write`;
  // case 2: a type's read right — the viewer's, the same gate as the tabs).
  const canReadVehicles = fleet.vehicles.canRead;
  const canReadTrailers = fleet.trailers.canRead;
  const canReadDrivers = fleet.drivers.canRead;
  const rowRights = useMemo<CarrierRowRights>(
    () => ({
      canWriteCarrier,
      canRead: { vehicles: canReadVehicles, trailers: canReadTrailers, drivers: canReadDrivers },
    }),
    [canWriteCarrier, canReadVehicles, canReadTrailers, canReadDrivers],
  );
  // The item cards: the last record of each type (its card reopens on it),
  // read by id from the live list; the list's first row primes a card that
  // was never opened (`carrierChainItemRecord`). The edit form's record is
  // taken when «Edytuj» is clicked.
  const [lastItem, setLastItem] = useState<CarrierFleetRecords>(NO_FLEET_RECORDS);
  const [editRecord, setEditRecord] = useState<CarrierFleetRecords>(NO_FLEET_RECORDS);
  const vehicleItem = carrierChainItemRecord(lastItem.vehicles, fleet.vehicles.items);
  const trailerItem = carrierChainItemRecord(lastItem.trailers, fleet.trailers.items);
  const driverItem = carrierChainItemRecord(lastItem.drivers, fleet.drivers.items);

  // A save reopens the parent only after the refetch; anything the operator
  // opens meanwhile (another row, the wizard, a row action) cancels that.
  const [tickets] = useState(returnTickets);
  const cancelPendingReturn = useCallback(() => {
    tickets.cancel();
    dispatch({ type: 'abandon' });
  }, [tickets]);
  // Read by the form callbacks — an edit form closes from its mutation's
  // `onSuccess`, after the render that wired it.
  const latest = useRef({ chain, fleet });
  latest.current = { chain, fleet };
  const formSession = useRef<FormSession | null>(null);

  // §19.11.4 — a chain begun at the row badge ends on the row's `<tr>`: its
  // dialogs hand focus back to the badge, which a save may have removed. A
  // passive effect of the page — it runs after the closing dialog's restore.
  useEffect(() => {
    if (chain.tableFocus) focusTableRow(document, chain.tableFocus.id);
  }, [chain.tableFocus]);

  // §19.17.2–4 — «Archiwizuj» / «Przywróć» / «Usuń trwale» of a row: one flow
  // of <CarrierArchiveDialogs>, the row menus gate the rights.
  const [lifecycle, setLifecycle] = useState<CarrierArchiveRequest | null>(null);

  // Password reset (2026-07-30). Available to admin AND opiekun — the endpoint
  // allows both and enforces ownership server-side (`@OpiekunOwns`), and the
  // opiekun's list is already scoped to their own carriers.
  const [resetTarget, setResetTarget] = useState<CarrierDto | null>(null);
  const openResetPassword = useCallback(
    (row: CarrierDto) => {
      cancelPendingReturn();
      setResetTarget(row);
    },
    [cancelPendingReturn],
  );

  const openCreate = () => {
    cancelPendingReturn();
    // The "+ Add carrier" button opens the wizard, NOT the standalone create
    // sheet — the wizard guides the operator through vehicle/trailer/driver
    // right after. The wizard's CarrierFormDialog handles step 1 internally.
    wizard.start();
  };
  const openEdit = useCallback(
    (row: CarrierDto) => {
      cancelPendingReturn();
      setTarget(row);
      setSheetOpen(true);
    },
    [cancelPendingReturn],
  );
  // A plain row click opens the read-only detail modal (not the edit Sheet);
  // the action-column pencil button still jumps straight to edit. A new chain.
  const openDetail = (row: CarrierDto) => {
    cancelPendingReturn();
    setDetailSnapshot(row);
    dispatch({ type: 'openCarrier', carrierId: row.id });
  };
  // ×, Esc, the overlay, «Zamknij» / «Wstecz» of the card, the fleet dialog
  // and the item cards — one level up (the card: the table). «Edytuj» of a
  // card closes it through this too, right before its `onEdit`.
  const up = useCallback((open: boolean) => {
    if (!open) dispatch({ type: 'up' });
  }, []);
  // Detail modal «Edytuj» — the modal has already closed itself; open the
  // existing edit Sheet for the same carrier (decision 15: then the table).
  const editFromDetail = () => {
    if (detailCarrier) openEdit(detailCarrier);
  };

  // ── §19.11.4 — the chain card → fleet dialog → item card → form ──
  const beginForm = useCallback((recordId: string | null) => {
    formSession.current = { openedAt: Date.now(), recordId };
  }, []);
  // §19.11.5 — the carrier ROW badge (it stops row activation itself), a new
  // chain each. Case 1: the carrier form at the first marked field, no card;
  // back to the table. Case 2: the fleet dialog on the first marked readable
  // tab; «Wstecz» → the card, its × → the table.
  const fillCarrierFromRow = useCallback(
    (row: CarrierDto) => {
      cancelPendingReturn();
      setDetailSnapshot(row);
      beginForm(row.id);
      dispatch({ type: 'fillCarrierFromRow', carrierId: row.id });
    },
    [cancelPendingReturn, beginForm],
  );
  const openFleetFromRow = useCallback(
    (row: CarrierDto, tab: CarrierFleetType) => {
      cancelPendingReturn();
      setDetailSnapshot(row);
      dispatch({ type: 'openFleetFromRow', carrierId: row.id, tab });
    },
    [cancelPendingReturn],
  );
  // A «Do uzupełnienia» of the carrier card (the card gates `carriers.write`):
  // the carrier form at that field / the first; back to the refreshed card.
  const fillCarrier = (field: PendingJumpRequest) => {
    if (carrierId === null) return;
    beginForm(carrierId);
    dispatch({ type: 'fillCarrier', field });
  };
  // §19.9.1 — a brak of the card: the single create, or the upload dialog.
  const startTask = (task: CarrierCardTask) => {
    beginForm(null);
    dispatch({ type: 'startTask', task });
  };
  const openFleet = useCallback((tab: CarrierFleetType) => {
    dispatch({ type: 'openFleet', tab });
  }, []);
  const selectFleetTab = useCallback((tab: CarrierFleetType) => {
    dispatch({ type: 'tab', tab });
  }, []);
  const openItem: CarrierFleetRowHandler = (...args) => {
    setLastItem((prev) => withFleetRecord(prev, ...args));
    dispatch({ type: 'openItem', item: { type: args[0], id: args[1].id } });
  };
  // «Edytuj» of an item card (only with `fleet.write`): the record as the card
  // shows it at the click; back to that card (decision 10).
  const editItem = (...args: CarrierFleetRowArgs) => {
    beginForm(args[1].id);
    setEditRecord(withFleetRecord(NO_FLEET_RECORDS, ...args));
    dispatch({ type: 'editItem', item: { type: args[0], id: args[1].id } });
  };
  // A «Do uzupełnienia» of an item card (its key, or `'first'` for the header
  // one) or of a fleet row (`'first'`) — the card / the dialog gates
  // `fleet.write`: the item's edit form at that field; back to that card, or to
  // the fleet dialog on the same tab (the open level decides).
  const fillItem = (field: PendingJumpRequest, ...args: CarrierFleetRowArgs) => {
    beginForm(args[1].id);
    setEditRecord(withFleetRecord(NO_FLEET_RECORDS, ...args));
    dispatch({ type: 'fillItem', item: { type: args[0], id: args[1].id }, field });
  };
  const fillFromFleetRow: CarrierFleetRowHandler = (...args) => fillItem(PENDING_JUMP_FIRST, ...args);
  // «Dodaj …» of the fleet dialog (it gates `fleet.write` itself).
  const addItem = (type: CarrierFleetType) => {
    beginForm(null);
    dispatch({ type: 'addItem', itemType: type });
  };

  // A form of the chain (or the upload dialog) closed: the parent at once (the
  // table, too — the row badge's carrier form), or — after a save — once the
  // refetch is back and the hooks hold its rows; a record that is gone sends
  // the item card's return to its fleet tab.
  const returnFromForm = useCallback(
    (outcome: FleetEditOutcome, createdId: string | null) => {
      const { chain: now, fleet: nowFleet } = latest.current;
      const open = now.shown ? now.open : null;
      const id = now.carrierId;
      if (open === null || id === null) return;
      const inList = open.level === 'itemEdit' ? carrierFleetHas(nowFleet, open.item) : true;
      const next = carrierChainReturn(open, outcome, { inList, createdId });
      const plan = carrierChainRefreshPlan(open);
      if (next === null || plan === null) return;
      if (!next.wait || next.to === null) {
        dispatch({ type: 'show', to: next.to });
        return;
      }
      const target = next.to;
      const ticket = tickets.take();
      dispatch({ type: 'await', to: target });
      void refreshCarrierChain(qc, plan, id, CHAIN_REFRESH).then((found) => {
        if (!tickets.valid(ticket)) return;
        const to = carrierChainAfterRefresh(target, found, id);
        if (to.level === 'item' && found !== null) {
          setLastItem((prev) => withFleetRecord(prev, ...found));
        }
        dispatch({ type: 'show', to });
      });
    },
    [qc, tickets],
  );
  /** Once per opening: a cancel during a save is followed by the save's own close. */
  const takeFormSession = () => {
    const session = formSession.current;
    formSession.current = null;
    return session;
  };
  // «Anuluj» / Esc / × — and an edit's successful save, which closes through
  // the same `onClose` (W15: «saved» is read from the mutation cache).
  const formClosed = () => {
    const session = takeFormSession();
    if (!session) return;
    const saved =
      session.recordId !== null &&
      savedSince(qc.getMutationCache(), session.recordId, session.openedAt);
    returnFromForm(saved ? 'saved' : 'cancelled', null);
  };
  // A create went through — `onCompleted` replaces `onClose` (§19.9.2).
  const createCompleted = (created: { id: string }) => {
    if (!takeFormSession()) return;
    returnFromForm('saved', created.id);
  };
  const documentSaved = () => {
    if (!takeFormSession()) return;
    returnFromForm('saved', null);
  };
  /** `'create'` / `'edit'` while that type's form is open, else `null`. */
  const formMode = (type: CarrierFleetType) =>
    view.form?.type === type ? view.form.mode : null;
  /** The «Do uzupełnienia» field that type's open form jumps to (§19.11.7). */
  const formField = (type: CarrierFleetType) =>
    view.form?.type === type ? (view.form.field ?? undefined) : undefined;

  // Memoised so the `columns` useMemo can list it as a dep without churning
  // on every render. The wizard methods are themselves stable.
  const resumeOnboarding = useCallback(
    (row: CarrierDto) => {
      cancelPendingReturn();
      // Mirror the create-flow label format (`login — name`) so steps 2..4
      // can render it without depending on the carriers list query.
      wizard.resume({
        carrierId: row.id,
        carrierLabel: carrierLabelOf(row),
        onboarding: row.onboarding,
      });
    },
    [wizard, cancelPendingReturn],
  );

  const openLifecycle = useCallback(
    (action: CarrierLifecycleAction, row: CarrierDto) => {
      cancelPendingReturn();
      setLifecycle({ action, carrier: carrierArchiveTarget(row) });
    },
    [cancelPendingReturn],
  );
  // D2 — an archived row opens the read-only card PAGE (by id: the opieka
  // card resolves working carriers through `/fleet/opiekun`, which has none).
  const openArchivedCard = useCallback(
    (row: CarrierDto) => router.push(carrierCardHref(row.login, row.id)),
    [router],
  );
  // D1 — `router.replace` (no history entry); search and opiekun stay, the
  // onboarding filter («Robocze» only) goes.
  const switchView = (next: string) => {
    const target = carriersViewFromParam(next);
    if (target === listView) return;
    cancelPendingReturn();
    setOnboardingFilter('');
    router.replace(carriersViewHref(pathname, searchParams.toString(), target), {
      scroll: false,
    });
  };

  const hasActiveFilters = Boolean(
    search.length >= 2 || opiekunId || (!isArchive && onboardingFilter),
  );
  const clearFilters = () => {
    setSearch('');
    setOpiekunId('');
    setOnboardingFilter('');
  };

  const columns = useMemo<DataTableColumn<CarrierDto>[]>(
    () => [
      {
        id: 'login',
        header: t('fields.login'),
        width: 'tight',
        cell: (row) => <span className="font-mono">{row.login}</span>,
      },
      {
        id: 'name',
        header: t('fields.name'),
        // Flex column — name + missing-onboarding chips stack vertically
        // (chips wrap below the name) so the row breathes when up to 3 chips
        // are present. min-w-[200px] keeps short names readable.
        width: 'flex',
        className: 'min-w-[200px]',
        cell: (row) => (
          // The row anchor lets the page focus this row's <tr> (§19.11.4).
          <div {...rowAnchorProps(row.id)} className="flex flex-col gap-1 min-w-0">
            <span className="font-semibold truncate">{row.name ?? '—'}</span>
            {/* Onboarding chips + «Brak dokumentów» (docs/14 §19.3) + «Do
                uzupełnienia» (§19.10.1 — own marks, fleet counts in the
                title) share one wrapping row; each renders nothing when all
                is well. The chips stay static (§19.9.7); the badge is a
                button by §19.11.5 cases 1–2 (`carrierRowBadgeAction`). */}
            {(!row.onboarding.isComplete ||
              row.missingDocuments.length > 0 ||
              row.pendingFields.length > 0 ||
              pendingFleetTotal(row.pendingFleet) > 0) && (
              <div className="flex flex-wrap gap-1">
                <OnboardingMissingBadge onboarding={row.onboarding} />
                <MissingDocumentsChip items={row.missingDocuments} />
                <PendingDataBadge
                  entity="carrier"
                  pendingFields={row.pendingFields}
                  pendingFleet={row.pendingFleet}
                  context="tableRow"
                  {...carrierRowBadgeProps(carrierRowBadgeAction(row, rowRights), {
                    fill: () => fillCarrierFromRow(row),
                    openFleet: (tab) => openFleetFromRow(row, tab),
                  })}
                />
              </div>
            )}
          </div>
        ),
      },
      {
        id: 'company',
        header: t('fields.company'),
        // Polish business names can be 60+ chars — clamp to 2 lines, expose
        // the full string on hover via the native `title` attribute.
        width: 'flex',
        className: 'min-w-[220px]',
        cell: (row) => (
          <span
            className="line-clamp-2 break-words"
            title={row.company ?? undefined}
          >
            {row.company ?? '—'}
          </span>
        ),
      },
      {
        id: 'nip',
        header: t('fields.nip'),
        width: 'tight',
        cell: (row) => (
          // §19.10.1 — a marked NIP shows the badge, never the blank placeholder.
          row.pendingFields.includes('nip') ? (
            <PendingDataBadge />
          ) : (
            <span className="font-mono tabular-nums">{row.nip || '—'}</span>
          )
        ),
      },
      {
        id: 'opiekun',
        header: t('fields.opiekun'),
        width: 'tight',
        truncate: 'ellipsis',
        className: 'max-w-[18ch]',
        cell: (row) => row.opiekun?.name ?? row.opiekun?.login ?? '—',
      },
      {
        id: 'actions',
        header: <span className="sr-only">{tCommon('actions')}</span>,
        align: 'right',
        width: 'tight',
        cell: (row) => {
          const actions: RowAction[] = [];
          if (!row.onboarding.isComplete) {
            actions.push({
              key: 'resume',
              label: tWizard('onboardingStatus.resumeAction'),
              icon: PlayCircle,
              onSelect: () => resumeOnboarding(row),
            });
          }
          actions.push({
            key: 'edit',
            label: tCommon('edit'),
            icon: Pencil,
            onSelect: () => openEdit(row),
          });
          actions.push({
            key: 'reset-password',
            label: tReset('action'),
            icon: KeyRound,
            onSelect: () => openResetPassword(row),
          });
          // §19.17.1 — «Archiwizuj» (reversible, D11: only here) and «Usuń
          // trwale» (a carrier without history; otherwise the «historia»
          // dialog offers the archive).
          if (canArchive) {
            actions.push({
              key: 'archive',
              label: t('archive.action'),
              icon: Archive,
              onSelect: () => openLifecycle('archive', row),
            });
          }
          if (canHardDelete) {
            actions.push({
              key: 'delete',
              label: tConfirm('confirm'),
              icon: Trash2,
              destructive: true,
              onSelect: () => openLifecycle('hardDelete', row),
            });
          }
          return (
            <div className="flex items-center justify-end">
              <RowActionsMenu
                label={`${tCommon('actions')} — ${row.login}`}
                actions={actions}
              />
            </div>
          );
        },
      },
    ],
    [
      t,
      tCommon,
      tConfirm,
      tReset,
      tWizard,
      resumeOnboarding,
      canArchive,
      canHardDelete,
      openEdit,
      openLifecycle,
      openResetPassword,
      rowRights,
      fillCarrierFromRow,
      openFleetFromRow,
    ],
  );

  // §19.17.1 — the «Archiwum» columns: no onboarding / «Brak dokumentów» /
  // «Do uzupełnienia» chips (an archived carrier is not worked on); when and
  // by whom it was archived, and why.
  const archiveColumns = useMemo<DataTableColumn<CarrierDto>[]>(
    () => [
      {
        id: 'login',
        header: t('fields.login'),
        width: 'tight',
        cell: (row) => <span className="font-mono">{row.login}</span>,
      },
      {
        id: 'name',
        header: t('fields.name'),
        width: 'flex',
        className: 'min-w-[160px]',
        cell: (row) => <span className="block truncate font-semibold">{row.name ?? '—'}</span>,
      },
      {
        id: 'company',
        header: t('fields.company'),
        width: 'flex',
        className: 'min-w-[200px]',
        cell: (row) => (
          <span className="line-clamp-2 break-words" title={row.company ?? undefined}>
            {row.company ?? '—'}
          </span>
        ),
      },
      {
        id: 'nip',
        header: t('fields.nip'),
        width: 'tight',
        cell: (row) => <span className="font-mono tabular-nums">{row.nip || '—'}</span>,
      },
      {
        id: 'opiekun',
        header: t('fields.opiekun'),
        width: 'tight',
        truncate: 'ellipsis',
        className: 'max-w-[18ch]',
        cell: (row) => row.opiekun?.name ?? row.opiekun?.login ?? '—',
      },
      {
        id: 'archivedAt',
        header: t('archive.columns.archivedAt'),
        width: 'tight',
        cell: (row) => (
          <span className="flex flex-col gap-0.5">
            <span className="whitespace-nowrap tabular-nums text-text">
              {formatDateTime(row.archivedAt)}
            </span>
            {row.archivedBy ? (
              <span className="text-xs text-text-sub">
                {t('archive.by', { name: row.archivedBy.name ?? row.archivedBy.login })}
              </span>
            ) : null}
          </span>
        ),
      },
      {
        id: 'reason',
        header: t('archive.columns.reason'),
        // D4 — two lines, the whole text on hover and on the card's banner.
        cell: (row) =>
          row.archiveReason ? (
            <span
              className="line-clamp-2 max-w-[28ch] break-words text-sm text-text-sub"
              title={row.archiveReason}
            >
              {row.archiveReason}
            </span>
          ) : (
            <span className="text-text-sub">—</span>
          ),
      },
      {
        id: 'actions',
        header: <span className="sr-only">{tCommon('actions')}</span>,
        align: 'right',
        width: 'tight',
        cell: (row) => {
          const actions: RowAction[] = [
            {
              key: 'open-card',
              label: t('archive.openCard'),
              icon: FileText,
              onSelect: () => openArchivedCard(row),
            },
          ];
          if (canArchive) {
            actions.push({
              key: 'restore',
              label: t('restore.action'),
              icon: ArchiveRestore,
              onSelect: () => openLifecycle('restore', row),
            });
          }
          if (canHardDelete) {
            actions.push({
              key: 'delete',
              label: tConfirm('confirm'),
              icon: Trash2,
              destructive: true,
              onSelect: () => openLifecycle('hardDelete', row),
            });
          }
          return (
            <div className="flex items-center justify-end">
              <RowActionsMenu
                label={`${tCommon('actions')} — ${row.login}`}
                actions={actions}
              />
            </div>
          );
        },
      },
    ],
    [t, tCommon, tConfirm, canArchive, canHardDelete, openArchivedCard, openLifecycle],
  );

  return (
    <section className="px-4 sm:px-6 lg:px-10 xl:px-12 py-8">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-6">
        <h1 className="text-2xl font-extrabold tracking-tight text-text">
          {t('title')}
        </h1>
        <Button size="sm" onClick={openCreate}>
          <Plus size={14} />
          {t('newCarrier')}
        </Button>
      </div>

      {/* §19.17.1 (D1) — two lists, not a filter: the switch sits between the
          title and the filters; the panel holds the filters and the table. */}
      <Tabs value={listView} onValueChange={switchView}>
        <TabsList aria-label={t('view.ariaLabel')} className="mb-4">
          <TabsTrigger value="working">{t('view.working')}</TabsTrigger>
          <TabsTrigger value="archive">{t('view.archive')}</TabsTrigger>
        </TabsList>

        <TabsContent value={listView}>
          <div className="flex flex-col sm:flex-row gap-3 mb-4">
            <Input
              type="search"
              className="sm:max-w-xs"
              placeholder={t('filters.searchPlaceholder')}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {/* scope: see `isOpiekun` — the opiekun's list holds only his carriers. */}
            {!isOpiekun && (
              <SearchSelect
                id="carriers-opiekun-filter"
                ariaLabel={t('filters.opiekun')}
                className="sm:max-w-xs"
                value={opiekunId}
                onChange={setOpiekunId}
                options={opiekunOptions}
                loading={opiekuniQ.isLoading}
                error={opiekuniQ.isError && !opiekuniQ.data}
                onRetry={() => void opiekuniQ.refetch()}
              />
            )}
            {!isArchive && (
              <SearchSelect
                id="carriers-onboarding-filter"
                ariaLabel={t('filters.onboardingLabel')}
                className="sm:max-w-xs"
                value={onboardingFilter}
                onChange={(next) => setOnboardingFilter(next as '' | 'true' | 'false')}
                options={onboardingOptions}
              />
            )}
          </div>

          {isArchive ? (
            <DataTable
              rows={archiveQ.data?.items ?? []}
              columns={archiveColumns}
              rowKey={(r) => r.id}
              onRowClick={openArchivedCard}
              rowAriaLabel={(r) => t('archive.rowAria', { name: carrierLabelOf(r) })}
              isLoading={archiveQ.isLoading}
              {...queryErrorProps(archiveQ)}
              hasActiveFilters={hasActiveFilters}
              // §8.2 — nothing to create in the archive: no action.
              empty={
                <EmptyState
                  icon={Archive}
                  title={t('archive.empty.title')}
                  message={t('archive.empty.message')}
                />
              }
              emptyFiltered={
                <EmptyState
                  icon={SearchX}
                  title={t('emptyFiltered.title')}
                  message={t('emptyFiltered.message')}
                  action={
                    <Button type="button" variant="outline" size="sm" onClick={clearFilters}>
                      {tCommon('clearFilters')}
                    </Button>
                  }
                />
              }
            />
          ) : (
            <DataTable
              rows={data?.items ?? []}
              columns={columns}
              rowKey={(r) => r.id}
              onRowClick={openDetail}
              // §6.4.3 + §19.11.6 A — a marked row says so: the badge inside a
              // `role="button"` row is not read with it.
              rowAriaLabel={(r) =>
                carrierRowAriaLabel(tA11y('showDetails', { name: carrierLabelOf(r) }), r, tPending('rowHint'))
              }
              isLoading={isLoading}
              {...queryErrorProps(listQ)}
              hasActiveFilters={hasActiveFilters}
              empty={
                <EmptyState
                  icon={Building2}
                  title={t('emptyTitle')}
                  message={t('emptyMessage')}
                  action={
                    <Button size="sm" onClick={openCreate}>
                      <Plus size={14} />
                      {t('newCarrier')}
                    </Button>
                  }
                />
              }
              emptyFiltered={
                <EmptyState
                  icon={SearchX}
                  title={t('emptyFiltered.title')}
                  message={t('emptyFiltered.message')}
                  action={
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={clearFilters}
                    >
                      {tCommon('clearFilters')}
                    </Button>
                  }
                />
              }
            />
          )}
        </TabsContent>
      </Tabs>

      {/* The chain (§19.11.4): every dialog below stays mounted and opens on
          a flip of `open` — so it gets the dialog's initial focus (W6); the
          card and the item cards are primed with a first row until a record
          of their own is in play. */}
      <CarrierDetailModal
        open={view.card}
        onOpenChange={up}
        carrier={cardCarrier}
        onEdit={editFromDetail}
        onAddFleet={(entity) => startTask({ kind: 'fleet', entity })}
        onAddDocument={(item) => startTask({ kind: 'document', item })}
        onFillPending={fillCarrier}
        fleet={fleet}
        onOpenFleet={openFleet}
        focusOnOpen={view.cardFocus}
      />

      <CarrierFleetDialog
        open={view.fleet}
        onOpenChange={up}
        carrier={detailCarrier ?? NO_FLEET_CARRIER}
        fleet={fleet}
        tab={view.fleetTab}
        onTabChange={selectFleetTab}
        onOpenItem={openItem}
        onAdd={addItem}
        onFillPending={fillFromFleetRow}
        focusOnOpen={view.fleetFocus}
      />

      {/* The editable item cards (§19.11.9 — never the read-only `Fleet*`
          ones), nested: «Wstecz», one level up to the fleet dialog. Their
          «Do uzupełnienia» badges are buttons with `fleet.write` (the card
          gates it): the edit form at the field, back to the card. */}
      <VehicleDetailModal
        open={view.item === 'vehicles'}
        onOpenChange={up}
        vehicle={vehicleItem}
        onEdit={canWriteFleet && vehicleItem ? () => editItem('vehicles', vehicleItem) : undefined}
        onFillPending={vehicleItem ? (field) => fillItem(field, 'vehicles', vehicleItem) : undefined}
        closeVariant="back"
      />
      <TrailerDetailModal
        open={view.item === 'trailers'}
        onOpenChange={up}
        trailer={trailerItem}
        onEdit={canWriteFleet && trailerItem ? () => editItem('trailers', trailerItem) : undefined}
        onFillPending={trailerItem ? (field) => fillItem(field, 'trailers', trailerItem) : undefined}
        closeVariant="back"
      />
      <DriverDetailModal
        open={view.item === 'drivers'}
        onOpenChange={up}
        driver={driverItem}
        onEdit={canWriteFleet && driverItem ? () => editItem('drivers', driverItem) : undefined}
        onFillPending={driverItem ? (field) => fillItem(field, 'drivers', driverItem) : undefined}
        closeVariant="back"
      />

      {/* One form per fleet type for the whole chain: the single create of a
          «Brak: …» chip or of «Dodaj …» (`lockedCarrier` keeps the draft off
          and the carrier read-only, §19.9.2) and the item's edit (edit wins
          over `lockedCarrier`) — at a «Do uzupełnienia» field when a badge
          opened it. Plus the document dialog of §19.9.3. */}
      {lockedCarrier && (
        <>
          <VehicleFormDialog
            open={formMode('vehicles') !== null}
            vehicle={formMode('vehicles') === 'edit' ? editRecord.vehicles : null}
            lockedCarrier={lockedCarrier}
            focusPendingField={formField('vehicles')}
            onClose={formClosed}
            onCompleted={createCompleted}
          />
          <TrailerFormDialog
            open={formMode('trailers') !== null}
            trailer={formMode('trailers') === 'edit' ? editRecord.trailers : null}
            lockedCarrier={lockedCarrier}
            focusPendingField={formField('trailers')}
            onClose={formClosed}
            onCompleted={createCompleted}
          />
          <DriverFormDialog
            open={formMode('drivers') !== null}
            driver={formMode('drivers') === 'edit' ? editRecord.drivers : null}
            lockedCarrier={lockedCarrier}
            focusPendingField={formField('drivers')}
            onClose={formClosed}
            onCompleted={createCompleted}
          />
          <CarrierDocumentUploadDialog
            carrier={view.document ? detailCarrier : null}
            item={view.document}
            onClose={formClosed}
            onSaved={documentSaved}
          />
        </>
      )}

      {/* The chain's carrier form (§19.11.5): a «Do uzupełnienia» of the card
          (back to the card) or of the row, case 1 (back to the table), at
          that field. Mounted closed once a carrier primes it (W6) — always in
          edit mode, so it never touches the create draft. */}
      {cardCarrier && (
        <CarrierFormDialog
          open={view.carrierForm !== null}
          carrier={cardCarrier}
          focusPendingField={view.carrierForm ?? undefined}
          onClose={formClosed}
        />
      )}

      {/* «⋯ → Edytuj» and the card's «Edytuj» — the edit sheet, back to the
          table (decision 15). */}
      <CarrierFormDialog
        open={sheetOpen}
        carrier={target}
        onClose={() => setSheetOpen(false)}
      />

      <CarrierResetPasswordDialogs
        target={resetTarget}
        onClose={() => setResetTarget(null)}
      />

      {/* «Archiwizuj» (→ 409 «niezakończone sprawy»), «Przywróć», «Usuń
          trwale» (→ 409 «historia» → «Archiwizuj» with the reason, D8). The
          rows leave their list through the hooks' invalidation. */}
      <CarrierArchiveDialogs request={lifecycle} onClose={() => setLifecycle(null)} />
    </section>
  );
}
