// Phase 4.3 — `<KpiCard>` per docs/14-design-system.md L720.
//
// Anatomy:
//   - Wrapper: `<Card className="p-4 flex flex-col gap-1">`.
//   - Label: `text-xs font-medium uppercase tracking-wider text-text-sub`.
//   - Value: `text-3xl font-bold text-text`.
//   - Optional icon-slot top-right (absolute).
//
// Colour variants per the DS doc — `bg-card` chrome, an accent dot top-right
// to surface the status tone (blue/green/red/orange/purple). We keep the
// neutral surface (no full tinted backgrounds) so a five-tile row reads as
// a coordinated set rather than a rainbow.
//
// `loading` state shows a `<Skeleton>` over the value; `empty` (value == 0)
// keeps the layout stable — the brief asks for an empty-state placeholder
// at the page level rather than per-card.
//
// docs/14 §15 — a tile may also be a DRILL-DOWN affordance. Two interactive
// modes, mutually exclusive, both keeping the exact same anatomy:
//   - `href`     → renders as a `<Link>` (navigate to the pre-filtered list),
//   - `onClick`  → renders as a `<button aria-pressed={selected}>` (toggle an
//                  in-page filter, for panels that have no separate list route).
// Without either it stays the inert `<div>` it has always been.
//
// docs/14 §15.1 (docs/31, 2026-11-04) — six optional props, anatomy top to
// bottom: label · value · `sub` · `meter` · `note` · `footerLink`. Without any
// of them the tile renders exactly as before.
//   - `sub`        — one muted line under the value («32 z 50 w trasie»);
//   - `meter`      — a thin ratio bar with an optional threshold mark;
//   - `note`       — the threshold line («próg 70 %» / «poniżej progu 70 %»);
//   - `alarm`      — «alarm at rest» (§20.5): danger border / wash / value /
//                    dot, and the icon slot becomes an `AlertTriangle` that
//                    blinks FINITELY (`animate-blink-alarm`, 5 × 1 s) and never
//                    under `prefers-reduced-motion`. The triangle mounts when
//                    the tile enters the alarm (a different element than the
//                    normal icon), so the blink restarts only on mount and on
//                    the normal → alarm transition — a background refetch that
//                    keeps the alarm re-renders the same element, no restart;
//   - `footerLink` — a secondary link («Wolne urządzenia: 6 →»). On an
//                    interactive tile it switches to the «stretched target»
//                    composition (§15.4): the main target is an absolutely
//                    positioned `<Link>` / `<button>` under the footer link, so
//                    no interactive element is nested in another;
//   - `replace`    — `href` mode only: `<Link replace>` for query-only links.
//
// docs/14 §27.7.1 (docs/42 stage 5) — optional `title`: the native tooltip of
// the whole tile (what the figure counts). Without it no attribute renders.

