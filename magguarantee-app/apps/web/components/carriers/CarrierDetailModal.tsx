'use client';

// Phase 6 — CarrierDetailModal. A thin, entity-specific wrapper that maps a
// CarrierDto into the generic <EntityDetailModal> props using the locked
// section field mapping (docs/14-design-system.md §6.10):
//   Dane konta i kontakt · Dane firmy · Finanse · Dokumenty wymagane ·
//   Pozwolenia · Przypisanie.
//
// 2026-10-29 (§6.10 changelog, §19.3): «Ważność OCP» / «Ważność licencji»
// left «Finanse» — the expiry lives on each file. «Dokumenty wymagane» lists
// the APPROVED files of the OCP, the CEIDG / KRS / foreign register (with the
// «Niemcy · HRB …» line, docs/14 §19.18.4) and the kabotaż DE
// insurance (from `GET /carriers/:id/attachments`, only with
// `carrier_documents.read`), and <MissingDocumentsNotice> leads the body when
// `missingDocuments` is not empty. No tone on the dates here — the modal is a
// reference; tones live in the «Dokumenty» tab and «Alerty».
//
// 2026-11-12 (§19.9): every «brak» of the card is an action. With
// `fleet.write` the «Brak: …» chips of the header are buttons
// (`onAddFleet(entity)`); with `carrier_documents.add` / `carriers.write` the
// rows of «Brakujące dokumenty» get «Dodaj» / «Wybierz rejestr»
// (`onAddDocument(item)`). The page closes the card and opens the form or the
// upload dialog, then reopens the card (the relay of §19.9.1). Without the
// right — or without the callback — the chip and the row stay plain status,
// and the old «(Edytuj)» hint is gone.
//
// 2026-11-18 (§19.10.1, docs/36): the header carries «Do uzupełnienia» for the
// carrier's own `pendingFields` (until stage 7 the fleet's `pendingFleet`
// counted in its title too), and every marked field shows the badge INSTEAD of its import
// placeholder — never «0 EUR», a blank or a `…@myfloat.invalid` address.
//
// 2026-11-19 (§19.11.5, stage 3 of §19.11.13): with `carriers.write` AND the
// host's `onFillPending`, those badges are buttons into the carrier form — a
// field's badge asks for its own key, the header badge for `'first'`.
// `pendingFill.ts` decides; without the callback every badge is as before.
//
// 2026-11-19 (§19.11.2, stage 7 of §19.11.13): the header badge counts the
// carrier's OWN `pendingFields` only (decision 12) — no own marks, no header
// badge; the fleet's marks live on the «Flota» strip, which the host's `fleet`
// + `onOpenFleet` put in the pinned `headerExtra` slot (only when the viewer
// may read a type — an empty slot would still draw its hairline). Focus on
// open (`carrierCardFocusTarget`, the host's `focusOnOpen`): back from the
// fleet dialog — the strip button it was opened from; otherwise braki first,
// as §19.9.6 had it before the strip sat between the chips and «Brakujące
// dokumenty».
//
// 2026-11-19 (§19.11.4, stage 8): back from the carrier form a badge opened
// (`focusOnOpen="pending"`) — the header badge, the first remaining one, even
// when a «Brak: …» chip precedes it. <PendingDataBadge> takes no ref: a hidden
// marker right before it finds it (`pendingBadgeAfter`).
//
// 2026-11-25 (§19.17.8, docs/39): no «Aktywny / Nieaktywny» badge — a carrier
// is working or archived; the §6.10 sections are built by
// `carrierDetailSections.tsx`, shared with the archived carrier card.
//
// The generic shell is NOT re-implemented here — this file only does the
// CarrierDto → props mapping: badge row, the sections, the footer meta line,
// and forwarding onEdit to the page (which opens CarrierFormDialog).

import { useTranslations } from 'next-intl';
import { useEffect, useRef, type ReactNode } from 'react';
import type {
  CarrierDto,
  CarrierMissingDocument,
  CarrierPendableField,
} from '@magguarantee/shared';

