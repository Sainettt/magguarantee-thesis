'use client';

// <DocumentTypeSheet> — the detail surface of one document type (docs/14
// §5R.3 as overridden by B.5–B.5b, 2026-10-29). A right-side <Sheet> with the
// type's files (any status, newest first):
//
//   [Ciągnik] · Nazwa pliku · Ważny do · Status · Data przesłania · Akcje
//
// «Ważny do» — <DocumentExpiryCell> (absent for the undated types: CEIDG /
// KRS / the foreign register, umowa GPS / porozumienie since 2026-11-12,
// certyfikat XL since 2026-11-23), with the B.5a pencil
// for admin only (`carrier_documents.edit_expiry`, every dated row alike,
// since 2026-11-03; never on a rejected file). «Status» —
// <DocumentStatusBadge> (the rejection reason on its own line). «Akcje» —
// «Pobierz», and «Usuń» on EVERY row with `carrier_documents.delete` — admin
// and opiekun by role (customer decision 2026-11-12, reverting the admin-only
// one of 2026-11-04; the api scopes the opiekun to his own carriers), never
// granted per user, so a staff member whose `.delete` was revoked sees
// «Pobierz» alone and the confirm is not mounted (fleet rows go through the
// entity's own DELETE, which needs `.delete` too, not `fleet.write`). Footer —
// ONE upload footer for every type (<DocumentUploadFooter>), the «your manager
// adds them» line for a carrier without `.add`, or nothing.
//
// 2026-11-20 (docs/14 §19.13.8, owner's answer to its open question): deleting
// the LAST approved umowa GPS of a tractor with a mounted device, certyfikat
// XL of a trailer with «Certyfikat XL» «Jest», or świadectwo ADR of a driver with ADR
// makes the api mark the record «Do uzupełnienia» (docs/37 decisions 9, 13) —
// it then cannot go on a new wyjazd. The confirmation says so in a warning
// line (`attachmentDeleteMark.ts`); it reads the record first (one GET, only
// for an approved file of those categories) and keeps «Usuń» disabled while
// it does. Any other delete — the plain confirmation.

import { Download, FileText, Loader2, Pencil, Trash2, TriangleAlert } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useCallback, useMemo, useState } from 'react';
import { toast } from 'sonner';
import type { CarrierDocFleetRefs } from '@magguarantee/shared';

import { Button } from '@/components/ui/Button';
import { DataTable, type DataTableColumn } from '@/components/ui/DataTable';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/Dialog';
import { EmptyState } from '@/components/ui/EmptyState';
import type { FileUploadLabels } from '@/components/ui/FileUpload';
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/Sheet';
import { VehicleLabel } from '@/components/vehicles/VehicleLabel';
import { downloadCarrierAttachment } from '@/lib/api/carriers';
import { downloadDriverAttachment } from '@/lib/api/drivers';
import { downloadTrailerAttachment } from '@/lib/api/trailers';
import { downloadVehicleAttachment } from '@/lib/api/vehicles';
import { formatDateTime } from '@/lib/format/numbers';
import {
  useDeleteFleetAttachment,
  useUpdateDocumentExpiry,
} from '@/lib/hooks/useCarrierDocuments';
import { useDeleteCarrierAttachment } from '@/lib/hooks/useCarriers';
import { useDriver } from '@/lib/hooks/useDrivers';
import { useTrailer } from '@/lib/hooks/useTrailers';
import { useVehicle } from '@/lib/hooks/useVehicles';
import { cn } from '@/lib/utils';

import { attachmentDeleteAddsMark, deleteMarkCheckTarget } from './attachmentDeleteMark';
import { DocumentExpiryCell } from './DocumentExpiryCell';
import { DocumentExpiryEditor } from './DocumentExpiryEditor';
import { DocumentStatusBadge } from './DocumentStatusBadge';
import { DocumentUploadFooter } from './DocumentUploadFooter';
import {
  byOpiekunLineKey,
  canEditRowExpiry,
  type CarrierDocumentsUi,
} from './carrierDocumentsAccess';
import {
  groupOf,
  sheetColumnIds,
  type DocumentFileRow,
  type DocumentSheetColumnId,
  type DocumentType,
} from './carrierDocumentsModel';

