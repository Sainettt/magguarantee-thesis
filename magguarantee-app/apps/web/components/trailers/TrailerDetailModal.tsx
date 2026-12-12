'use client';

// Phase 6 — TrailerDetailModal. A thin, entity-specific wrapper that maps a
// TrailerDto into the generic <EntityDetailModal> props (docs/14-design-system.md
// §6.9, §6.17). The generic shell is NOT re-implemented here.
//
// The section order mirrors TrailerFormDialog's sections so the read-only view
// and the edit dialog feel like the same object: Identyfikacja · Wymiary · Dach
// · Wyposażenie · Załączniki. Dimension/capacity units come baked into the field
// labels themselves (`innerLength` → "Długość wewn. (m)"), exactly as the form
// renders them — so the values are bare numbers.
//
// Formatting reuses the shared helpers in components/ui/entity-detail-values.tsx
// and lib/format/numbers.ts — no duplicated Intl wrappers.
//
// docs/14 §19.11.5 (stage 3 of §19.11.13, 2026-11-19) — «Do uzupełnienia»:
// the header gains the row badge next to the status; it renders only with
// marks, as everywhere. With `fleet.write` AND the host's `onFillPending`, it
// and the bare badges of «Typ naczepy» and the side clearance are buttons: the
// header asks for `'first'`, a field for its own key (`pendingFill.ts`).
// Otherwise static.
//
// docs/14 §19.12.4 (D9, docs/37 §4.5) — the NON-field mark `certXlFile`
// («Certyfikat XL» «Jest», no approved certificate) sits AFTER the row's real
// value (`markedAfter`), never instead of it; same gate and jump. That value
// is «Brak» / «Jest, ważny» / «Jest, nieważny» since 2026-11-23 (<CertXlValue>,
// §19.15.4) — the carrier's own card shows it too.
//
// docs/14 §19.13.3 (BR7, docs/37 decision 7) — the CARRIER (role
// `przewoznik`) reads `<RecordUnavailableBadge>` in the header instead: his
// `pendingFields` is always `[]`, `departureBlocked` says the trailer cannot
// go on a new wyjazd. Staff never get it.
//
// docs/14 §13.4.1 (docs/37 §5.3) — pasy / maty / belki below 3: the value
// «Tak (2 szt.)» is followed by the red «brakuje 1 do 3» (<SecuringCountValue>).
// Same card for staff and for the carrier (`CarrierFleetPanel`).
//
// docs/14 §19.14 (docs/38) — «Maty» is the carrier's field: «Nie uzupełniono»
// for `null`; staff see the caption «Uzupełnia przewoźnik», the carrier's own
// card (`onEditMats`) the «Uzupełnij maty» / «Zmień» button.

import {
  Container,
  ExternalLink,
  FileText,
  Loader2,
  Package,
  PanelTop,
  Ruler,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useMemo, type ReactNode } from 'react';
import type {
  PendingStateKey,
  TrailerAttachmentDto,
  TrailerDto,
  TrailerPendableField,
} from '@magguarantee/shared';
import { toast } from 'sonner';