import { CarrierFleetStrip } from '@/components/carriers/CarrierFleetStrip';
import { carrierDetailSections } from '@/components/carriers/carrierDetailSections';
import {
  carrierCardFocusTarget,
  pendingBadgeAfter,
  type CarrierCardFocus,
} from '@/components/carriers/carrierChainModel';
import { carrierFleetStripVisible } from '@/components/carriers/carrierFleetStripModel';
import { MissingDocumentsNotice } from '@/components/carriers/MissingDocumentsNotice';
import { PendingDataBadge } from '@/components/fleet/PendingDataBadge';
import {
  pendingFieldBadgeProps,
  pendingFillAction,
  pendingHeaderBadgeProps,
  type FillPendingHandler,
} from '@/components/fleet/pendingFill';
import { OnboardingMissingBadge } from '@/components/carriers/OnboardingMissingBadge';
import { canActOnMissingDocument } from '@/components/carriers/missingDocuments';
import {
  fleetChipAction,
  type MissingFleetEntity,
} from '@/components/carriers/onboardingMissing';
import {
  EntityDetailModal,
  type EntityDetailSection,
} from '@/components/ui/EntityDetailModal';
import type { Permission } from '@/lib/auth/permissions';
import { formatDateTime } from '@/lib/format/numbers';
import { useCan } from '@/lib/hooks/useCan';
import type { CarrierFleet, CarrierFleetType } from '@/lib/hooks/useCarrierFleet';
import { useCarrierAttachments } from '@/lib/hooks/useCarriers';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  carrier: CarrierDto | null;
  /** Forwarded to the generic «Edytuj» action — the page opens CarrierFormDialog.
   *  Omit it for read-only consumers: the «Edytuj» button is then not
   *  rendered (§6.6). */
  onEdit?: () => void;
  /** A «Brak: …» chip was clicked (§19.9.2) — only wired with `fleet.write`. */
  onAddFleet?: (entity: MissingFleetEntity) => void;
  /** «Dodaj» / «Wybierz rejestr» of a missing document (§19.9.3). */
  onAddDocument?: (item: CarrierMissingDocument) => void;
  /**
   * A «Do uzupełnienia» badge was clicked (§19.11.5): a field's badge passes
   * its key, the header badge `'first'`. The page closes the card and opens
   * the carrier form with `focusPendingField`. The badges are buttons only
   * with `carriers.write` AND this callback; otherwise static.
   */
  onFillPending?: FillPendingHandler;
  /**
   * The carrier's fleet lists — the host's `useCarrierFleet` (§19.11.2), the
   * same call its fleet dialog reads. With `onOpenFleet`, the header gets the
   * «Flota» strip; without either — no strip, the card as before.
   */
  fleet?: CarrierFleet;
  /** A strip button — the host opens the fleet dialog on that tab. */
  onOpenFleet?: (tab: CarrierFleetType) => void;
  /**
   * Where focus goes when the card opens (§19.11.4), read at open: a fleet
   * type — back from the fleet dialog, that strip button; `'pending'` — back
   * from a form a «Do uzupełnienia» badge opened, the header badge while it is
   * there; `null` / omitted — the default focus (braki first).
   */
  focusOnOpen?: CarrierCardFocus;
}

