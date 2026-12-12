// The framework-free part of <PendingDataBadge> and <PendingCount> (docs/14
// §19.10.1, §19.11.2, §19.11.8): which text a badge carries in `title` and as
// its accessible name, the hit-area recipe of the button face per context, and
// the button's event handlers. React-free (the component passes next-intl's
// `t`, the test a `createTranslator` over the real bundles), so
// `pendingDataBadgeModel.test.ts` runs in node without a DOM.

import type { PendingEntity } from '@magguarantee/shared';

import { stopRowActivation, type RowActivationEvent } from '@/components/ui/rowActivation';

import {
  pendingFieldLabelKeys,
  pendingFleetTotal,
  type PendingFleetCounts,
} from './pendingDataLabels';

/** A root-bound `t` — next-intl's in the component, `createTranslator` in tests. */
export type PendingTranslate = (
  key: string,
  values?: Record<string, string | number>,
) => string;

/**
 * What the button face does (§19.11.8 «Доступное имя»):
 *   - `fill` — opens the edit form (bare: at that field, row: at the first one);
 *   - `openFleet` — the carrier row, case 2 of §19.11.5: opens the fleet dialog.
 */
export type PendingBadgeAction = 'fill' | 'openFleet';

/**
 * Where the button face sits (§19.11.8):
 *   - `card` — detail cards and the fleet dialog: `h-7`, 44 px on mobile;
 *   - `tableRow` — inside an activatable `DataTable` `<tr>`: the 20 px pill
 *     keeps the row height, an invisible extension makes the target ≥ 44 px.
 */
export type PendingBadgeContext = 'card' | 'tableRow';

export interface PendingBadgeTextInput {
  /** Row face — whose fields `pendingFields` are. */
  entity?: PendingEntity;
  pendingFields?: readonly string[] | null;
  /** Carrier row — its fleet records with marks. */
  pendingFleet?: PendingFleetCounts | null;
  /** The button face (`onSelect` given) — its accessible name names the action. */
  interactive?: boolean;
  /** Bare button face — the label of the field the click jumps to. */
  fieldLabel?: string;
  action?: PendingBadgeAction;
}

export interface PendingBadgeText {
  /** Mouse tooltip — row face only, the same on both faces. */
  title: string | undefined;
  /** `aria-label`; `undefined` → the visible text names the element. */
  ariaLabel: string | undefined;
}

/** A row face is one that knows its entity or its fleet (the bare one neither). */
export function isPendingRowBadge(input: Pick<PendingBadgeTextInput, 'entity' | 'pendingFleet'>): boolean {
  return input.entity !== undefined || input.pendingFleet !== undefined;
}

function fleetText(t: PendingTranslate, fleet: PendingFleetCounts | null | undefined): string {
  return t('pendingData.fleetTitle', {
    vehicles: fleet?.vehicles ?? 0,
    trailers: fleet?.trailers ?? 0,
    drivers: fleet?.drivers ?? 0,
  });
}

/**
 * The badge's texts, or `null` when a ROW badge has nothing to complete (no
 * catalogued marks and no fleet records with marks) and must not render.
 *
 * Static face (§19.10.1, unchanged): row — `title` = `aria-label` =
 * «Do uzupełnienia: {list}» (+ « · Flota: …»); bare — neither.
 * Button face (§19.11.8) — the same `title`; the accessible name starts with
 * the visible text and names the action: bare `fillFieldAria`, row
 * `fillRowAria`, `openFleet` `openFleetAria`.
 */
export function pendingBadgeText(
  t: PendingTranslate,
  input: PendingBadgeTextInput,
): PendingBadgeText | null {
  const isRow = isPendingRowBadge(input);
  const { pendingFleet } = input;

  let title: string | undefined;
  let labels: string[] = [];
  if (isRow) {
    labels = input.entity ? pendingFieldLabelKeys(input.entity, input.pendingFields).map((k) => t(k)) : [];
    const fleet = pendingFleetTotal(pendingFleet);
    if (labels.length === 0 && fleet === 0) return null;
    const parts: string[] = [
      labels.length > 0
        ? t('pendingData.badgeTitle', { list: labels.join(', ') })
        : t('pendingData.badge'),
    ];
    if (pendingFleet && fleet > 0) parts.push(fleetText(t, pendingFleet));
    title = parts.join(' · ');
  }

  if (!input.interactive) return { title, ariaLabel: title };

  if (input.action === 'openFleet') {
    return { title, ariaLabel: t('pendingData.openFleetAria', { fleet: fleetText(t, pendingFleet) }) };
  }
  if (isRow) {
    // Fleet marks only (a host that still chose `fill`) — name what there is.
    const list = labels.length > 0 ? labels.join(', ') : fleetText(t, pendingFleet);
    return { title, ariaLabel: t('pendingData.fillRowAria', { list }) };
  }
  return {
    title,
    ariaLabel:
      input.fieldLabel !== undefined && input.fieldLabel !== ''
        ? t('pendingData.fillFieldAria', { field: input.fieldLabel })
        : undefined,
  };
}

/**
 * The button face on top of the static pill recipe: the chip-button recipe of
 * §19.9.4 (hover / focus ring), with the `dark:hover` step of the shipped
 * `<OnboardingMissingBadge>` chip so the two buttons that share a card header
 * hover alike.
 */
export const PENDING_BADGE_BUTTON_CLASS =
  'cursor-pointer transition-colors hover:bg-warning/20 dark:hover:bg-warning/25 ' +
  'focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-brand/25';

/** Size / hit area of the button face per context (§19.11.6 A, §19.11.8). */
export const PENDING_BADGE_CONTEXT_CLASS: Record<PendingBadgeContext, string> = {
  card: 'h-7 max-sm:min-h-11',
  tableRow: "relative h-auto after:absolute after:-inset-x-1 after:-inset-y-3 after:content-['']",
};

/**
 * `onClick` / `onKeyDown` of the button face. Both stop row activation
 * (§19.11.6 A) so a host inside a `DataTable` row needs nothing extra; the
 * keyboard handler does NOT call `onSelect` — the browser turns Enter / Space
 * on a `<button>` into the `click` that does.
 */
export function pendingBadgeButtonHandlers(onSelect: () => void): {
  onClick: (e: RowActivationEvent) => void;
  onKeyDown: (e: RowActivationEvent) => void;
} {
  return {
    onClick: (e) => {
      stopRowActivation(e);
      onSelect();
    },
    onKeyDown: stopRowActivation,
  };
}

/** `aria-label` of the fleet marker <PendingCount>, or `null` → render nothing. */
export function pendingCountLabel(t: PendingTranslate, count: number): string | null {
  if (!(count > 0)) return null;
  return t('pendingData.tabCount', { count });
}

// ─── The preview face (docs/14 §19.12.3, D6) ─────────────

/**
 * The PREVIEW badge of a create form in the data-fill mode: the same pill, a
 * dashed border and no fill — «will be marked», where the filled one says
 * «is marked». Contrast is carried by the text (`text-warning-dark` ≈ 5.2:1
 * on `bg-card`, `dark:text-warning` ≈ 6:1); the dashes are decoration.
 */
export const PENDING_PREVIEW_CLASS =
  'border border-dashed border-warning/60 bg-transparent text-warning-dark dark:text-warning';

/** `title` and the screen-reader tail «(po zapisie)» of the preview face. */
export function pendingPreviewTexts(t: PendingTranslate): { title: string; srText: string } {
  return { title: t('pendingData.previewTitle'), srText: t('pendingData.previewSr') };
}