import { Badge } from '@/components/ui/Badge';
import { PendingDataBadge } from '@/components/fleet/PendingDataBadge';
import { RecordUnavailableBadge } from '@/components/fleet/RecordUnavailableBadge';
import { showsRecordUnavailable } from '@/components/fleet/recordUnavailableModel';
import { CertXlValue } from '@/components/trailers/CertXlValue';
import { SecuringCountValue } from '@/components/trailers/SecuringShortfall';
import {
  pendingFieldBadgeProps,
  pendingFillAction,
  pendingHeaderBadgeProps,
  type FillPendingHandler,
} from '@/components/fleet/pendingFill';
import { Button } from '@/components/ui/Button';
import {
  EntityDetailModal,
  type EntityDetailModalProps,
  type EntityDetailSection,
} from '@/components/ui/EntityDetailModal';
import {
  boolValue,
  emptyValue,
  textValue,
} from '@/components/ui/entity-detail-values';
import { downloadTrailerAttachment } from '@/lib/api/trailers';
import { formatDateTime } from '@/lib/format/numbers';
import { useAuth } from '@/lib/hooks/useAuth';
import { useCan } from '@/lib/hooks/useCan';
import { useOpenBlobInTab } from '@/lib/hooks/useOpenBlobInTab';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trailer: TrailerDto | null;
  /** Forwarded to the generic «Edytuj» action — the page opens
   *  TrailerFormDialog. Omit for read-only consumers (§6.6). */
  onEdit?: () => void;
  /**
   * A «Do uzupełnienia» badge was clicked (§19.11.5): a field's badge passes
   * its key, the header badge `'first'`. The host closes the card and opens
   * TrailerFormDialog with `focusPendingField`. The badges are buttons only
   * with `fleet.write` AND this callback; otherwise static.
   */
  onFillPending?: FillPendingHandler;
  /** The footer's close button (§6.6): «Zamknij» (default) or «Wstecz» — the
   *  card nested in the carrier chain (§19.11.4). Same close either way. */
  closeVariant?: EntityDetailModalProps['closeVariant'];
  /**
   * The carrier's own card (docs/14 §19.14.3, docs/38): the «Maty» row gets
   * «Uzupełnij maty» / «Zmień», and the host opens `<TrailerMatsDialog>`.
   * Passed by `CarrierFleetPanel` only, with `fleet.carrier_fields.write`;
   * without it the row is the staff read-only view with its caption.
   */
  onEditMats?: () => void;
}

