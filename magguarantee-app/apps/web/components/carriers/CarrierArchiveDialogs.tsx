'use client';

// docs/14 §19.17.2–4 (docs/39 stage 3) — the carrier's lifecycle dialogs, one
// flow, ONE dialog open at a time (`carrierArchiveModel.ts` decides the steps):
//
//   archive    «Zarchiwizować przewoźnika?» — the consequences, an optional
//              «Powód» (≤ 500, `ArchiveCarrierSchema`), «Archiwizuj» (brand,
//              D3: the action is reversible).
//     409 CARRIER_HAS_OPEN_WORK → openWork: the SAME <Dialog> shows the
//              unfinished wyjazdy / undecided wnioski (from `extensions`; the
//              api's message when they cannot be read), with links to them —
//              the wnioski only with `claims.read` (D10). Focus → its title.
//     409 CARRIER_ALREADY_ARCHIVED → toast, close, re-read the lists.
//   restore    «Przywrócić przewoźnika?» — what comes back (`archivedFleet`
//              of `GET /carriers/:id`, a skeleton while it loads, a generic
//              line without it), what does not.
//     409 CARRIER_NOT_ARCHIVED → toast, close, re-read.
//   hardDelete <ConfirmDeleteWithReasonDialog> + the consequences (D7).
//     409 CARRIER_HAS_REFERENCES → history: the delete dialog closes and
//              «Nie można usunąć trwale» opens with the non-zero counts; a
//              WORKING carrier gets «Archiwizuj» (with `carriers.archive`),
//              which opens the archive step with the delete's reason (D8).
//
// Any other refusal toasts and keeps the dialog (and what was typed). While a
// request runs the dialog cannot be closed (as `RestoreDelegationDialog`). The
// dismiss button is «Wróć», not «Anuluj» (§22.3 precedent).
//
// The host passes a `request` (a new object opens the flow) and clears it in
// `onClose`. The 409s are dialogs, not toasts (D6).

import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { Archive, ArchiveRestore, ArrowRight } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useEffect, useReducer, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import {
  ArchiveCarrierSchema,
  CARRIER_ARCHIVE_REASON_MAX,
  formatVehicleLabel,
  type CarrierDto,
  type CarrierOpenClaim,
  type CarrierOpenDelegation,
} from '@magguarantee/shared';

import { StatusBadge } from '@/components/carrier/StatusBadge';
import { FormField } from '@/components/forms/Form';
import { Button } from '@/components/ui/Button';
import { ConfirmDeleteWithReasonDialog } from '@/components/ui/ConfirmDeleteWithReasonDialog';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/Dialog';
import { Skeleton } from '@/components/ui/Skeleton';
import { Textarea } from '@/components/ui/Textarea';
import { VehicleLabel } from '@/components/vehicles/VehicleLabel';
import {
  archiveCarrierErrorKind,
  carrierHistory,
  carrierOpenWork,
  isCarrierHistoryError,
  isCarrierNotArchived,
} from '@/lib/api/problemCode';
import { formatDateFull } from '@/lib/format/numbers';
import { useCan } from '@/lib/hooks/useCan';
import {
  useArchiveCarrier,
  useCarrierCard,
  useHardDeleteCarrier,
  useRestoreCarrier,
} from '@/lib/hooks/useCarrierArchive';
import { CARRIERS_KEY } from '@/lib/hooks/useCarriers';

import {
  carrierArchiveFlowReducer,
  carrierArchiveFlowStart,
  carrierArchiveLabel,
  carrierHistoryView,
  carrierOpenWorkView,
  restoreFleetLine,
  type CarrierArchiveRequest,
  type CarrierArchiveTarget,
  type CarrierHistoryView,
  type CarrierOpenWorkView,
} from './carrierArchiveModel';

export interface CarrierArchiveDialogsProps {
  /** What to open — a new object starts the flow; `null` — nothing. */
  request: CarrierArchiveRequest | null;
  /** The flow ended (done, dismissed or refused for good) — clear `request`. */
  onClose: () => void;
  /** The carrier went to the archive (the api's archived DTO). */
  onArchived?: (carrier: CarrierDto) => void;
  /** The carrier is back (the api's live DTO) — the card leaves its archive mode. */
  onRestored?: (carrier: CarrierDto) => void;
  /** «Usuń trwale» went through — the card leaves for the archive list. */
  onHardDeleted?: (carrier: CarrierArchiveTarget) => void;
}

