'use client';

// <KmCell> — the three-state cell at the heart of the weekly km-grid
// (docs/14-design-system.md §7.7.1, §7.7.4). Exactly three presentational
// states:
//   • drove — km value + leading text-success Check, faint `bg-success/10`.
//     `drove 0` (on a trip without a load, docs/31 §5.1) keeps the Check but
//     drops the green wash — nothing was driven (§20.7.1, every board).
//   • idle  — muted «nie jeździ» pill on `bg-input`, no number.
//   • empty — faint centered `—` on `bg-card`, NO tint (unchecked ≠ error).
//
// docs/34 (2026-11-09, §23.3): a PAST Sunday without a row is drawn as the
// computed `idleDefault` look «nie jeździ (domyślnie)» — no fill (`bg-card`),
// a dashed italic chip — set apart from the recorded `idle` (filled
// `bg-input`) by shape, not colour. It is a LOOK, not a state: the cell stays
// `state = null`. Km are fractional (`632,7`, §23.1). The grid composes the
// rest of the native `title` (`title` prop): the «domyślnie» text and, on
// internal boards, the record-source line (§23.4).
//
// Modifiers on top of a state (never a 4th state):
//   • lock (§7.7.1a) — edit board, today + future days: inert chrome.
//   • «poniżej progu» (§20.7.1, docs/31 §5.2) — internal boards only (the grid
//     passes `low`): `bg-warning/10` + `TrendingDown` instead of the green
//     wash + Check, and a top-left explanation glyph (explained / missing).
//
// Modes:
//   • view — inert; a «poniżej progu» day becomes a button that opens
//     <KmExplainDialog> (`onOpenExplain`) — edit or read, the dialog decides.
//   • edit — the cell is a single focusable button (board only). Click /
//     Enter / Space opens the <KmCellEditorDialog> (§7.7.4 REWORK #4). There
//     is NO inline editor and NO cell-to-cell keyboard chaining.
//
// No new tokens: tints are `bg-{success,warning}/10` opacity variants; the
// focus ring is the brand ring; soft surfaces are `bg-input` only.

