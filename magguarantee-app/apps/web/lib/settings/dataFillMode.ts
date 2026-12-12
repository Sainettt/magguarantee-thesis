// «Tryb uzupełniania danych» in the web — the pure part of the one hook
// (docs/14 §19.12.1) and of the staff banner's «hide for this session»
// (§19.12.2, D4). Framework-free (`dataFillMode.test.ts`).
//
//   - `dataFillModeView` — what the forms and the banner act on: the api's
//     `{ active, until }` with the lazy auto-off applied ON TOP (docs/37 §4.1 —
//     no event at midnight, so a tab left open past `until` must stop on its
//     own). Unknown (loading, no right) or failed → OFF: no banner, strict
//     forms (D8). The Warsaw business day comes from shared
//     (`businessTodayIso`, the api's own helper) — no date arithmetic here.
//   - `bannerDismissToken` / `isBannerDismissed` — the session-storage token
//     of the banner's «×»: the `until` it was hidden for (`'none'` without a
//     date). A different date shows the banner again; the mode switched off
//     drops the token, so switching it on again shows it.

import { isDataFillModeActive, type DataFillModeStatusDto } from '@magguarantee/shared';

/** What every consumer reads (§19.12.1). */
export interface DataFillModeView {
  /** The mode is in force today — the forms relax, the banner shows. */
  active: boolean;
  /** The inclusive end day while active, `null` otherwise (or open-ended). */
  until: string | null;
}

export const DATA_FILL_MODE_OFF: DataFillModeView = Object.freeze({ active: false, until: null });

/**
 * The view of the last answer of `GET /data-fill-mode`: off while there is no
 * answer, when the last read failed (D8 — a stale «on» is not trusted), and
 * when Warsaw's `todayIso` is past `until` (the lazy auto-off).
 */
export function dataFillModeView(
  status: DataFillModeStatusDto | undefined,
  failed: boolean,
  todayIso: string,
): DataFillModeView {
  if (!status || failed || !status.active) return DATA_FILL_MODE_OFF;
  if (!isDataFillModeActive({ enabled: true, until: status.until }, todayIso)) {
    return DATA_FILL_MODE_OFF;
  }
  return { active: true, until: status.until };
}

// ─── The banner's «×» (§19.12.2, D4) ─────────────────────

/** `sessionStorage` key of the hidden banner — a new tab is a new session. */
export const DATA_FILL_MODE_BANNER_STORAGE_KEY = 'magguarantee.dataFillModeBanner';

/** The value stored when the banner is hidden: the date it was hidden for. */
export function bannerDismissToken(until: string | null): string {
  return until ?? 'none';
}

/** Hidden while the stored token is the CURRENT date's — a new date shows it again. */
export function isBannerDismissed(stored: string | null, until: string | null): boolean {
  return stored !== null && stored === bannerDismissToken(until);
}