export function CarrierDetailModal({
  open,
  onOpenChange,
  carrier,
  onEdit,
  onAddFleet,
  onAddDocument,
  onFillPending,
  fleet,
  onOpenFleet,
  focusOnOpen = null,
}: Props) {
  const t = useTranslations('carriers');
  const tCommon = useTranslations('common');
  const tDetail = useTranslations('entityDetail');

  // §19.11.4 / §19.9.6 — focus once the card is open. A passive effect of this
  // wrapper runs after `DialogContent`'s own (a descendant) has focused the
  // first focusable; the rule may move it (`carrierCardFocusTarget`). The
  // request and the fleet are read at open, never dependencies.
  const stripRef = useRef<HTMLDivElement>(null);
  const leadRef = useRef<HTMLDivElement>(null);
  const pendingMarkRef = useRef<HTMLSpanElement>(null);
  const openFocus = useRef({ request: focusOnOpen, fleet });
  openFocus.current = { request: focusOnOpen, fleet };
  useEffect(() => {
    if (!open) return;
    const { request, fleet: openFleet } = openFocus.current;
    carrierCardFocusTarget({
      request,
      fleet: openFleet ?? null,
      strip: stripRef.current,
      lead: leadRef.current,
      active: document.activeElement,
      pending: pendingBadgeAfter(pendingMarkRef.current),
    })?.focus();
  }, [open]);

  // The approved company files behind «Dokumenty wymagane» — only with the
  // right to read them; without it the rows show «—».
  const canReadDocs = useCan('carrier_documents.read');
  // §19.9.5 — who gets the actions of the braki.
  const canWriteFleet = useCan('fleet.write');
  const canAddDocuments = useCan('carrier_documents.add');
  const canWriteCarrier = useCan('carriers.write');
  const docsQ = useCarrierAttachments(open && canReadDocs ? carrier?.id : null);
  const docs = canReadDocs ? (docsQ.data ?? null) : null;

  // The modal is only rendered with a target; bail defensively so the hooks
  // above still run unconditionally (rules-of-hooks safe).
  if (!carrier) return null;

  const f = (key: string) => t(`fields.${key}`);
  // §19.11.9 — «Do uzupełnienia» badges are buttons with `carriers.write`
  // and a host that opens the form; `undefined` → all static.
  const fill = pendingFillAction(canWriteCarrier, onFillPending);

  // ── Header badge row — onboarding chips + «Do uzupełnienia» (§6.3,
  //    §6.10). No active / inactive badge since docs/39 (§19.17.8): a
  //    carrier is either working or in the archive, never «Nieaktywny». ──
  const badges: ReactNode = (
    <>
      <OnboardingMissingBadge
        onboarding={carrier.onboarding}
        onSelect={fleetChipAction(canWriteFleet, onAddFleet)}
      />
      {/* The focus rule's marker of the badge below (`pendingBadgeAfter`) —
          `hidden` is `display: none`: no flex item, no gap, not read. */}
      <span ref={pendingMarkRef} hidden />
      {/* Own marks only (decision 12) — the fleet's are on the «Flota» strip. */}
      <PendingDataBadge
        entity="carrier"
        pendingFields={carrier.pendingFields}
        {...pendingHeaderBadgeProps(fill, 'carrier', carrier.pendingFields)}
      />
    </>
  );

  // ── «Flota» strip (§19.11.2) — pinned under the badges, only with a
  //    readable type; the wrapper is the focus rule's zone. ─────────────
  const strip: ReactNode =
    fleet && onOpenFleet && carrierFleetStripVisible(fleet) ? (
      <div ref={stripRef}>
        <CarrierFleetStrip carrier={carrier} fleet={fleet} onOpen={onOpenFleet} />
      </div>
    ) : undefined;

  // §19.10.1 — a marked field shows the badge instead of its placeholder;
  // §19.11.5 — with `fill`, a button to THIS field, named after its row.
  const marked = (key: CarrierPendableField, value: ReactNode): ReactNode =>
    carrier.pendingFields.includes(key) ? (
      <PendingDataBadge {...pendingFieldBadgeProps(fill, key, f(key))} />
    ) : (
      value
    );

  // ── «Brakujące dokumenty» — an action per row the viewer may take ──
  const heldDocumentRights: Partial<Record<Permission, boolean>> = {
    'carrier_documents.add': canAddDocuments,
    'carriers.write': canWriteCarrier,
  };
  const canSelectDocument = (item: CarrierMissingDocument) =>
    canActOnMissingDocument(item, (permission) => heldDocumentRights[permission] === true);

  // ── The §6.10 sections — shared with the archived card (§19.17.5) ───
  const sections: EntityDetailSection[] = carrierDetailSections(carrier, {
    t,
    tCommon,
    docs,
    marked,
  });

  // ── Footer meta line — created / updated timestamps (§6.6) ──────────
  const meta: ReactNode = (
    <>
      {tDetail('createdAt')} {formatDateTime(carrier.createdAt)}
      {' · '}
      {tDetail('updatedAt')} {formatDateTime(carrier.updatedAt)}
    </>
  );

  return (
    <EntityDetailModal
      open={open}
      onOpenChange={onOpenChange}
      title={carrier.name ?? carrier.login}
      subtitle={<span className="font-mono">{carrier.login}</span>}
      badges={badges}
      headerExtra={strip}
      lead={
        carrier.missingDocuments.length > 0 ? (
          <div ref={leadRef}>
            <MissingDocumentsNotice
              items={carrier.missingDocuments}
              onSelect={onAddDocument}
              canSelect={canSelectDocument}
            />
          </div>
        ) : undefined
      }
      sections={sections}
      meta={meta}
      onEdit={onEdit}
    />
  );
}
