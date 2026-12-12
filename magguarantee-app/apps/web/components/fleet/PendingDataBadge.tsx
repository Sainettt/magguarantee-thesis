'use client';

// «Do uzupełnienia» (docs/14 §19.10.1, docs/36 §2) — a field / record holds an
// import placeholder (`pendingFields`). The recipe of <MissingDocumentsChip>
// on the `warning` surface, with `PencilLine` to tell it from «Brak
// dokumentów» (`FileWarning`) and the fleet chips. Staff only: the api hands
// the carrier `[]`, so no role check is needed here.
//
// Two faces by content:
//   - ROW badge (`entity` + `pendingFields`, and for a carrier `pendingFleet`) —
//     renders only when there is something to complete; the field labels (and
//     the fleet counts) ride in `title` (+ `aria-label` on the static badge);
//   - BARE badge (neither given) — in place of a field's value in a detail
//     modal, or after a form label (`id` → the control's `aria-describedby`).
//     No `title`: the field label is right next to it.
//
// Two faces by behaviour (§19.11.8):
//   - no `onSelect` — the static <Badge>, exactly as before 2026-11-19;
//   - `onSelect` (the host can open the edit form / the fleet and the viewer
//     has the right — the HOST decides, §19.11.9) — a <button> with the same
//     pill + the chip-button recipe of §19.9.4 and a trailing «›». Its
//     accessible name starts with the visible text and names the action
//     (`fieldLabel` for the bare face, `action="openFleet"` for the carrier
//     row with fleet marks only). It stops row activation itself
//     (§19.11.6 A), so it can sit in a `DataTable` row as is; pass
//     `context="tableRow"` there for the in-row hit area.
//
// Third face (docs/14 §19.12.3, D6) — `preview`: a create form in the
// data-fill mode marks an EMPTY optional field / file slot that the save will
// turn into «Do uzupełnienia». Same pill and text, dashed border, no fill,
// `title` «Puste — po zapisie…» and a screen-reader tail «(po zapisie)».
// Always static: `preview` ignores `onSelect` (and the row props).

import { ChevronRight, PencilLine } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { PendingEntity } from '@magguarantee/shared';

import { Badge, badgeSurfaceClassName } from '@/components/ui/Badge';
import { cn } from '@/lib/utils';

import {
  PENDING_BADGE_BUTTON_CLASS,
  PENDING_BADGE_CONTEXT_CLASS,
  PENDING_PREVIEW_CLASS,
  pendingBadgeButtonHandlers,
  pendingBadgeText,
  pendingPreviewTexts,
  type PendingBadgeAction,
  type PendingBadgeContext,
} from './pendingDataBadgeModel';
import type { PendingFleetCounts } from './pendingDataLabels';

interface Props {
  id?: string;
  className?: string;
  /** Row badge — whose fields `pendingFields` are. */
  entity?: PendingEntity;
  pendingFields?: readonly string[] | null;
  /** Carrier row — its fleet records with marks (`CarrierDto.pendingFleet`). */
  pendingFleet?: PendingFleetCounts | null;
  /** Makes the badge a button (§19.11.8). Omitted → the static badge. */
  onSelect?: () => void;
  /**
   * Bare button — the (translated) label of the field it jumps to, for the
   * name «Do uzupełnienia — uzupełnij: {field}». Ignored by the row face.
   */
  fieldLabel?: string;
  /** What the button opens: `fill` (default) the form, `openFleet` the fleet dialog. */
  action?: PendingBadgeAction;
  /** Button sizing: `card` (default; cards, fleet dialog) or `tableRow` (`DataTable` row). */
  context?: PendingBadgeContext;
  /**
   * The create form's «will be marked after saving» face (§19.12.3) — a bare,
   * static badge; every other prop but `id` / `className` is ignored.
   */
  preview?: boolean;
}

const PILL = 'gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] uppercase tracking-wide';

export function PendingDataBadge({
  id,
  className,
  entity,
  pendingFields,
  pendingFleet,
  onSelect,
  fieldLabel,
  action = 'fill',
  context = 'card',
  preview = false,
}: Props) {
  const t = useTranslations();

  if (preview) {
    const texts = pendingPreviewTexts(t);
    return (
      <span
        id={id}
        title={texts.title}
        className={cn(
          // The <Badge> base, then the pill, then the dashed preview surface.
          'inline-flex items-center rounded-md font-bold',
          PILL,
          PENDING_PREVIEW_CLASS,
          className,
        )}
      >
        <PencilLine size={11} aria-hidden />
        {t('pendingData.badge')}
        <span className="sr-only"> {texts.srText}</span>
      </span>
    );
  }

  const text = pendingBadgeText(t, {
    entity,
    pendingFields,
    pendingFleet,
    interactive: onSelect !== undefined,
    fieldLabel,
    action,
  });
  if (!text) return null;

  if (onSelect) {
    return (
      <button
        id={id}
        type="button"
        title={text.title}
        aria-label={text.ariaLabel}
        {...pendingBadgeButtonHandlers(onSelect)}
        className={cn(
          // The <Badge> base the static face gets, then the same pill.
          'inline-flex items-center font-bold',
          badgeSurfaceClassName('warning'),
          PILL,
          PENDING_BADGE_BUTTON_CLASS,
          PENDING_BADGE_CONTEXT_CLASS[context],
          className,
        )}
      >
        <PencilLine size={11} aria-hidden />
        {t('pendingData.badge')}
        <ChevronRight size={12} aria-hidden />
      </button>
    );
  }

  return (
    <Badge
      id={id}
      variant="warning"
      title={text.title}
      aria-label={text.ariaLabel}
      className={cn(PILL, className)}
    >
      <PencilLine size={11} aria-hidden />
      {t('pendingData.badge')}
    </Badge>
  );
}