interface Props {
  type: DocumentType | null;
  /** Translated title of `type`. */
  title: string;
  /** «3 pliki · 2 ciągniki» of `type`. */
  countLine: string;
  /**
   * Optional full line under «group · count» — the foreign register's
   * «{country} · {line}» (docs/14 §19.18.4), read here in full.
   */
  detail?: string;
  carrierId: string;
  fleet: CarrierDocFleetRefs;
  open: boolean;
  onClose: () => void;
  /** Which controls the viewer's rights allow (B.1 / B.4). */
  ui: CarrierDocumentsUi;
  fileLabels: FileUploadLabels;
}

const ENTITY_HEADER_KEY = {
  vehicle: 'columns.entityVehicle',
  trailer: 'columns.entityTrailer',
  driver: 'columns.entityDriver',
} as const;

const ICON_BUTTON = 'max-sm:min-h-11 max-sm:min-w-11';

export function DocumentTypeSheet({
  type,
  title,
  countLine,
  detail,
  carrierId,
  fleet,
  open,
  onClose,
  ui,
  fileLabels,
}: Props) {
  const t = useTranslations('opieka.documents');
  const tCommon = useTranslations('common');

  // ── Download — authenticated bytes, saved via a throwaway object-URL anchor ──
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const downloadOf = useCallback(
    (row: DocumentFileRow): Promise<Blob> => {
      switch (type?.ref.entityKind) {
        case 'vehicle':
          return downloadVehicleAttachment(row.entityId ?? '', row.id);
        case 'trailer':
          return downloadTrailerAttachment(row.entityId ?? '', row.id);
        case 'driver':
          return downloadDriverAttachment(row.entityId ?? '', row.id);
        default:
          return downloadCarrierAttachment(carrierId, row.id);
      }
    },
    [type, carrierId],
  );
  const handleDownload = useCallback(
    async (row: DocumentFileRow) => {
      setDownloadingId(row.id);
      try {
        const blob = await downloadOf(row);
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = row.fileName;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      } catch {
        toast.error(t('downloadError'));
      } finally {
        setDownloadingId(null);
      }
    },
    [downloadOf, t],
  );

  // ── Delete (every row, `carrier_documents.delete`) ───────
  const [deleteTarget, setDeleteTarget] = useState<DocumentFileRow | null>(null);
  const onDeleted = () => {
    toast.success(t('deletedToast'));
    setDeleteTarget(null);
  };
  const onFailed = () => toast.error(tCommon('errorGeneric'));
  const deleteCompanyM = useDeleteCarrierAttachment({ onSuccess: onDeleted, onError: onFailed });
  const deleteFleetM = useDeleteFleetAttachment({ onSuccess: onDeleted, onError: onFailed });
  const deleting = deleteCompanyM.isPending || deleteFleetM.isPending;

  // §19.13.8 — would this delete mark the record «Do uzupełnienia»? Read it
  // only for an approved umowa GPS / certyfikat XL / świadectwo ADR.
  const markCheck = deleteMarkCheckTarget(type?.ref, deleteTarget);
  const markVehicleQ = useVehicle(markCheck?.kind === 'vehicle' ? markCheck.entityId : null);
  const markTrailerQ = useTrailer(markCheck?.kind === 'trailer' ? markCheck.entityId : null);
  const markDriverQ = useDriver(markCheck?.kind === 'driver' ? markCheck.entityId : null);
  const markQ =
    markCheck?.kind === 'vehicle'
      ? markVehicleQ
      : markCheck?.kind === 'trailer'
        ? markTrailerQ
        : markCheck?.kind === 'driver'
          ? markDriverQ
          : null;
  // A failed read → no warning, «Usuń» works (the api decides either way).
  const markChecking = markQ?.isLoading === true;
  const deleteAddsMark =
    markCheck !== null && deleteTarget !== null
      ? markCheck.kind === 'vehicle' && markVehicleQ.data
        ? attachmentDeleteAddsMark({ kind: 'vehicle', record: markVehicleQ.data }, deleteTarget.id)
        : markCheck.kind === 'trailer' && markTrailerQ.data
          ? attachmentDeleteAddsMark({ kind: 'trailer', record: markTrailerQ.data }, deleteTarget.id)
          : markCheck.kind === 'driver' && markDriverQ.data
            ? attachmentDeleteAddsMark({ kind: 'driver', record: markDriverQ.data }, deleteTarget.id)
            : false
      : false;

  const confirmDelete = () => {
    if (!deleteTarget || !type) return;
    const kind = type.ref.entityKind;
    if (kind === 'company') {
      deleteCompanyM.mutate({ carrierId, attachmentId: deleteTarget.id });
    } else if (deleteTarget.entityId) {
      deleteFleetM.mutate({
        carrierId,
        kind,
        entityId: deleteTarget.entityId,
        attachmentId: deleteTarget.id,
      });
    }
  };

  // ── Inline expiry edit (B.5a) — one row at a time ─────────
  const [editing, setEditing] = useState<{ id: string; draft: string } | null>(null);
  const expiryM = useUpdateDocumentExpiry({
    onSuccess: () => {
      toast.success(t('expiry.savedToast'));
      setEditing(null);
    },
    // The edit stays open so nothing typed is lost.
    onError: () => toast.error(tCommon('errorGeneric')),
  });
  const mutateExpiry = expiryM.mutate;
  const saveExpiry = useCallback(
    (row: DocumentFileRow, draft: string) => {
      if (!type) return;
      const kind = type.ref.entityKind;
      // A vehicle file (rule `none` since 2026-11-12) and a trailer XL
      // certificate (since 2026-11-23) have no date — their rows never get
      // the pencil (`canEditRowExpiry`), so this is unreachable.
      if (kind === 'vehicle' || kind === 'trailer') return;
      mutateExpiry({
        carrierId,
        target:
          kind === 'company'
            ? { kind: 'carrier' }
            : { kind, entityId: row.entityId ?? '' },
        attachmentId: row.id,
        expiresAt: draft === '' ? null : draft,
      });
    },
    [type, carrierId, mutateExpiry],
  );

  const handleOpenChange = (o: boolean) => {
    if (!o) {
      setDeleteTarget(null);
      setEditing(null);
      onClose();
    }
  };

  const columns = useMemo<DataTableColumn<DocumentFileRow>[]>(() => {
    if (!type) return [];
    const entityKind = type.entityKind;
    const all: Record<DocumentSheetColumnId, DataTableColumn<DocumentFileRow>> = {
      entity: {
        id: 'entity',
        header: entityKind === 'company' ? '' : t(ENTITY_HEADER_KEY[entityKind]),
        width: 'flex',
        truncate: 'ellipsis',
        cell: (row) =>
          // A tractor: the plate, the side number under it.
          entityKind === 'vehicle' ? (
            <VehicleLabel
              truncate
              plateNumber={row.entityLabel}
              sideNumber={row.entitySideNumber}
            />
          ) : (
            <span
              className={cn(entityKind === 'driver' ? 'font-semibold' : 'font-mono font-semibold')}
              title={row.entityLabel}
            >
              {row.entityLabel}
            </span>
          ),
      },
      fileName: {
        id: 'fileName',
        header: t('columns.fileName'),
        width: entityKind === 'company' ? 'flex' : 'auto',
        truncate: 'ellipsis',
        cell: (row) => (
          <span className="font-medium" title={row.fileName}>
            {row.fileName}
          </span>
        ),
      },
      expiresAt: {
        id: 'expiresAt',
        header: t('columns.expiresAt'),
        width: 'tight',
        cell: (row) =>
          editing?.id === row.id ? (
            <DocumentExpiryEditor
              fileName={row.fileName}
              rule={type.rule}
              value={editing.draft}
              onChange={(draft) => setEditing({ id: row.id, draft })}
              onSave={() => saveExpiry(row, editing.draft)}
              onCancel={() => setEditing(null)}
              saving={expiryM.isPending}
            />
          ) : (
            <DocumentExpiryCell
              expiresAt={row.expiresAt}
              rule={type.rule}
              status={row.status}
              expirySeverity={row.expirySeverity}
              trailing={
                canEditRowExpiry(ui, type.rule, row.status) ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className={cn('h-8 w-8 p-0', ICON_BUTTON)}
                    aria-label={t('expiry.edit', { fileName: row.fileName })}
                    disabled={expiryM.isPending}
                    onClick={() => setEditing({ id: row.id, draft: row.expiresAt ?? '' })}
                  >
                    <Pencil size={14} aria-hidden />
                  </Button>
                ) : null
              }
            />
          ),
      },
      status: {
        id: 'status',
        header: t('columns.status'),
        width: 'auto',
        className: 'max-w-[16rem]',
        cell: (row) => <DocumentStatusBadge status={row.status} rejectReason={row.rejectReason} />,
      },
      createdAt: {
        id: 'createdAt',
        header: t('columns.uploadedAt'),
        width: 'tight',
        cell: (row) => (
          <span className="tabular-nums text-text-sub">{formatDateTime(row.createdAt)}</span>
        ),
      },
      actions: {
        id: 'actions',
        header: t('columns.actions'),
        width: 'tight',
        align: 'right',
        cell: (row) => (
          <div className="flex items-center justify-end gap-1">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              // B.7 — icon-only below `lg`: a 44px touch target on phones.
              className={ICON_BUTTON}
              disabled={downloadingId === row.id}
              aria-busy={downloadingId === row.id}
              aria-label={`${t('download')} — ${row.fileName}`}
              onClick={() => void handleDownload(row)}
            >
              {downloadingId === row.id ? (
                <Loader2 size={14} className="animate-spin" aria-hidden />
              ) : (
                <Download size={14} aria-hidden />
              )}
              <span className="hidden lg:inline">{t('download')}</span>
            </Button>
            {ui.showDelete && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className={ICON_BUTTON}
                aria-label={`${tCommon('delete')} — ${row.fileName}`}
                onClick={() => setDeleteTarget(row)}
              >
                <Trash2 size={14} aria-hidden />
                <span className="hidden lg:inline">{tCommon('delete')}</span>
              </Button>
            )}
          </div>
        ),
      },
    };
    return sheetColumnIds(type).map((id) => all[id]);
  }, [type, t, tCommon, editing, saveExpiry, expiryM.isPending, ui, downloadingId, handleDownload]);

  return (
    <>
      <Sheet open={open} onOpenChange={handleOpenChange}>
        <SheetContent size="wide" className="w-full">
          <SheetHeader>
            <SheetTitle>{title}</SheetTitle>
            {type && (
              <SheetDescription>{`${t(`group.${groupOf(type.entityKind)}`)} · ${countLine}`}</SheetDescription>
            )}
            {type && detail && <p className="break-words text-sm text-text">{detail}</p>}
          </SheetHeader>

          <SheetBody>
            <DataTable
              rows={type?.files ?? []}
              columns={columns}
              rowKey={(r) => r.id}
              skeletonRows={4}
              empty={
                <EmptyState icon={FileText} title={t('empty.title')} message={t('empty.message')} />
              }
            />
          </SheetBody>

          {type && ui.footer === 'upload' && (
            <DocumentUploadFooter
              key={type.key}
              type={type}
              title={title}
              carrierId={carrierId}
              fleet={fleet}
              ui={ui}
              fileLabels={fileLabels}
            />
          )}
          {type && ui.footer === 'byOpiekun' && (
            <SheetFooter className="justify-start">
              <p className="text-xs text-text-sub">{t(byOpiekunLineKey(type.entityKind))}</p>
            </SheetFooter>
          )}
        </SheetContent>
      </Sheet>

      {/* Delete confirmation — mounted only with `.delete`. */}
      {ui.showDelete && (
        <Dialog open={deleteTarget !== null} onOpenChange={(o) => !o && setDeleteTarget(null)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t('deleteTitle')}</DialogTitle>
              <DialogDescription>
                {t('deleteBody', { fileName: deleteTarget?.fileName ?? '' })}
                {/* §19.13.8 — inside the description, so it is announced with it. */}
                {deleteAddsMark && markCheck ? (
                  <span className="mt-2 flex items-start gap-1.5 text-warning-dark dark:text-warning">
                    <TriangleAlert size={14} className="mt-0.5 shrink-0" aria-hidden />
                    <span>{t('deleteMarkWarning', { kind: markCheck.kind })}</span>
                  </span>
                ) : null}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setDeleteTarget(null)}
                disabled={deleting}
              >
                {tCommon('cancel')}
              </Button>
              {/* Brand-red default IS the danger affordance here (§ConfirmDelete).
                  Held while the record is read, so the warning cannot be skipped. */}
              <Button
                type="button"
                size="sm"
                disabled={deleting || markChecking}
                aria-busy={markChecking || undefined}
                onClick={confirmDelete}
              >
                {deleting ? tCommon('saving') : tCommon('delete')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