/** The marker attribute (`data-carrier-archive-focus`) of what a step transition focuses. */
const STEP_FOCUS_SELECTOR = '[data-carrier-archive-focus]';

const LINK_CLASS =
  'inline-flex items-center gap-1 rounded-sm text-sm font-medium text-text underline underline-offset-2 ' +
  'hover:text-brand focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-brand/40 ' +
  'max-sm:min-h-11';

const FOOTER_CLASS = 'max-sm:flex-col-reverse max-sm:items-stretch';

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : '';
}

export function CarrierArchiveDialogs({
  request,
  onClose,
  onArchived,
  onRestored,
  onHardDeleted,
}: CarrierArchiveDialogsProps) {
  const t = useTranslations('carriers');
  const tConfirm = useTranslations('confirmDelete');
  const tCommon = useTranslations('common');
  const qc = useQueryClient();
  const canArchive = useCan('carriers.archive');
  const canReadClaims = useCan('claims.read');

  const [flow, dispatch] = useReducer(carrierArchiveFlowReducer, request, carrierArchiveFlowStart);
  // A new request restarts the flow (React's «adjust state while rendering»).
  const [seenRequest, setSeenRequest] = useState(request);
  if (seenRequest !== request) {
    setSeenRequest(request);
    dispatch({ type: 'start', request });
  }

  const finish = () => {
    dispatch({ type: 'close' });
    onClose();
  };

  // The carrier of the request in flight — the callbacks outlive the render.
  const carrier = flow.step === 'closed' ? null : flow.carrier;
  const carrierRef = useRef(carrier);
  carrierRef.current = carrier;
  const label = carrier ? carrierArchiveLabel(carrier) : '';
  const currentLabel = () => (carrierRef.current ? carrierArchiveLabel(carrierRef.current) : '');

  const archiveM = useArchiveCarrier({
    onSuccess: (archived) => {
      toast.success(t('archive.dialog.toast', { carrier: currentLabel() }));
      onArchived?.(archived);
      finish();
    },
    onError: (err) => {
      const kind = archiveCarrierErrorKind(err);
      if (kind === 'openWork') {
        dispatch({
          type: 'openWork',
          openWork: carrierOpenWorkView(carrierOpenWork(err), messageOf(err)),
        });
        return;
      }
      if (kind === 'alreadyArchived') {
        toast.error(t('archive.dialog.alreadyArchived'));
        finish();
        void qc.invalidateQueries({ queryKey: CARRIERS_KEY });
        return;
      }
      // 403 / 404 / network / 5xx — the dialog stays, the reason too.
      toast.error(t('archive.dialog.errorToast'));
    },
  });

  const restoreM = useRestoreCarrier({
    onSuccess: (restored) => {
      toast.success(t('restore.toast', { carrier: currentLabel() }));
      onRestored?.(restored);
      finish();
    },
    onError: (err) => {
      if (isCarrierNotArchived(err)) {
        toast.error(t('restore.notArchived'));
        finish();
        void qc.invalidateQueries({ queryKey: CARRIERS_KEY });
        return;
      }
      toast.error(t('restore.errorToast'));
    },
  });

  const hardDeleteM = useHardDeleteCarrier();
  // The «historia» of a refused delete waits here until its dialog has closed
  // — then ONE update swaps the dialogs, so the closing one hands focus back
  // before the opening one takes it.
  const pendingHistory = useRef<{ history: CarrierHistoryView; reason: string } | null>(null);

  // The restore's «fleet» line reads the card (`archivedFleet`) — cached when
  // the dialog is opened from the card itself.
  const restoreCard = useCarrierCard(flow.step === 'restore' ? flow.carrier.id : null);

  const pending = archiveM.isPending || restoreM.isPending;

  // A step taken inside the open dialog (history → archive, archive → openWork)
  // moves focus to the step's marked element: the reason field, the 409 title
  // (so a screen reader reads the new heading). The first open is the
  // dialog's own focus — this effect runs after it and lands on the same field.
  useEffect(() => {
    if (flow.step !== 'archive' && flow.step !== 'openWork') return;
    document.querySelector<HTMLElement>(STEP_FOCUS_SELECTOR)?.focus();
  }, [flow]);

  const dialogOpen =
    flow.step === 'archive' ||
    flow.step === 'openWork' ||
    flow.step === 'restore' ||
    flow.step === 'history';

  return (
    <>
      <Dialog
        open={dialogOpen}
        onOpenChange={(next) => {
          if (!next && !pending) finish();
        }}
      >
        <DialogContent className="max-w-lg max-sm:p-4">
          {flow.step === 'archive' ? (
            <ArchiveStep
              // A fresh form per entry — its reason seeds it (D8), nothing stale.
              key={`${flow.carrier.id}:${flow.reason}`}
              label={label}
              login={flow.carrier.login}
              initialReason={flow.reason}
              pending={archiveM.isPending}
              onBack={finish}
              onSubmit={(reason) =>
                archiveM.mutate({ id: flow.carrier.id, body: reason ? { reason } : {} })
              }
            />
          ) : null}

          {flow.step === 'openWork' ? (
            <OpenWorkStep
              label={label}
              openWork={flow.openWork}
              canReadClaims={canReadClaims}
              onClose={finish}
            />
          ) : null}

          {flow.step === 'restore' ? (
            <>
              <DialogHeader>
                <DialogTitle>{t('restore.title')}</DialogTitle>
                <DialogDescription>{t('restore.description', { carrier: label })}</DialogDescription>
              </DialogHeader>
              <RestoreConsequences
                line={restoreFleetLine({
                  isLoading: restoreCard.isLoading,
                  carrier: restoreCard.data,
                })}
              />
              <DialogFooter className={FOOTER_CLASS}>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="max-sm:min-h-11"
                  onClick={finish}
                  disabled={restoreM.isPending}
                >
                  {t('archive.back')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  className="gap-1.5 max-sm:min-h-11"
                  onClick={() => restoreM.mutate(flow.carrier.id)}
                  disabled={restoreM.isPending}
                >
                  <ArchiveRestore size={14} aria-hidden="true" />
                  {restoreM.isPending ? t('restore.pending') : t('restore.confirm')}
                </Button>
              </DialogFooter>
            </>
          ) : null}

          {flow.step === 'history' ? (
            <>
              <DialogHeader>
                <DialogTitle>{t('hardDelete.history.title')}</DialogTitle>
                <DialogDescription>
                  {t('hardDelete.history.description', { carrier: label })}
                </DialogDescription>
              </DialogHeader>
              {flow.history.kind === 'counts' ? (
                <ul className="list-disc pl-5 text-sm text-text">
                  {flow.history.lines.map((line) => (
                    <li key={line.key}>
                      {t(`hardDelete.history.${line.key}`, { count: line.count })}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-text">{flow.history.message}</p>
              )}
              <p className="mt-3 text-sm text-text-sub">
                {flow.carrier.archived
                  ? t('hardDelete.history.alreadyArchived')
                  : t('hardDelete.history.archiveHint')}
              </p>
              <DialogFooter className={FOOTER_CLASS}>
                {flow.carrier.archived ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="max-sm:min-h-11"
                    onClick={finish}
                  >
                    {tCommon('close')}
                  </Button>
                ) : (
                  <>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="max-sm:min-h-11"
                      onClick={finish}
                    >
                      {t('archive.back')}
                    </Button>
                    {canArchive ? (
                      <Button
                        type="button"
                        size="sm"
                        className="gap-1.5 max-sm:min-h-11"
                        onClick={() => dispatch({ type: 'archiveFromHistory' })}
                      >
                        <Archive size={14} aria-hidden="true" />
                        {t('archive.action')}
                      </Button>
                    ) : null}
                  </>
                )}
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      <ConfirmDeleteWithReasonDialog
        open={flow.step === 'hardDelete'}
        onOpenChange={(next) => {
          if (next) return;
          const history = pendingHistory.current;
          pendingHistory.current = null;
          if (history) dispatch({ type: 'history', ...history });
          else finish();
        }}
        entityLabel={tConfirm('entityLabel.carrier')}
        entityName={label}
        isLoading={hardDeleteM.isPending}
        details={carrier ? <HardDeleteConsequences login={carrier.login} /> : null}
        onConfirm={async (reason) => {
          const target = carrierRef.current;
          if (!target) return;
          try {
            await hardDeleteM.mutateAsync({ id: target.id, body: { reason } });
            toast.success(t('hardDelete.toast', { carrier: carrierArchiveLabel(target) }));
            onHardDeleted?.(target);
          } catch (err) {
            if (isCarrierHistoryError(err)) {
              // Resolves → the delete dialog closes → «historia» (onOpenChange above).
              pendingHistory.current = {
                history: carrierHistoryView(carrierHistory(err), messageOf(err)),
                reason,
              };
              return;
            }
            toast.error(tConfirm('errorToast'));
            throw err;
          }
        }}
      />
    </>
  );
}

// ─── «Archiwizuj» (§19.17.2) ─────────────────────────────────────────────────

interface ArchiveFormValues {
  reason: string;
}

function ArchiveStep({
  label,
  login,
  initialReason,
  pending,
  onBack,
  onSubmit,
}: {
  label: string;
  login: string;
  initialReason: string;
  pending: boolean;
  onBack: () => void;
  /** The validated reason — trimmed, `undefined` when empty. */
  onSubmit: (reason: string | undefined) => void;
}) {
  const t = useTranslations('carriers.archive.dialog');
  const tArchive = useTranslations('carriers.archive');
  const form = useForm<ArchiveFormValues>({
    resolver: zodResolver(ArchiveCarrierSchema),
    defaultValues: { reason: initialReason },
  });
  const count = (form.watch('reason') ?? '').length;
  const error = form.formState.errors.reason?.message;

  return (
    <form
      onSubmit={form.handleSubmit((values) => onSubmit(values.reason || undefined))}
      noValidate
    >
      <DialogHeader>
        <DialogTitle>{t('title')}</DialogTitle>
        <DialogDescription>{t('description', { carrier: label })}</DialogDescription>
      </DialogHeader>
      <ul className="list-disc space-y-1 pl-5 text-sm text-text-sub">
        <li className="font-medium text-text">{t('hidden')}</li>
        <li>{t('account')}</li>
        <li>{t('gps')}</li>
        <li>{t('transfers')}</li>
        <li>{t('historyStays')}</li>
        <li>{t('loginKept', { login })}</li>
      </ul>
      <FormField
        label={t('reasonLabel')}
        htmlFor="carrier-archive-reason"
        error={error}
        className="mt-4"
        description={
          <span className="block text-right tabular-nums">{t('reasonCount', { count })}</span>
        }
      >
        <Textarea
          id="carrier-archive-reason"
          rows={3}
          maxLength={CARRIER_ARCHIVE_REASON_MAX}
          placeholder={t('reasonPlaceholder')}
          disabled={pending}
          data-carrier-archive-focus=""
          {...form.register('reason')}
        />
      </FormField>
      <DialogFooter className={FOOTER_CLASS}>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="max-sm:min-h-11"
          onClick={onBack}
          disabled={pending}
        >
          {tArchive('back')}
        </Button>
        <Button type="submit" size="sm" className="gap-1.5 max-sm:min-h-11" disabled={pending}>
          <Archive size={14} aria-hidden="true" />
          {pending ? t('pending') : t('confirm')}
        </Button>
      </DialogFooter>
    </form>
  );
}

// ─── 409 «niezakończone sprawy» (§19.17.2) ───────────────────────────────────

function OpenWorkStep({
  label,
  openWork,
  canReadClaims,
  onClose,
}: {
  label: string;
  openWork: CarrierOpenWorkView;
  canReadClaims: boolean;
  onClose: () => void;
}) {
  const t = useTranslations('carriers.archive.openWork');
  const tCommon = useTranslations('common');

  return (
    <>
      <DialogHeader>
        <DialogTitle tabIndex={-1} className="focus:outline-none" data-carrier-archive-focus="">
          {t('title')}
        </DialogTitle>
        <DialogDescription>{t('description', { carrier: label })}</DialogDescription>
      </DialogHeader>
      <div className="max-h-[50vh] space-y-4 overflow-y-auto">
        {openWork.kind === 'message' ? (
          <p className="text-sm text-text">{openWork.message}</p>
        ) : (
          <>
            {openWork.delegations.length > 0 ? (
              <section>
                <h3 className="text-[11px] font-bold uppercase tracking-wider text-text-sub">
                  {t('tripsHeading', { count: openWork.delegations.length })}
                </h3>
                <ul className="divide-y divide-border">
                  {openWork.delegations.map((trip) => (
                    <OpenTripRow key={trip.id} trip={trip} onFollow={onClose} />
                  ))}
                </ul>
              </section>
            ) : null}
            {openWork.claims.length > 0 ? (
              <section>
                <h3 className="text-[11px] font-bold uppercase tracking-wider text-text-sub">
                  {t('claimsHeading', { count: openWork.claims.length })}
                </h3>
                <ul className="divide-y divide-border">
                  {openWork.claims.map((claim) => (
                    <OpenClaimRow
                      key={claim.id}
                      claim={claim}
                      canRead={canReadClaims}
                      onFollow={onClose}
                    />
                  ))}
                </ul>
                {canReadClaims ? null : (
                  <p className="mt-1 text-xs text-text-sub">{t('claimsNoAccess')}</p>
                )}
              </section>
            ) : null}
          </>
        )}
      </div>
      <DialogFooter className={FOOTER_CLASS}>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="max-sm:min-h-11"
          onClick={onClose}
        >
          {tCommon('close')}
        </Button>
      </DialogFooter>
    </>
  );
}

function OpenTripRow({ trip, onFollow }: { trip: CarrierOpenDelegation; onFollow: () => void }) {
  const t = useTranslations('carriers.archive.openWork');
  const date = formatDateFull(trip.departureAt);
  const vehicle = trip.plateNumber
    ? formatVehicleLabel({ plateNumber: trip.plateNumber, sideNumber: trip.sideNumber })
    : '—';
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
      {trip.plateNumber ? (
        <VehicleLabel
          layout="inline"
          className="text-sm text-text"
          plateNumber={trip.plateNumber}
          sideNumber={trip.sideNumber}
        />
      ) : (
        <span className="text-sm text-text-sub">—</span>
      )}
      <StatusBadge status={trip.status} className="whitespace-nowrap" />
      <span className="text-xs tabular-nums text-text-sub">{t('departure', { date })}</span>
      <Link
        href={`/employee/opieka/delegations?open=${encodeURIComponent(trip.id)}`}
        className={`${LINK_CLASS} sm:ml-auto`}
        aria-label={t('showTripAria', { vehicle, date })}
        onClick={onFollow}
      >
        {t('showTrip')}
        <ArrowRight size={12} aria-hidden="true" />
      </Link>
    </li>
  );
}

function OpenClaimRow({
  claim,
  canRead,
  onFollow,
}: {
  claim: CarrierOpenClaim;
  canRead: boolean;
  onFollow: () => void;
}) {
  const t = useTranslations('carriers.archive.openWork');
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
      <span className="font-mono text-sm text-text">{claim.nrZgl}</span>
      <StatusBadge status={claim.status} className="whitespace-nowrap" />
      {canRead ? (
        <Link
          href={`/employee/claims?nrZgl=${encodeURIComponent(claim.nrZgl)}`}
          className={`${LINK_CLASS} sm:ml-auto`}
          aria-label={t('showClaimAria', { nrZgl: claim.nrZgl })}
          onClick={onFollow}
        >
          {t('showClaim')}
          <ArrowRight size={12} aria-hidden="true" />
        </Link>
      ) : null}
    </li>
  );
}

// ─── «Przywróć» (§19.17.4) ───────────────────────────────────────────────────

function RestoreConsequences({ line }: { line: ReturnType<typeof restoreFleetLine> }) {
  const t = useTranslations('carriers.restore');
  return (
    <ul className="list-disc space-y-1 pl-5 text-sm text-text-sub">
      {line.kind === 'loading' ? (
        <li className="list-none -ml-5">
          <Skeleton className="h-4 w-56" />
        </li>
      ) : (
        <li className="font-medium text-text">
          {line.kind === 'count'
            ? t('fleet', {
                vehicles: line.vehicles,
                trailers: line.trailers,
                drivers: line.drivers,
              })
            : t('fleetGeneric')}
        </li>
      )}
      <li>{t('account')}</li>
      <li>{t('notBack')}</li>
      <li>{t('deletedEarlier')}</li>
    </ul>
  );
}

// ─── «Usuń trwale» (§19.17.3, D7) ────────────────────────────────────────────

function HardDeleteConsequences({ login }: { login: string }) {
  const t = useTranslations('carriers.hardDelete.details');
  return (
    <ul className="list-disc space-y-1 pl-5 text-sm text-text-sub">
      {/* The strong warning — `text-danger` on `bg-card` ≥ 4.5:1 in both themes. */}
      <li className="font-semibold text-danger">{t('gone')}</li>
      <li>{t('gps')}</li>
      <li>{t('login', { login })}</li>
      <li>{t('onlyEmpty')}</li>
    </ul>
  );
}