import {
  Check,
  Lock,
  MessageSquareDashed,
  MessageSquareText,
  ParkingSquare,
  StickyNote,
  TrendingDown,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { VehicleKmCellDto } from '@magguarantee/shared';

import { formatKm } from '@/lib/format/numbers';
import { joinTitle } from '@/lib/km/dailyKm';
import { cn } from '@/lib/utils';

/** §20.7.1 — the «poniżej progu» modifier, resolved by the grid. */
export interface KmCellLow {
  /** Hover text: threshold + explanation state, and the explanation itself. */
  title: string;
}

interface KmCellProps {
  cell: VehicleKmCellDto;
  mode: 'view' | 'edit';
  /** Weekend (Sat/Sun) — faint `bg-input` tint to separate the work week.
   *  Today's brand accent lives on the column header (§7.7.3), not the cell. */
  isWeekend?: boolean;
  /**
   * §7.7.1a — time-gated lock modifier (edit board only). `true` when the cell's
   * day is today or a future day; the cell renders as inert non-button chrome
   * (dimmed value, corner `<Lock>`, `cursor-not-allowed`, not focusable).
   * Always `false` in `mode="view"` (read-only cells are already inert).
   */
  isLocked?: boolean;
  /**
   * §20.7.1 — set by the grid ONLY on internal boards (`lowKmMarks`) for a day
   * the api marked `lowKm`. Absent ⇒ the plain three-state visuals (the
   * carrier's board never passes it — the blame classification is internal).
   */
  low?: KmCellLow | null;
  /**
   * §23.3 — a past Sunday without a row (`isIdleDefaultCell`, computed by the
   * caller with the Warsaw «today»): the dashed «nie jeździ» chip on `bg-card`.
   */
  idleDefault?: boolean;
  /**
   * Further `title` lines after the low-km text: the «domyślnie» explanation
   * and/or the record-source line (§23.3, §23.4). Composed by the caller.
   */
  title?: string;
  /** a11y label for the cell, e.g. «WGM1234, Pn 09.06: Jechał». */
  ariaLabel: string;
  /** a11y label for a §7.7.1a locked cell (state + locked suffix). */
  lockedAriaLabel?: string;
  /** Open the modal editor for this cell (edit mode only). */
  onOpenEditor?: (cell: VehicleKmCellDto) => void;
  /** View mode — a `low` cell opens <KmExplainDialog> for this day. */
  onOpenExplain?: (cell: VehicleKmCellDto) => void;
  /**
   * Corner of the explanation glyph. Default `left` (the lock owns the right
   * corner on the board); the monthly calendar passes `right` because its
   * day-of-month number sits top-left and view cells are never locked.
   */
  explanationGlyphCorner?: 'left' | 'right';
}

/**
 * Read-only cell body — the three locked visuals (§7.7.1). Shared by both modes.
 * `lockedEmpty` swaps the faint `—` for nothing (§7.7.1a: the corner `<Lock>`
 * glyph is then the only mark on a locked-and-blank future cell). `low` swaps
 * the Check for `TrendingDown` — the shape carries the meaning, not the colour.
 */
function CellDisplay({
  cell,
  low = false,
  lockedEmpty = false,
  idleDefault = false,
}: {
  cell: VehicleKmCellDto;
  low?: boolean;
  lockedEmpty?: boolean;
  idleDefault?: boolean;
}) {
  const t = useTranslations('weryfikator.km.cell');
  if (cell.state === 'drove') {
    return (
      <span className="inline-flex items-center justify-center gap-1 whitespace-nowrap">
        {low ? (
          <TrendingDown
            size={12}
            className="text-warning-dark dark:text-warning"
            aria-hidden="true"
          />
        ) : (
          <Check size={12} className="text-success" aria-hidden="true" />
        )}
        <span className="font-mono font-semibold tabular-nums text-text">
          {formatKm(cell.km ?? 0)}
        </span>
      </span>
    );
  }
  // §23.3 — the computed «nie jeździ (domyślnie)»: the dashed outline + italic
  // say «assumed, not recorded» (the dropzone's dashed vocabulary); the word
  // «domyślnie» lives in the title / aria / editor, not in the 68 px cell.
  if (cell.state == null && idleDefault) {
    return (
      <span className="inline-flex items-center gap-1 rounded border border-dashed border-text-sub/40 px-1 text-xs italic text-text-sub">
        <ParkingSquare size={12} aria-hidden="true" />
        {t('idleDefault')}
      </span>
    );
  }
  if (cell.state === 'idle') {
    return (
      <span className="inline-flex items-center gap-1 text-xs text-text-sub">
        <ParkingSquare size={12} aria-hidden="true" />
        {t('idle')}
      </span>
    );
  }
  // §7.7.1a — on a locked `empty` cell the corner <Lock> glyph IS the only mark;
  // drop the faint `—` so a blank future cell reads as "locked, nothing to
  // enter" rather than "to-do".
  if (lockedEmpty) return null;
  return (
    <span className="text-text-sub/60" aria-hidden="true">
      —
    </span>
  );
}

/**
 * §20.7.1 — top-left corner (the lock sits top-right, they never collide):
 * explained → `MessageSquareText`, missing → `MessageSquareDashed` in warning.
 * Decorative: the state is in the cell's `aria-label` and `title`.
 */
function ExplanationGlyph({
  explained,
  corner,
}: {
  explained: boolean;
  corner: 'left' | 'right';
}) {
  const Icon = explained ? MessageSquareText : MessageSquareDashed;
  return (
    <Icon
      size={10}
      aria-hidden="true"
      className={cn(
        'pointer-events-none absolute top-1',
        corner === 'left' ? 'left-1' : 'right-1',
        explained ? 'text-text-sub' : 'text-warning-dark dark:text-warning',
      )}
    />
  );
}

/** Cell surface by state + modifiers (§7.7.1, §20.7.1, §23.3). */
function cellSurface(
  cell: VehicleKmCellDto,
  low: boolean,
  isWeekend: boolean | undefined,
  idleDefault: boolean,
): string {
  const plain = isWeekend ? 'bg-input/50' : 'bg-card';
  if (cell.state === 'drove') {
    if (low) return 'bg-warning/10';
    // `drove 0` — nothing was driven, so no positive wash.
    return (cell.km ?? 0) > 0 ? 'bg-success/10' : plain;
  }
  if (cell.state === 'idle') return 'bg-input';
  // §23.3 — NO fill, not even the weekend wash: «no fill» is what sets the
  // assumed «nie jeździ» apart from the recorded, filled one.
  if (idleDefault) return 'bg-card';
  return plain;
}

export function KmCell({
  cell,
  mode,
  isWeekend,
  isLocked = false,
  low,
  idleDefault: idleDefaultProp = false,
  title: extraTitle,
  ariaLabel,
  lockedAriaLabel,
  onOpenEditor,
  onOpenExplain,
  explanationGlyphCorner = 'left',
}: KmCellProps) {
  const tCell = useTranslations('weryfikator.km.cell');

  const isLow = low != null && cell.state === 'drove';
  // A real row always wins over the Sunday default (defensive — the caller's
  // `isIdleDefaultCell` already checks it).
  const idleDefault = idleDefaultProp && cell.state == null;
  const surface = cellSurface(cell, isLow, isWeekend, idleDefault);
  const hasNotes = Boolean(cell.notes && cell.notes.trim());
  const glyph = isLow ? (
    <ExplanationGlyph
      explained={Boolean(cell.explanation)}
      corner={explanationGlyphCorner}
    />
  ) : null;
  const title = joinTitle([isLow ? low.title : null, extraTitle]);

  // ── Locked cell (§7.7.1a) — edit board only, today + future days ─────────
  // NON-button inert chrome: dimmed value, corner <Lock>, cursor-not-allowed,
  // NOT in the tab order, NO cell hover / brand ring. The lock sits UNDER any
  // state tint (`bg-input` base; a locked `drove` keeps its wash). Meaning is
  // carried by the glyph + cursor + aria, never colour alone.
  if (isLocked) {
    const lockedSurface =
      cell.state === 'drove' && (isLow || (cell.km ?? 0) > 0) ? surface : 'bg-input';
    return (
      <td className={cn('relative h-12 px-1.5 py-1 text-center align-middle', lockedSurface)}>
        <div
          aria-disabled="true"
          aria-label={lockedAriaLabel ?? ariaLabel}
          title={joinTitle([title, tCell('lockedHint')])}
          className="flex h-full w-full cursor-not-allowed items-center justify-center opacity-60"
        >
          <CellDisplay cell={cell} low={isLow} lockedEmpty={cell.state == null} />
          {hasNotes ? (
            <StickyNote
              size={10}
              className="ml-1 inline text-text-sub"
              aria-hidden="true"
            />
          ) : null}
        </div>
        {glyph}
        <Lock
          size={11}
          className="pointer-events-none absolute right-1 top-1 text-text-sub"
          aria-hidden="true"
        />
      </td>
    );
  }

  // ── View mode ───────────────────────────────────────────────────────────
  if (mode === 'view') {
    // §20.7.1 — a day below the threshold is a button into <KmExplainDialog>
    // (edit with `canExplain`, read without); every other view cell is inert.
    if (isLow && onOpenExplain) {
      return (
        <td className={cn('h-12 p-0 align-middle', surface)}>
          <button
            type="button"
            onClick={() => onOpenExplain(cell)}
            aria-label={ariaLabel}
            title={title}
            className={cn(
              'relative flex h-12 w-full items-center justify-center px-1.5 py-1 text-center',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand',
              'hover:bg-brand-50 dark:hover:bg-brand/10 transition-colors',
            )}
          >
            <CellDisplay cell={cell} low />
            {hasNotes ? (
              <StickyNote
                size={10}
                className="ml-1 inline text-text-sub"
                aria-hidden="true"
              />
            ) : null}
            {glyph}
          </button>
        </td>
      );
    }
    return (
      <td
        className={cn('relative h-12 px-1.5 py-1 text-center align-middle', surface)}
        aria-label={ariaLabel}
        title={title}
      >
        <CellDisplay cell={cell} low={isLow} idleDefault={idleDefault} />
        {hasNotes ? (
          <StickyNote
            size={10}
            className="ml-1 inline text-text-sub"
            aria-label={cell.notes ?? undefined}
          />
        ) : null}
        {glyph}
      </td>
    );
  }

  // ── Edit mode — a single focusable button that opens the modal editor ───
  // An `idleDefault` Sunday is a button too: it opens the editor like an empty
  // cell (§23.0 V5).
  return (
    <td className={cn('h-12 p-0 align-middle', surface)}>
      <button
        type="button"
        onClick={() => onOpenEditor?.(cell)}
        aria-label={ariaLabel}
        title={title}
        className={cn(
          'relative flex h-12 w-full items-center justify-center px-1.5 py-1 text-center',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand',
          'hover:bg-brand-50 dark:hover:bg-brand/10 transition-colors',
        )}
      >
        <CellDisplay cell={cell} low={isLow} idleDefault={idleDefault} />
        {hasNotes ? (
          <StickyNote
            size={10}
            className="ml-1 inline text-text-sub"
            aria-hidden="true"
          />
        ) : null}
        {glyph}
      </button>
    </td>
  );
}
