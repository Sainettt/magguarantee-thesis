'use client';

// The card ↔ edit form state of a fleet page — `/employee/vehicles`,
// `/employee/trailers`, `/employee/drivers` (docs/14 §19.11.4, stage 4 of
// §19.11.13). One call per page:
//
//   const relay = useFleetEditRelay({ rows: data?.items, resourceKey: VEHICLES_KEY, fetchOne: getVehicle });
//   <DataTable onRowClick={relay.openDetail} … />
//   <VehicleDetailModal open={relay.detail.open} … onFillPending={relay.detail.onFillPending} />
//   <VehicleFormDialog open={relay.form.open} … onClose={relay.form.onClose} />
//
// The card and the form are never open together (§6.0). The card reads its
// record BY ID from the live list (`fresherRecord`), as the carriers card does
// (§19.9.1 п. 4). Where the form returns — `fleetEditReturn`:
//   - «+ Dodaj», «⋯ → Edytuj», the card's «Edytuj» → the table, as before;
//   - the row badge → the table, focus on the row's `<tr>` (set by an effect,
//     which runs after the form dialog's own focus restore);
//   - a card badge → the card: a cancel at once, a save after the refetch.
//     The «ticket» (`pendingReturn`): anything else the page opens meanwhile
//     cancels that return. A record that is gone → the table.
// Focus in the reopened card is the dialog's: its first focusable — the
// header «Do uzupełnienia» badge while marks remain (nothing focusable precedes
// it in the three cards), else the dialog default.

import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient, type QueryKey } from '@tanstack/react-query';

import {
  cardReturnAfterRefresh,
  fleetEditReturn,
  focusTableRow,
  fresherRecord,
  refreshFleetRecord,
  savedSince,
  type FleetEditOrigin,
} from './fleetEditRelay';
import type { PendingJumpRequest } from './pendingJump';

/** What the relay needs of a fleet DTO. */
export interface FleetRelayRecord {
  id: string;
  updatedAt: string;
}

export interface FleetEditRelayOptions<T extends FleetRelayRecord> {
  /** The page's list rows — the live cache the card reads by id. */
  rows: readonly T[] | undefined;
  /** `VEHICLES_KEY` / `TRAILERS_KEY` / `DRIVERS_KEY`. */
  resourceKey: QueryKey;
  /** `getVehicle` / `getTrailer` / `getDriver` — the refetch by id. */
  fetchOne: (id: string) => Promise<T>;
}

export interface FleetEditRelay<T extends FleetRelayRecord> {
  /** Row click — the card. */
  openDetail: (row: T) => void;
  /** «+ Dodaj» — the create form. */
  openCreate: () => void;
  /** «⋯ → Edytuj» — the edit form, back to the table. */
  openEdit: (row: T) => void;
  /** The row badge — the edit form at `key`, back to the table and the row. */
  fillFromRow: (row: T, key: PendingJumpRequest) => void;
  /** For the page's own dialogs (delete): cancels a card return in flight. */
  cancelPendingReturn: () => void;
  detail: {
    open: boolean;
    record: T | null;
    onOpenChange: (open: boolean) => void;
    /** The card's «Edytuj» (the card has closed itself) — back to the table. */
    onEdit: () => void;
    /** A badge of the card — the edit form at `key`, back to the card. */
    onFillPending: (key: PendingJumpRequest) => void;
  };
  form: {
    open: boolean;
    record: T | null;
    focusPendingField: PendingJumpRequest | undefined;
    onClose: () => void;
  };
}

interface FormView<T> {
  open: boolean;
  record: T | null;
  focus: PendingJumpRequest | undefined;
}

/** One opening of the form — read (and cleared) once by its close. */
interface FormSession<T> {
  record: T | null;
  origin: FleetEditOrigin;
  openedAt: number;
}

