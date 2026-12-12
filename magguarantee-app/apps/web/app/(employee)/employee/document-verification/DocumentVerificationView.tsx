'use client';

// docs/14 §19.4 C.3–C.9 — «Weryfikacja dokumentów»: every file a carrier
// uploaded that waits for a decision, across all carriers (pracownik + admin,
// `carrier_documents.verify`). Open the file, «Zatwierdź» in one click (D7) or
// «Odrzuć» with a required reason (<RejectDocumentDialog>).
//
// Data: the whole queue in ONE request (`useDocumentVerificationQueue`, no
// parameters, oldest first, no pagination) — filtered here, because the
// «Przewoźnik» options are «carriers with pending files» and need the whole
// list anyway (`lib/documents/verificationQueue.ts`). Filter state lives in the
// URL (`?carrier=<login>&kind=<kind>.<category>`, §15.2): `router.replace`, a
// refinement of the view rather than a new history entry.
//
// docs/41 stage 5c (docs/14 §26.9) — both filters are <SearchSelect>s, the URL
// wiring unchanged. «Przewoźnik» keeps its own source — the carriers of the
// queue with their file count, not `/lookups/carriers` (the filter lists only
// who has something waiting); the login is the second line. «Rodzaj
// dokumentu» keeps its four groups. «Wszyscy / Wszystkie …» a pinned row with
// `value=""` (SS3), `ariaLabel` the former `aria-label`.
//
// Focus (C.6): a decision records an intent with the row order of that moment;
// once the row has left (and no dialog owns focus) «Otwórz» of the next row
// takes focus, or the `h1` when nothing is left (`lib/documents/verificationFocus.ts`).

import { FileCheck2 } from 'lucide-react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { DocumentVerificationItem } from '@magguarantee/shared';

import { DocumentExpiryCell } from '@/components/documents/DocumentExpiryCell';
import RejectDocumentDialog from '@/components/documents/RejectDocumentDialog';
import VerificationRowActions from '@/components/documents/VerificationRowActions';
import { Button } from '@/components/ui/Button';
import { DataTable, type DataTableColumn } from '@/components/ui/DataTable';
import { EmptyState } from '@/components/ui/EmptyState';
import { SearchSelect, type SearchSelectOption } from '@/components/ui/SearchSelect';
import { downloadDocumentForVerification } from '@/lib/api/documentVerification';
import {
  DOCUMENT_TYPE_GROUPS,
  documentTypeExpiryRule,
  documentTypeTitleKey,
  documentTypeValue,
  parseDocumentTypeValue,
  type DocumentTypeRef,
} from '@/lib/documents/documentTypes';
import { verificationDecisionError } from '@/lib/documents/verificationDecision';
import { resolveFocusIntent, type FocusIntent } from '@/lib/documents/verificationFocus';
import {
  carrierCell,
  carrierFilterOptions,
  filterVerificationQueue,
  hasVerificationFilters,
  itemDocumentType,
  parseVerificationFilters,
  uploaderName,
  verificationEmptyKind,
  verificationFiltersHref,
  verificationItemKey,
} from '@/lib/documents/verificationQueue';
import { formatDateTime } from '@/lib/format/numbers';
import {
  useApproveDocument,
  useApprovingKeys,
  useDecidingKeys,
  useDocumentVerificationQueue,
  useInvalidateVerificationViews,
} from '@/lib/hooks/useDocumentVerification';
import { useDocumentVerificationLabels } from '@/lib/hooks/useDocumentVerificationLabels';
import { useOpenBlobInTab } from '@/lib/hooks/useOpenBlobInTab';
import { queryErrorProps } from '@/lib/query/queryErrorProps';

const NO_ITEMS: readonly DocumentVerificationItem[] = [];

/** Below `sm` the filter pickers take the full width (C.9). */
const SELECT_CLASS = 'w-full sm:w-64';

interface RejectTarget {
  item: DocumentVerificationItem;
  /** Row order when the dialog opened — for the focus rule after it leaves. */
  order: readonly string[];
}

