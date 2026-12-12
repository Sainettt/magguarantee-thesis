// «Przewoźnik nie jeździł N dni (…)» + «Wstaw korektę N × 24 h» — the hint
// under the verifier's `hoursAdjusted` input in ClaimModal (docs/14 §20.8,
// docs/31 §3 p. 14 / §5.6, stage 8b). A HINT and a PREFILL, never money:
// nothing here feeds km-calc / `settleClaim`; the verifier still saves the
// correction through the existing «Zapisz weryfikację».
//
// Source — `boardIdleDays` (`ClaimBoardIdleDaysSchema`), staff-only: the api
// sends it to `claims.verify` holders (admin / pracownik) and never to a
// carrier, so an absent key simply hides the hint. Mirrors how the modal
// already sources its board figures:
//  - fact block EDITABLE (the `hoursAdjusted` input is live) → the MAIN live
//    preview's `boardIdleDays` — the period being edited right now, like
//    `boardSumKm` (`boardSumHint.ts`). No fallback to the claim while the
//    preview is missing: the claim's figure is for the SAVED period;
//  - otherwise (view, or the static block of a pracownik at
//    OCZEKUJE_NA_AUTORYZACJE) → the claim detail's `boardIdleDays` (the SAVED
//    period), like `boardSettlement`.
//
// Hidden: a DECIDED wniosek (ZAAKCEPTOWANO / ODRZUCONO, or REKLAMACJA — a
// dispute of a decision): from there on it is history, not a hint
// (docs/14 §20.8 «Скрыто»); the key absent / `null`; `count === 0`.
//
// The prefill is the api's `suggestedHours` (= weekdayCount × 24) and the
// button's N is the api's `weekdayCount` — web does NOT recount weekdays from
// `dates` (stage 8a decision; deviation from docs/14 §20.8, noted there).
// `dates` feed only the labels and the Saturday line.
//
// Pure, framework-free, unit-tested (`idleDaysHint.test.ts`).

import type {
  ClaimBoardIdleDays,
  ClaimDto,
  ClaimStatus,
  PreviewClaimResponse,
} from '@magguarantee/shared';

import { formatDayMonth, weekdayIndexMonFirst } from '@/lib/format/week';

/** At most this many dates are listed in line 1; the rest collapse to «+n». */
export const IDLE_HINT_MAX_DATES = 5;

/** The `select` keys of `idleHint.date` — index = `weekdayIndexMonFirst`. */
export const IDLE_WEEKDAY_KEYS = [
  'mon',
  'tue',
  'wed',
  'thu',
  'fri',
  'sat',
  'sun',
] as const;
export type IdleWeekdayKey = (typeof IDLE_WEEKDAY_KEYS)[number];

const SATURDAY_INDEX = 5;

/**
 * The wniosek already carries a decision — a REKLAMACJA disputes one, so it
 * counts too. `OCZEKUJE_NA_AUTORYZACJE` is verified but NOT decided yet.
 */
export function isClaimDecided(status: ClaimStatus): boolean {
  return (
    status === 'ZAAKCEPTOWANO' ||
    status === 'ODRZUCONO' ||
    status === 'REKLAMACJA'
  );
}

/**
 * The idle days to show, or `undefined` to hide the hint (see the header for
 * the source per mode and the hiding rules).
 */
export function selectIdleDays(input: {
  status: ClaimStatus;
  /** `ClaimPermissions.factsEditable` — the `hoursAdjusted` input is live. */
  factsEditable: boolean;
  preview: Pick<PreviewClaimResponse, 'boardIdleDays'> | null | undefined;
  claim: Pick<ClaimDto, 'boardIdleDays'>;
}): ClaimBoardIdleDays | undefined {
  if (isClaimDecided(input.status)) return undefined;
  const idle = input.factsEditable
    ? input.preview?.boardIdleDays
    : input.claim.boardIdleDays;
  if (!idle || idle.count <= 0 || idle.dates.length === 0) return undefined;
  return idle;
}

export interface IdleDay {
  /** `YYYY-MM-DD`. */
  iso: string;
  weekday: IdleWeekdayKey;
  /** «DD.MM». */
  dayMonth: string;
}

function toIdleDay(iso: string): IdleDay {
  return {
    iso,
    weekday: IDLE_WEEKDAY_KEYS[weekdayIndexMonFirst(iso)] ?? 'sun',
    dayMonth: formatDayMonth(iso),
  };
}

/**
 * Line 1's date list — ascending, the first `max` days, plus how many more
 * collapse into «+n» (0 = none).
 */