export function useFleetEditRelay<T extends FleetRelayRecord>({
  rows,
  resourceKey,
  fetchOne,
}: FleetEditRelayOptions<T>): FleetEditRelay<T> {
  const qc = useQueryClient();

  const [detailOpen, setDetailOpen] = useState(false);
  // Never cleared on close (as the page's old `detailTarget`): the card stays
  // mounted closed, so the next open gets the dialog's initial focus.
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detailSnapshot, setDetailSnapshot] = useState<T | null>(null);
  const liveRow = detailId !== null ? (rows?.find((r) => r.id === detailId) ?? null) : null;
  const detailRecord = detailId !== null ? fresherRecord(liveRow, detailSnapshot) : null;

  // Like the old `sheetOpen` / `target`: the form keeps its record when closed.
  const [form, setForm] = useState<FormView<T>>({ open: false, record: null, focus: undefined });
  const [rowFocus, setRowFocus] = useState<{ id: string } | null>(null);

  // Read by the handlers — the form calls `onClose` from its mutation callback.
  const latest = useRef({ rows, detailRecord, resourceKey, fetchOne });
  latest.current = { rows, detailRecord, resourceKey, fetchOne };
  const session = useRef<FormSession<T> | null>(null);
  const pendingReturn = useRef(0);

  const cancelPendingReturn = useCallback(() => {
    pendingReturn.current += 1;
  }, []);

  const openForm = useCallback(
    (record: T | null, origin: FleetEditOrigin, focus?: PendingJumpRequest) => {
      pendingReturn.current += 1;
      session.current = { record, origin, openedAt: Date.now() };
      setForm({ open: true, record, focus });
    },
    [],
  );

  const openDetail = useCallback((row: T) => {
    pendingReturn.current += 1;
    setDetailId(row.id);
    setDetailSnapshot(row);
    setDetailOpen(true);
  }, []);

  const openCreate = useCallback(() => openForm(null, 'create'), [openForm]);
  const openEdit = useCallback((row: T) => openForm(row, 'rowAction'), [openForm]);
  const fillFromRow = useCallback(
    (row: T, key: PendingJumpRequest) => openForm(row, 'rowBadge', key),
    [openForm],
  );

  const editFromDetail = useCallback(() => {
    const record = latest.current.detailRecord;
    if (record) openForm(record, 'cardEdit');
  }, [openForm]);

  const fillFromDetail = useCallback(
    (key: PendingJumpRequest) => {
      const record = latest.current.detailRecord;
      if (!record) return;
      setDetailOpen(false);
      openForm(record, 'cardBadge', key);
    },
    [openForm],
  );

  const closeForm = useCallback(() => {
    // Once per opening: a cancel during a save is followed by the save's own
    // `onClose`, which must not return a second time.
    const current = session.current;
    if (!current) return;
    session.current = null;
    setForm((f) => ({ ...f, open: false }));
    const record = current.record;
    if (!record) return;

    const outcome = savedSince(qc.getMutationCache(), record.id, current.openedAt)
      ? 'saved'
      : 'cancelled';
    const inList = latest.current.rows?.some((r) => r.id === record.id) ?? false;
    switch (fleetEditReturn(current.origin, outcome, inList)) {
      case 'table':
        return;
      case 'row':
        setRowFocus({ id: record.id });
        return;
      case 'card':
        setDetailOpen(true);
        return;
      case 'cardAfterRefresh': {
        const ticket = ++pendingReturn.current;
        const { resourceKey: key, fetchOne: fetchRecord } = latest.current;
        void refreshFleetRecord(qc, key, record.id, fetchRecord).then((found) => {
          if (pendingReturn.current !== ticket) return;
          const next = cardReturnAfterRefresh(found);
          if (next.to === 'table') return;
          setDetailSnapshot(next.record);
          setDetailOpen(true);
        });
        return;
      }
    }
  }, [qc]);

  // §19.11.4 — back in the table, focus on the row. A passive effect: it runs
  // after the form dialog's cleanup has restored focus to the badge.
  useEffect(() => {
    if (rowFocus) focusTableRow(document, rowFocus.id);
  }, [rowFocus]);

  return {
    openDetail,
    openCreate,
    openEdit,
    fillFromRow,
    cancelPendingReturn,
    detail: {
      open: detailOpen,
      record: detailRecord,
      onOpenChange: setDetailOpen,
      onEdit: editFromDetail,
      onFillPending: fillFromDetail,
    },
    form: {
      open: form.open,
      record: form.record,
      focusPendingField: form.focus,
      onClose: closeForm,
    },
  };
}