import { AlertTriangle, ArrowRight, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import Link from 'next/link';

import { Skeleton } from '@/components/ui/Skeleton';
import { cn } from '@/lib/utils';

export type KpiTone = 'blue' | 'green' | 'red' | 'orange' | 'purple' | 'neutral';

const TONE_ACCENT: Record<KpiTone, string> = {
  blue: 'bg-info',
  green: 'bg-success',
  red: 'bg-danger',
  orange: 'bg-warning',
  // Brand red for "purple" — the DS palette does not include purple per
  // the policy "no new tokens"; we map the spec colour onto the closest
  // existing accent.
  purple: 'bg-brand',
  neutral: 'bg-text-sub',
};

const TONE_ICON: Record<KpiTone, string> = {
  blue: 'text-info',
  green: 'text-success',
  red: 'text-danger',
  orange: 'text-warning',
  purple: 'text-brand',
  neutral: 'text-text-sub',
};

/** Base chrome — identical for the inert and the interactive tile. */
const SHELL =
  'relative flex flex-col gap-1 p-4 rounded-xl border border-border bg-card shadow-card';

/**
 * Interactive affordance — the same recipe `<OpiekunCarrierCard>` uses for its
 * clickable card, so a clickable tile and a clickable card feel like one family.
 */
const INTERACTIVE =
  'w-full text-left cursor-pointer transition-[background-color,border-color,box-shadow] duration-150 ' +
  'hover:border-brand/40 hover:bg-brand-50/30 dark:hover:bg-brand/5 ' +
  'focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-brand/40 focus-visible:border-brand/60';

/** Toggled-on state for the `onClick` (in-page filter) mode. */
const SELECTED = 'border-brand/60 bg-brand-50/40 dark:bg-brand/10';

/** «Alarm at rest» chrome (docs/14 §20.5) — overrides the tone, keeps the hover. */
const ALARM = 'border-danger/50 bg-danger-bg/40 dark:bg-danger/10';

/** The main target of a stretched-target tile (`footerLink` + `href` / `onClick`). */
const STRETCHED_TARGET =
  'absolute inset-0 rounded-xl cursor-pointer focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-brand/40';

/** Hover affordance of a stretched-target tile — on the wrapper, like `INTERACTIVE`. */
const STRETCHED_HOVER =
  'transition-[background-color,border-color,box-shadow] duration-150 ' +
  'hover:border-brand/40 hover:bg-brand-50/30 dark:hover:bg-brand/5 ' +
  'has-[:focus-visible]:border-brand/60';

/** `meter` — a ratio in 0..1 and an optional threshold mark (also 0..1). */
export interface KpiMeter {
  ratio: number;
  threshold?: number;
}

/** `footerLink` — the tile's secondary destination. */
export interface KpiFooterLink {
  href: string;
  label: string;
}

/** 0..1 → a CSS percentage, clamped (the only inline style the tile uses). */
function pct(value: number): string {
  const clamped = Math.min(1, Math.max(0, value));
  return `${Math.floor(clamped * 100)}%`;
}

export interface KpiCardProps {
  label: string;
  /** Pre-formatted value. Pass `'—'` for an explicitly-empty tile. */
  value: string | number;
  /**
   * The exact figure when `value` is a rounded display (docs/14 §23.0 V2 — the
   * «Σ KM» tile prints whole km): becomes the value's `title`, and screen
   * readers hear it INSTEAD of the rounded value.
   */
  valueExact?: string;
  /** Line under the value (§15.1) — `text-xs text-text-sub`, hidden while loading. */
  sub?: ReactNode;
  /** Ratio bar under `sub` (§15.1); hidden while loading. */
  meter?: KpiMeter;
  /** Threshold line under the meter (§15.1); danger-toned when `alarm`. */
  note?: ReactNode;
  /** «Alarm at rest» + the finite blinking triangle (§15.1, §20.5). */
  alarm?: boolean;
  /** Secondary link at the bottom of the tile (§15.1). */
  footerLink?: KpiFooterLink;
  /** `href` mode only — navigate with `<Link replace>` (query-only links, §15.2). */
  replace?: boolean;
  tone?: KpiTone;
  icon?: LucideIcon;
  loading?: boolean;
  /** Drill-down target — renders the tile as a `<Link>`. */
  href?: string;
  /**
   * In-page filter toggle — renders the tile as a `<button>`. Ignored when
   * `href` is set (a tile is either a link or a toggle, never both).
   */
  onClick?: () => void;
  /** `onClick` mode only — marks the tile as the currently applied filter. */
  selected?: boolean;
  /**
   * Accessible name for the interactive tile. Without it the tile is announced
   * as "label value", which reads fine but doesn't say what activating it does.
   */
  ariaLabel?: string;
  /**
   * Native `title` of the whole tile — what the figure counts (docs/14 §27.7.1,
   * the carrier money tiles). Default `undefined`: no attribute, as before.
   */
  title?: string;
}

export function KpiCard({
  label,
  value,
  valueExact,
  sub,
  meter,
  note,
  alarm = false,
  footerLink,
  replace,
  tone = 'neutral',
  icon: Icon,
  loading,
  href,
  onClick,
  selected,
  ariaLabel,
  title,
}: KpiCardProps) {
  const meterFill = alarm
    ? 'bg-danger'
    : tone === 'green'
      ? 'bg-success'
      : 'bg-text-sub/60';

  // The top-right reserved zone, measured from the content box (`p-4` = 16 px):
  // the dot (`right-4`, 8 px) ends 8 px in; the icon (`right-10`, 18 px) ends
  // 42 px in. `pr-8` only covers the dot — with an icon a one-line label ran
  // under it («PONIŻEJ PROGU»), so the label reserves `pr-12` (48 px) then.
  const body = (
    <>
      <span
        className={cn(
          'text-xs font-bold uppercase tracking-normal text-text-sub line-clamp-2 min-h-[2rem] leading-4',
          Icon || alarm ? 'pr-12' : 'pr-8',
        )}
      >
        {label}
      </span>
      {loading ? (
        <Skeleton className="h-9 w-24" />
      ) : (
        <span
          className={cn(
            'text-3xl font-bold text-text tabular-nums',
            alarm && 'text-danger-dark dark:text-danger',
          )}
          title={valueExact}
        >
          {valueExact ? (
            <>
              <span aria-hidden="true">{value}</span>
              <span className="sr-only">{valueExact}</span>
            </>
          ) : (
            value
          )}
        </span>
      )}
      {sub != null && !loading ? (
        <span className="line-clamp-2 text-xs tabular-nums text-text-sub">
          {sub}
        </span>
      ) : null}
      {meter && !loading ? (
        // Decorative — the value and `note` carry the meaning (§15.1).
        <span aria-hidden className="relative mt-1 block h-1.5 rounded-full bg-input">
          <span
            className={cn('absolute inset-y-0 left-0 rounded-full', meterFill)}
            style={{ width: pct(meter.ratio) }}
          />
          {meter.threshold != null ? (
            <span
              className="absolute -top-1 h-3.5 w-0.5 -translate-x-1/2 rounded-full bg-text/70"
              style={{ left: pct(meter.threshold) }}
            />
          ) : null}
        </span>
      ) : null}
      {note != null && !loading ? (
        <span
          className={cn(
            'text-xs tabular-nums text-text-sub',
            alarm && 'font-medium text-danger-dark dark:text-danger',
          )}
        >
          {note}
        </span>
      ) : null}
      {/* Top-right accent dot — small, decorative, signals the status tone
          without colouring the entire card. */}
      <span
        aria-hidden
        className={cn(
          'absolute right-4 top-4 inline-block h-2 w-2 rounded-full',
          alarm ? 'bg-danger' : TONE_ACCENT[tone],
        )}
      />
      {alarm ? (
        // §20.5 — the ONLY blinking element: finite, reduced-motion safe. A
        // separate element from the normal icon, so entering the alarm mounts
        // it and (re)starts the 5 s blink; staying in alarm does not.
        <AlertTriangle
          key="alarm"
          aria-hidden
          size={18}
          className="absolute right-10 top-4 text-danger animate-blink-alarm motion-reduce:animate-none"
        />
      ) : Icon ? (
        <Icon
          key="icon"
          aria-hidden
          size={18}
          className={cn(
            'absolute right-10 top-4',
            TONE_ICON[tone],
          )}
        />
      ) : null}
    </>
  );

  const footer = footerLink ? (
    <Link
      href={footerLink.href}
      className="relative z-10 mt-1 inline-flex w-fit items-center gap-1 rounded-sm text-xs font-medium text-brand hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
    >
      {footerLink.label}
      <ArrowRight size={12} aria-hidden />
    </Link>
  ) : null;

  // §15.1 / §15.4 — an interactive tile WITH a footer link: stretched target
  // under the footer link (no nested interactive elements).
  if (footer && (href || onClick)) {
    return (
      <div
        title={title}
        className={cn(
          SHELL,
          STRETCHED_HOVER,
          alarm && ALARM,
          !href && selected && SELECTED,
        )}
      >
        {body}
        {href ? (
          <Link
            href={href}
            replace={replace}
            aria-label={ariaLabel ?? label}
            className={STRETCHED_TARGET}
          />
        ) : (
          <button
            type="button"
            onClick={onClick}
            aria-pressed={selected}
            aria-label={ariaLabel ?? label}
            className={STRETCHED_TARGET}
          />
        )}
        {footer}
      </div>
    );
  }

  if (href) {
    return (
      <Link
        href={href}
        replace={replace}
        aria-label={ariaLabel}
        title={title}
        className={cn(SHELL, INTERACTIVE, alarm && ALARM)}
      >
        {body}
      </Link>
    );
  }

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        aria-pressed={selected}
        aria-label={ariaLabel}
        title={title}
        className={cn(SHELL, INTERACTIVE, alarm && ALARM, selected && SELECTED)}
      >
        {body}
      </button>
    );
  }

  return (
    <div title={title} className={cn(SHELL, alarm && ALARM)}>
      {body}
      {footer}
    </div>
  );
}