export default function DocumentVerificationView() {
  const t = useTranslations('documentVerification');
  const tDocs = useTranslations('opieka.documents');
  const tRoot = useTranslations();
  const tCommon = useTranslations('common');
  const labels = useDocumentVerificationLabels();

  // ── URL-backed filters (§15.2) ──────────────────────────────────────────
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const filters = useMemo(() => parseVerificationFilters(searchParams), [searchParams]);
  const filtersSet = hasVerificationFilters(filters);
  const setFilters = useCallback(
    (patch: { carrier?: string | null; type?: DocumentTypeRef | null }) => {
      router.replace(verificationFiltersHref(pathname, searchParams, patch), {
        scroll: false,
      });
    },
    [pathname, router, searchParams],
  );
  // One navigation for both parameters (§15.2: two would race on a stale snapshot).
  const clearFilters = useCallback(
    () => setFilters({ carrier: null, type: null }),
    [setFilters],
  );

  // ── Queue ───────────────────────────────────────────────────────────────
  const queueQ = useDocumentVerificationQueue();
  const isLoading = queueQ.isLoading;
  const queue = queueQ.data?.items ?? NO_ITEMS;
  const rows = useMemo(() => filterVerificationQueue(queue, filters), [queue, filters]);
  const keys = useMemo(() => rows.map(verificationItemKey), [rows]);
  const carrierOptions = useMemo<SearchSelectOption[]>(
    () => [
      { value: '', label: t('filters.allCarriers'), pinned: true },
      ...carrierFilterOptions(queue, filters.carrier).map((option) => ({
        value: option.login,
        label: t('filters.carrierOption', { name: option.label, count: option.count }),
        ...(option.label !== option.login ? { description: option.login } : {}),
      })),
    ],
    [queue, filters.carrier, t],
  );
  const kindOptions = useMemo<SearchSelectOption[]>(
    () => [
      { value: '', label: t('filters.allKinds'), pinned: true },
      ...DOCUMENT_TYPE_GROUPS.flatMap((group) =>
        group.types.map((ref) => ({
          value: documentTypeValue(ref),
          label: tDocs(documentTypeTitleKey(ref)),
          group: tRoot(group.labelKey),
        })),
      ),
    ],
    [t, tDocs, tRoot],
  );
  const emptyKind = verificationEmptyKind(queue.length, rows.length, filtersSet);

  // ── «Otwórz» (popup-blocker-safe, `useOpenBlobInTab`) ──────────────────
  const popupBlocked = t('errors.popupBlocked');
  const openFailed = t('errors.openFailed');
  const blobMessages = useMemo(
    () => ({ popupBlocked, loadFailed: openFailed }),
    [popupBlocked, openFailed],
  );
  const { open: openBlob, isPending: isOpening } = useOpenBlobInTab(toast.error, blobMessages);
  const openFile = useCallback(
    (item: DocumentVerificationItem) => {
      const key = verificationItemKey(item);
      if (isOpening(key)) return;
      // `open` calls `window.open` synchronously, before its first await.
      void openBlob({
        key,
        fetcher: () => downloadDocumentForVerification(item),
        mimeType: item.mimeType,
      });
    },
    [isOpening, openBlob],
  );

  // ── Decisions ───────────────────────────────────────────────────────────
  const approveM = useApproveDocument();
  const invalidate = useInvalidateVerificationViews();
  const deciding = useDecidingKeys();
  const approving = useApprovingKeys();
  const [rejectTarget, setRejectTarget] = useState<RejectTarget | null>(null);

  // ── Focus after a row leaves (C.6) ──────────────────────────────────────
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const openRefs = useRef(new Map<string, HTMLButtonElement>());
  const approveRefs = useRef(new Map<string, HTMLButtonElement>());
  const [focusIntent, setFocusIntent] = useState<FocusIntent | null>(null);
  const dialogOpen = rejectTarget !== null;

  useEffect(() => {
    if (!focusIntent) return;
    const active = document.activeElement;
    const action = resolveFocusIntent(focusIntent, {
      keys,
      dialogOpen,
      deciding,
      focusIsFree: active === null || active === document.body,
    });
    if (action.type === 'wait') return;
    setFocusIntent(null);
    if (action.type === 'drop') return;
    // Next frame: the <Dialog> restores focus to its trigger in its own effect
    // cleanup — move on after it, and after the removed row's DOM is gone.
    window.requestAnimationFrame(() => {
      if (action.type === 'focusHeading') headingRef.current?.focus();
      else if (action.type === 'focusOpen') openRefs.current.get(action.key)?.focus();
      else approveRefs.current.get(action.key)?.focus();
    });
  }, [focusIntent, keys, dialogOpen, deciding]);

  const approve = useCallback(
    async (item: DocumentVerificationItem) => {
      const key = verificationItemKey(item);
      if (deciding.has(key)) return;
      const order = keys;
      try {
        await approveM.mutateAsync({ item });
        toast.success(t('approvedToast', { document: labels.document(item) }));
        setFocusIntent({ type: 'afterRemoval', key, order });
      } catch (err) {
        if (verificationDecisionError(err) === 'stale') {
          toast.error(t('errors.stale'));
          invalidate(item);
          setFocusIntent({ type: 'afterRemoval', key, order });
          return;
        }
        toast.error(tCommon('errorGeneric'));
        setFocusIntent({ type: 'restoreApprove', key, order });
      }
    },
    [approveM, deciding, invalidate, keys, labels, t, tCommon],
  );

  const onRejectDecided = useCallback(
    (item: DocumentVerificationItem) => {
      setFocusIntent({
        type: 'afterRemoval',
        key: verificationItemKey(item),
        order: rejectTarget?.order ?? keys,
      });
    },
    [keys, rejectTarget],
  );

  // ── Columns (C.5) ───────────────────────────────────────────────────────
  const columns = useMemo<DataTableColumn<DocumentVerificationItem>[]>(
    () => [
      {
        id: 'uploadedAt',
        header: t('columns.uploadedAt'),
        width: 'tight',
        cell: (item) => {
          const by = uploaderName(item.uploadedBy);
          return (
            <>
              <time dateTime={item.uploadedAt} className="block tabular-nums text-text">
                {formatDateTime(item.uploadedAt)}
              </time>
              {by && (
                <span className="block text-xs text-text-sub">
                  {t('uploadedBy', { name: by })}
                </span>
              )}
            </>
          );
        },
      },
      {
        id: 'carrier',
        header: t('columns.carrier'),
        width: 'flex',
        className: 'min-w-[180px]',
        cell: (item) => {
          const { primary, login } = carrierCell(item.carrier);
          return (
            <>
              {/* `line-clamp-2` is block-level itself (-webkit-box); the clamp
                  sits on the name only so a long name never hides the login. */}
              <span className="line-clamp-2 break-words font-semibold">{primary}</span>
              {login && (
                <span className="block font-mono text-xs text-text-sub">{login}</span>
              )}
            </>
          );
        },
      },
      {
        id: 'document',
        header: t('columns.document'),
        width: 'flex',
        className: 'min-w-[200px]',
        cell: (item) => (
          <>
            <span className="block font-semibold">{labels.type(item)}</span>
            <span className="block text-xs text-text-sub">{labels.entity(item)}</span>
          </>
        ),
      },
      {
        id: 'fileName',
        header: t('columns.fileName'),
        width: 'auto',
        cell: (item) => (
          <span className="block max-w-[16rem] truncate font-medium" title={item.fileName}>
            {item.fileName}
          </span>
        ),
      },
      {
        id: 'expiresAt',
        header: t('columns.expiresAt'),
        width: 'tight',
        cell: (item) => (
          <DocumentExpiryCell
            expiresAt={item.expiresAt}
            rule={documentTypeExpiryRule(itemDocumentType(item))}
            status={item.status}
            expirySeverity={item.expirySeverity}
          />
        ),
      },
      {
        id: 'actions',
        header: t('columns.actions'),
        width: 'tight',
        align: 'right',
        cell: (item) => {
          const key = verificationItemKey(item);
          const document = labels.document(item);
          const carrier = labels.carrier(item);
          return (
            <VerificationRowActions
              labels={{
                open: t('actions.open'),
                openAria: t('actions.openAria', { fileName: item.fileName }),
                reject: t('actions.reject'),
                rejectAria: t('actions.rejectAria', { document, carrier }),
                approve: t('actions.approve'),
                approveAria: t('actions.approveAria', { document, carrier }),
              }}
              opening={isOpening(key)}
              deciding={deciding.has(key)}
              approving={approving.has(key)}
              onOpen={() => openFile(item)}
              onReject={() => setRejectTarget({ item, order: keys })}
              onApprove={() => void approve(item)}
              openRef={(el) => {
                if (el) openRefs.current.set(key, el);
                else openRefs.current.delete(key);
              }}
              approveRef={(el) => {
                if (el) approveRefs.current.set(key, el);
                else approveRefs.current.delete(key);
              }}
            />
          );
        },
      },
    ],
    [t, labels, isOpening, deciding, approving, openFile, keys, approve],
  );

  return (
    <section className="mx-auto max-w-screen-2xl px-4 sm:px-6 lg:px-10 xl:px-12 py-8">
      {/* Page header — §6.3.1 p.1. `tabIndex={-1}`: the focus target once the
          last row has left (C.6). */}
      <div className="mb-6">
        <h1
          ref={headingRef}
          tabIndex={-1}
          className="text-2xl font-extrabold tracking-tight text-text focus:outline-none"
        >
          {t('title')}
        </h1>
        <p className="mt-1 text-sm text-text-sub">{t('subtitle')}</p>
      </div>

      {/* Filter bar — C.4; wraps on narrow screens, selects full width < sm. */}
      <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg bg-input p-2">
        <SearchSelect
          id="verification-carrier-filter"
          ariaLabel={t('filters.carrier')}
          className={SELECT_CLASS}
          value={filters.carrier ?? ''}
          disabled={isLoading}
          onChange={(next) => setFilters({ carrier: next || null })}
          options={carrierOptions}
        />
        <SearchSelect
          id="verification-kind-filter"
          ariaLabel={t('filters.kind')}
          className={SELECT_CLASS}
          value={filters.type ? documentTypeValue(filters.type) : ''}
          disabled={isLoading}
          onChange={(next) => setFilters({ type: parseDocumentTypeValue(next) })}
          options={kindOptions}
        />
        {filtersSet && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={clearFilters}
            // The bar is `bg-input` — the ghost hover would be invisible on it.
            className="hover:bg-card"
          >
            {t('filters.clear')}
          </Button>
        )}
        {queueQ.data && (
          <span role="status" className="ml-auto text-sm tabular-nums text-text-sub">
            {tDocs('count.files', { count: rows.length })}
          </span>
        )}
      </div>

      <DataTable
        rows={rows}
        columns={columns}
        rowKey={verificationItemKey}
        caption={t('title')}
        isLoading={isLoading}
        skeletonRows={5}
        {...queryErrorProps(queueQ)}
        hasActiveFilters={emptyKind === 'filtered'}
        empty={
          <EmptyState
            icon={FileCheck2}
            title={t('empty.title')}
            message={t('empty.message')}
          />
        }
        emptyFiltered={
          <EmptyState
            icon={FileCheck2}
            title={t('emptyFiltered.title')}
            message={t('emptyFiltered.message')}
            action={
              <Button type="button" variant="outline" size="sm" onClick={clearFilters}>
                {t('filters.clear')}
              </Button>
            }
          />
        }
      />

      <RejectDocumentDialog
        item={rejectTarget?.item ?? null}
        onOpenChange={(open) => {
          if (!open) setRejectTarget(null);
        }}
        onDecided={onRejectDecided}
      />
    </section>
  );
}

export { DocumentVerificationView };
