// docs/14 §19.13.4 (docs/37 §5.2 decisions 7, 14 — 2026-11-20) — how the
// «Moja opieka» card and the sidebar counter read `attentionReasons`:
//   - `incompleteFleet` / `pendingData` BLOCK the carrier (no wyjazd at all):
//     the `TriangleAlert` marker, its `title` lists only these (BR9);
//   - `pendingFleet` does not — some records of the fleet carry marks, only
//     those cannot go: a calm chip «Braki we flocie» linking to the fleet tab
//     with the marks, no marker (BR8). Marker and chip may stand together;
//   - the sidebar counter counts a carrier with ANY reason (decision 14,
//     BR10) — one amber pill, no separate tally.
// An unknown reason (a newer api) counts as blocking: better a marker with a
// fallback label than a hidden warning.
// Pure, so the card's rules are unit-tested (vitest here has no React).

import type { CarrierAttentionReason, CarrierPendingFleet } from '@magguarantee/shared';

/** The non-blocking reason (docs/37 decision 7). */
export const NON_BLOCKING_REASON = 'pendingFleet' satisfies CarrierAttentionReason;

export interface OpiekunCarrierAttention {
  /** The reasons that block the carrier, in the api's order — the marker and its `title`. */
  blocking: CarrierAttentionReason[];
  /** «Braki we flocie» chip. */
  fleetChip: boolean;
}

export function opiekunCarrierAttention(
  reasons: readonly CarrierAttentionReason[] | null | undefined,
): OpiekunCarrierAttention {
  const list = reasons ?? [];
  return {
    blocking: list.filter((r) => r !== NON_BLOCKING_REASON),
    fleetChip: list.includes(NON_BLOCKING_REASON),
  };
}

/** The sidebar «Moja opieka» pill — carriers with any reason at all (BR10). */
export function opiekaAttentionCount(
  carriers: ReadonlyArray<{ attentionReasons?: readonly CarrierAttentionReason[] | null }>,
): number {
  return carriers.filter((c) => (c.attentionReasons?.length ?? 0) > 0).length;
}

// ─── `?tab=pending` on the opiekun's carrier page ────────────────────────────

/** The `?tab=` value the chip links to; the page resolves it to a real tab. */
export const PENDING_TAB_PARAM = 'pending';

export type PendingFleetTab = 'vehicles' | 'trailers' | 'drivers';

/** Ciągniki → Naczepy → Kierowcy (§19.13.4). */
const PENDING_TAB_ORDER: readonly PendingFleetTab[] = ['vehicles', 'trailers', 'drivers'];

/**
 * The first fleet tab with marked records (`CarrierDto.pendingFleet`), in the
 * order Ciągniki → Naczepy → Kierowcy; `vehicles` when none has any (or the
 * carrier DTO has not arrived — the page then switches once, when it does).
 */
export function pendingFleetTab(
  pendingFleet: Pick<CarrierPendingFleet, PendingFleetTab> | null | undefined,
): PendingFleetTab {
  if (!pendingFleet) return 'vehicles';
  return PENDING_TAB_ORDER.find((tab) => pendingFleet[tab] > 0) ?? 'vehicles';
}

/** The chip's target: the carrier's opiekun page, on the fleet tab with marks. */
export function pendingFleetHref(login: string): string {
  return `/employee/opieka/carriers/${encodeURIComponent(login)}?tab=${PENDING_TAB_PARAM}`;
}