export function TrailerDetailModal({
  open,
  onOpenChange,
  trailer,
  onEdit,
  onFillPending,
  closeVariant = 'close',
  onEditMats,
}: Props) {
  const t = useTranslations('trailers');
  const tMats = useTranslations('trailers.carrierMats');
  const tCommon = useTranslations('common');
  const tDetail = useTranslations('entityDetail');
  const tMark = useTranslations('pendingData.markLabels');
  // §19.11.9 — «Do uzupełnienia» badges are buttons only with `fleet.write`.
  const canWriteFleet = useCan('fleet.write');
  // §19.13.3 — the carrier looking at his own trailer.
  // scope: WHO is looking (the carrier's wording of the same state), not a right.
  const carrierViewer = useAuth().user?.role === 'przewoznik';

  // Popup-blocker-safe "open in new tab" flow (reuses the vehicle strings).
  const tVehicles = useTranslations('vehicles');
  const popupBlocked = tVehicles('attachmentPopupBlocked');
  const loadFailed = tVehicles('attachmentOpenError');
  const blobMessages = useMemo(
    () => ({ popupBlocked, loadFailed }),
    [popupBlocked, loadFailed],
  );
  const { open: openAttachment, isPending: isAttachmentPending } =
    useOpenBlobInTab(toast.error, blobMessages);

  if (!trailer) return null;

  // §19.10.1 — the type is an import placeholder while marked.
  const typePending = trailer.pendingFields.includes('trailerTypeId');

  const f = (key: string) => t(`fields.${key}`);
  const yes = tCommon('yes');
  const no = tCommon('no');
  const bool = (v: boolean | null | undefined) => boolValue(v, yes, no);
  // §19.11.9 — the badges' fill action, or `undefined` → all static.
  const fill = pendingFillAction(canWriteFleet, onFillPending);

  // §19.10.1 — a marked field shows the badge instead of its import
  // placeholder; §19.11.5 — with `fill`, a button to THIS field, named after
  // its row (`labelField`: the type's row is «Typ naczepy», its key
  // `trailerTypeId`).
  const marked = (
    key: TrailerPendableField,
    labelField: string,
    value: ReactNode,
  ): ReactNode =>
    trailer.pendingFields.includes(key) ? (
      <PendingDataBadge {...pendingFieldBadgeProps(fill, key, f(labelField))} />
    ) : (
      value
    );

  // §19.12.4 (D9) — a NON-field mark: the badge AFTER the row's real value.
  const markedAfter = (key: PendingStateKey<'trailer'>, value: ReactNode): ReactNode =>
    trailer.pendingFields.includes(key) ? (
      <span className="flex flex-wrap items-center gap-2">
        {value}
        <PendingDataBadge {...pendingFieldBadgeProps(fill, key, tMark(key))} />
      </span>
    ) : (
      value
    );

  // docs/14 §19.14.2 / §19.14.3 — mats are the carrier's field (docs/38).
  // `null` reads «Nie uzupełniono» (waiting for an answer, not «n/a»). Staff
  // (no `onEditMats`) get the caption «Uzupełnia przewoźnik» under the value;
  // the carrier's own card gets the «Uzupełnij maty» / «Zmień» button instead.
  // A count below 3 shows the red shortfall (<SecuringCountValue>, docs/14
  // §13.4.1) — the same value as belts and beams.
  const matsValue: ReactNode =
    trailer.mats == null ? (
      <span className="text-text-sub">{tMats('notFilled')}</span>
    ) : (
      <SecuringCountValue flag={trailer.mats} count={trailer.matsCount} />
    );
  const matsRow: ReactNode = onEditMats ? (
    <span className="flex flex-wrap items-center gap-2">
      {matsValue}
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="max-sm:min-h-11"
        onClick={onEditMats}
        aria-label={trailer.mats == null ? undefined : tMats('changeAria')}
      >
        {trailer.mats == null ? tMats('hint') : tMats('change')}
      </Button>
    </span>
  ) : (
    <span className="flex flex-col gap-0.5">
      {matsValue}
      <span className="text-xs text-text-sub">{tMats('staffCaption')}</span>
    </span>
  );

  // Status + (§19.11.5) the row «Do uzupełnienia» badge, only with marks.
  const badges: ReactNode = (
    <>
      {trailer.active ? (
        <Badge variant="success">{tCommon('active')}</Badge>
      ) : (
        <Badge variant="muted">{tCommon('inactive')}</Badge>
      )}
      {carrierViewer && showsRecordUnavailable(trailer) ? (
        <RecordUnavailableBadge kind="trailer" />
      ) : null}
      <PendingDataBadge
        entity="trailer"
        pendingFields={trailer.pendingFields}
        {...pendingHeaderBadgeProps(fill, 'trailer', trailer.pendingFields)}
      />
    </>
  );

  const numValue = (v: number | null | undefined): ReactNode =>
    v != null ? <span className="tabular-nums">{v}</span> : emptyValue();

  const sections: EntityDetailSection[] = [
    {
      title: t('sections.identification'),
      icon: Container,
      rows: [
        {
          label: f('carrier'),
          value: textValue(trailer.carrier?.name ?? trailer.carrier?.login),
        },
        { label: f('plateNumber'), value: textValue(trailer.plateNumber) },
        {
          label: f('trailerType'),
          // §19.10.1 — a marked type is the import placeholder: the badge instead.
          value: marked(
            'trailerTypeId',
            'trailerType',
            trailer.trailerType
              ? textValue(
                  trailer.trailerType.shortCode
                    ? `[${trailer.trailerType.shortCode}] ${trailer.trailerType.name}`
                    : trailer.trailerType.name,
                )
              : emptyValue(),
          ),
        },
      ],
    },
    {
      title: t('sections.dimensions'),
      icon: Ruler,
      rows: [
        { label: f('innerLength'), value: numValue(trailer.innerLength) },
        { label: f('innerWidth'), value: numValue(trailer.innerWidth) },
        { label: f('innerHeight'), value: numValue(trailer.innerHeight) },
        { label: f('capacity'), value: numValue(trailer.capacity) },
        // Metres since stage 13 (bare number — the unit is in the label);
        // older rows above 5 m are shown as stored.
        {
          label: f('sideClearance'),
          value: marked('sideClearance', 'sideClearance', numValue(trailer.sideClearance)),
        },
      ],
    },
    {
      title: t('sections.roof'),
      icon: PanelTop,
      rows: [
        { label: f('liftingRoof'), value: bool(trailer.liftingRoof) },
        { label: f('slidingRoof'), value: bool(trailer.slidingRoof) },
        { label: f('edscha'), value: bool(trailer.edscha) },
      ],
    },
    {
      title: t('sections.equipment'),
      icon: Package,
      span: 'full',
      rows: [
        // docs/14 §13.4.1 — «Tak (2 szt.)» + the red «brakuje 1 do 3».
        {
          label: f('belts'),
          value: <SecuringCountValue flag={trailer.belts} count={trailer.beltsCount} />,
        },
        { label: f('mats'), value: matsRow },
        {
          label: f('beams'),
          value: <SecuringCountValue flag={trailer.beams} count={trailer.beamsCount} />,
        },
        { label: f('palletBox'), value: bool(trailer.palletBox) },
        { label: f('multilock'), value: bool(trailer.multilock) },
        // §19.15.4 — Brak / Jest, ważny / Jest, nieważny (red badge).
        {
          label: f('certXl'),
          value: markedAfter(
            'certXlFile',
            <CertXlValue certXl={trailer.certXl} certXlValid={trailer.certXlValid} />,
          ),
        },
        { label: f('notes'), value: textValue(trailer.notes) },
      ],
    },
  ];

  if (trailer.attachments && trailer.attachments.length > 0) {
    sections.push({
      title: t('sections.attachments'),
      icon: FileText,
      span: 'full',
      rows: trailer.attachments.map((att) => ({
        label: t(`attachmentCategory.${att.category}`),
        value: (
          <AttachmentRowValue
            trailerId={trailer.id}
            attachment={att}
            openLabel={t('attachmentOpen')}
            pending={isAttachmentPending(att.id)}
            onOpen={openAttachment}
          />
        ),
      })),
    });
  }

  const meta: ReactNode = (
    <>
      {tDetail('createdAt')} {formatDateTime(trailer.createdAt)}
      {' · '}
      {tDetail('updatedAt')} {formatDateTime(trailer.updatedAt)}
    </>
  );

  return (
    <EntityDetailModal
      open={open}
      onOpenChange={onOpenChange}
      title={trailer.plateNumber}
      subtitle={
        typePending ? undefined : (trailer.trailerType?.shortCode ?? trailer.trailerType?.name)
      }
      badges={badges}
      sections={sections}
      meta={meta}
      onEdit={onEdit}
      closeVariant={closeVariant}
    />
  );
}

interface AttachmentRowValueProps {
  trailerId: string;
  attachment: TrailerAttachmentDto;
  openLabel: string;
  pending: boolean;
  onOpen: (args: {
    key: string;
    fetcher: () => Promise<Blob>;
    mimeType?: string;
  }) => Promise<void>;
}

function AttachmentRowValue({
  trailerId,
  attachment,
  openLabel,
  pending,
  onOpen,
}: AttachmentRowValueProps) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      disabled={pending}
      aria-busy={pending}
      aria-label={`${openLabel} — ${attachment.fileName}`}
      className="-mx-2 max-w-full justify-start font-normal"
      onClick={() =>
        void onOpen({
          key: attachment.id,
          fetcher: () => downloadTrailerAttachment(trailerId, attachment.id),
          mimeType: attachment.mimeType,
        })
      }
    >
      {pending ? (
        <Loader2 size={14} className="shrink-0 animate-spin" aria-hidden />
      ) : (
        <ExternalLink size={14} className="shrink-0" aria-hidden />
      )}
      <span className="truncate">{attachment.fileName}</span>
    </Button>
  );
}