export function idleDateList(
  dates: readonly string[],
  max: number = IDLE_HINT_MAX_DATES,
): { shown: IdleDay[]; more: number } {
  const sorted = [...dates].sort();
  const shown = sorted.slice(0, Math.max(0, max)).map(toIdleDay);
  return { shown, more: sorted.length - shown.length };
}

/**
 * The Saturdays among the idle days («DD.MM», ascending) — line 3 renders only
 * when this is non-empty. A credited Saturday is in `count` / `dates` but NOT
 * in `suggestedHours`: the verifier decides it himself (docs/31 §3).
 */
export function idleSaturdays(dates: readonly string[]): string[] {
  return [...dates]
    .sort()
    .filter((iso) => weekdayIndexMonFirst(iso) === SATURDAY_INDEX)
    .map(formatDayMonth);
}

/**
 * A `t` bound to `employee.claims.modal.unified.idleHint` — the loose shape
 * keeps this module framework-free (the component passes next-intl's `t`, the
 * test a `createTranslator` over the real bundles).
 */
export type IdleHintTranslate = (
  key: string,
  values?: Record<string, string | number>,
) => string;

/** «a, b, c» + «, +n» when `more > 0`. */
function joinWithMore(
  labels: readonly string[],
  more: number,
  t: IdleHintTranslate,
): string {
  const parts = more > 0 ? [...labels, t('more', { n: more })] : [...labels];
  return parts.join(', ');
}

/**
 * The three text lines of the note:
 *  1. `title`    — «Przewoźnik nie jeździł 3 dni (pn 02.11, wt 03.11, sb 07.11)»,
 *                  at most 5 dates, then «+n»;
 *  2. `source`   — «według tablicy km — dni gwarancyjne ze stanem „nie jeździ”»;
 *  3. `saturday` — only when a Saturday is among the dates, else `null`
 *                  (same 5 + «+n» cap; plural for several Saturdays).
 */
export function idleHintText(
  idle: Pick<ClaimBoardIdleDays, 'count' | 'dates'>,
  t: IdleHintTranslate,
): { title: string; source: string; saturday: string | null } {
  const { shown, more } = idleDateList(idle.dates);
  const dates = joinWithMore(
    shown.map((d) => t('date', { weekday: d.weekday, date: d.dayMonth })),
    more,
    t,
  );
  const saturdays = idleSaturdays(idle.dates);
  const satShown = saturdays.slice(0, IDLE_HINT_MAX_DATES);
  return {
    title: t('title', { count: idle.count, dates }),
    source: t('source'),
    saturday:
      saturdays.length > 0
        ? t('saturday', {
            count: saturdays.length,
            dates: joinWithMore(satShown, saturdays.length - satShown.length, t),
          })
        : null,
  };
}

/** What the hint's action area renders. */
export type IdleApplyState =
  /** No button: not editable here, or no weekday to suggest (Saturdays only). */
  | { kind: 'none' }
  /**
   * «Wstaw korektę {weekdays} × 24 h» → sets the field to `hours`.
   * `replaces` — the current non-empty value it would overwrite («Zastąpi
   * bieżącą wartość {h} h.»), `null` when the field is empty / 0.
   */
  | { kind: 'apply'; weekdays: number; hours: number; replaces: number | null }
  /**
   * The field already equals the suggestion — disabled «Korekta wstawiona».
   * `unsaved` — the value is not saved yet (RHF dirty), so «Zapisz
   * weryfikację, aby zastosować.» renders under it.
   */
  | { kind: 'applied'; unsaved: boolean };

export function idleApplyState(
  idle: Pick<ClaimBoardIdleDays, 'weekdayCount' | 'suggestedHours'>,
  field: {
    /** `ClaimPermissions.factsEditable` — the button lives in edit only. */
    editable: boolean;
    /** The current `hoursAdjusted` form value. */
    current: number | undefined;
    /** RHF `dirtyFields.hoursAdjusted`. */
    dirty: boolean;
  },
): IdleApplyState {
  if (!field.editable || idle.weekdayCount <= 0 || idle.suggestedHours <= 0) {
    return { kind: 'none' };
  }
  const current =
    typeof field.current === 'number' && Number.isFinite(field.current)
      ? field.current
      : undefined;
  if (current === idle.suggestedHours) {
    return { kind: 'applied', unsaved: field.dirty };
  }
  return {
    kind: 'apply',
    weekdays: idle.weekdayCount,
    hours: idle.suggestedHours,
    replaces: current !== undefined && current > 0 ? current : null,
  };
}
