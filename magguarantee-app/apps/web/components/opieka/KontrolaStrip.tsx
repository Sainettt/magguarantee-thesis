'use client';

// docs/14 §20.2.1–§20.2.3 (docs/31 §7; 2026-11-04) — the «Kontrola» strip on
// the «Przewoźnicy» landing: six cells A1–A6 in a FIXED order (alarming cells
// never float — the layout must not jump), each a link to its place in
// `/employee/opieka/kontrola`.
//
//   A1 Obsadzenie       → ?sort=obsadzenie#kontrola-porownanie
//   A2 Ciągniki z GPS   → ?sort=gps#kontrola-porownanie
//   A3 Na porozumieniu  → ?sort=porozumienie#kontrola-porownanie
//   A4 Postój > N dni   → #kontrola-postoj
//   A5 Por. postój > N  → #kontrola-por-postoj
//   A6 Dni poniżej progu → #kontrola-ponizej
//
// Always the UNFILTERED scope of the current week (`KONTROLA_SCOPE_QUERY`) —
// the same cache entry the alarm dot of the «Kontrola» tab reads.
//
// States (§20.4): loading → six fixed-height skeleton cells under a visible
// header (no jump); error → a compact banner INSIDE the card, never zeros;
// denominator 0 → «—» without tone; A6 week not filled → «—». The parent
// does not render the strip when the scope has no carriers.
//
// Alarm (§20.5): only A1 / A2, only the `AlertTriangle` left of the number
// blinks — finite `animate-blink-alarm`, never under reduced motion; the
// number and the threshold line stay danger-toned afterwards. The card frame
// stays neutral: the cells carry the alarm.

import { AlertTriangle, ArrowRight } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import type { KontrolaResponse } from '@magguarantee/shared';

import { ErrorState } from '@/components/ui/ErrorState';
import { Skeleton } from '@/components/ui/Skeleton';
import { useKontrola } from '@/lib/hooks/useKontrola';
import {
  isWeekFilled,
  porPostojTone,
  postojTone,
  ponizejTone,
  ratioAlarm,
  ratioPercent,
  weekShortLabel,
  type KontrolaTone,
} from '@/lib/kontrola/metrics';
import {
  KONTROLA_ANCHOR,
  comparisonSortHref,
  kontrolaHref,
} from '@/lib/kontrola/url';
import { queryErrorProps } from '@/lib/query/queryErrorProps';
import { cn } from '@/lib/utils';

const VALUE_TONE: Record<KontrolaTone, string> = {
  neutral: 'text-text',
  // `-dark` in light mode for AA on large text (`text-warning` on white is 2.8:1).
  warning: 'text-warning-dark dark:text-warning',
  danger: 'text-danger-dark dark:text-danger',
};

interface StripCell {
  key: string;
  href: string;
  value: string;
  label: string;
  shortLabel: string;
  tone: KontrolaTone;
  /** A1 / A2 only — the threshold in %, shown as «< 70 %» under the label. */
  alarmPct?: number;
}

export function KontrolaStrip() {
  const t = useTranslations('opieka.kontrola');
  const q = useKontrola();
  const { data, isLoading } = q;

  return (
    <section
      aria-label={t('strip.ariaLabel')}
      className="mb-6 rounded-xl border border-border bg-card p-4 shadow-card"
    >
      <div className="mb-3 flex items-center justify-between gap-3">
        <p className="min-w-0 truncate text-xs font-bold uppercase tracking-wider text-text-sub">
          {t('strip.title')}
          {data ? (
            <span className="hidden font-medium normal-case tracking-normal sm:inline">
              {' · '}
              {t('strip.meta', { week: weekShortLabel(data.week.key) })}
            </span>
          ) : null}
        </p>
        <Link
          href={kontrolaHref()}
          className="inline-flex min-h-[44px] shrink-0 items-center gap-1 rounded-sm text-sm font-medium text-brand hover:underline focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-brand/40"
        >
          <span className="hidden sm:inline">{t('strip.open')}</span>
          <span className="sm:hidden">{t('strip.openShort')}</span>
          <ArrowRight size={14} aria-hidden />
        </Link>
      </div>

      {isLoading ? (
        <div className="grid grid-cols-3 gap-x-4 gap-y-3 lg:grid-cols-6" aria-hidden>
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-14 w-full" />
          ))}
        </div>
      ) : q.isError && !data ? (
        <ErrorState variant="banner" {...queryErrorProps(q)} />
      ) : data ? (
        <StripGrid data={data} />
      ) : null}
    </section>
  );
}

function StripGrid({ data }: { data: KontrolaResponse }) {
  const t = useTranslations('opieka.kontrola');
  const { totals, thresholds, week } = data;
  const days = thresholds.postojDays;
  const filled = isWeekFilled(week);

  const pctValue = (pct: number | null) =>
    pct === null ? '—' : t('value.pct', { pct });

  const obsPct = ratioPercent(totals.obsadzenie);
  const gpsPct = ratioPercent(totals.gps);
  const obsAlarm = ratioAlarm(totals.obsadzenie);
  const gpsAlarm = ratioAlarm(totals.gps);

  const cells: StripCell[] = [
    {
      key: 'obsadzenie',
      href: comparisonSortHref({}, 'obsadzenie'),
      value: pctValue(obsPct),
      label: t('metric.obsadzenie'),
      shortLabel: t('metricShort.obsadzenie'),
      tone: obsAlarm ? 'danger' : 'neutral',
      alarmPct: obsAlarm ? thresholds.obsadzenieMinPct : undefined,
    },
    {
      key: 'gps',
      href: comparisonSortHref({}, 'gps'),
      value: pctValue(gpsPct),
      label: t('metric.gps'),
      shortLabel: t('metricShort.gps'),
      tone: gpsAlarm ? 'danger' : 'neutral',
      alarmPct: gpsAlarm ? thresholds.gpsMinPct : undefined,
    },
    {
      key: 'porozumienie',
      href: comparisonSortHref({}, 'porozumienie'),
      value:
        totals.porozumienie.total > 0
          ? t('tile.ratio', {
              n: totals.porozumienie.count,
              total: totals.porozumienie.total,
            })
          : '—',
      label: t('metric.porozumienie'),
      shortLabel: t('metricShort.porozumienie'),
      tone: 'neutral',
    },
    {
      key: 'postoj',
      href: kontrolaHref({}, KONTROLA_ANCHOR.postoj),
      value: String(totals.postoj.count),
      label: t('metric.postoj', { days }),
      shortLabel: t('metricShort.postoj', { days }),
      tone: postojTone(totals.postoj.count),
    },
    {
      key: 'porPostoj',
      href: kontrolaHref({}, KONTROLA_ANCHOR.porPostoj),
      value: String(totals.porPostoj.count),
      label: t('metric.porPostoj', { days }),
      shortLabel: t('metricShort.porPostoj', { days }),
      tone: porPostojTone(totals.porPostoj),
    },
    {
      key: 'ponizej',
      href: kontrolaHref({}, KONTROLA_ANCHOR.ponizej),
      value: filled ? String(totals.ponizej.days) : '—',
      label: t('metric.ponizej'),
      shortLabel: t('metricShort.ponizej'),
      tone: ponizejTone(totals.ponizej.days, filled),
    },
  ];

  return (
    <ul className="grid grid-cols-3 gap-x-4 gap-y-3 lg:grid-cols-6">
      {cells.map((cell) => {
        const alarm = cell.alarmPct !== undefined;
        return (
          <li key={cell.key} className="min-w-0">
            <Link
              href={cell.href}
              aria-label={
                alarm
                  ? t('strip.cellAlarmAria', {
                      label: cell.label,
                      value: cell.value,
                      pct: cell.alarmPct ?? 0,
                    })
                  : t('strip.cellAria', { label: cell.label, value: cell.value })
              }
              className="-m-1.5 flex min-h-[44px] flex-col gap-0.5 rounded-md p-1.5 hover:bg-brand-50/40 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-brand/40 dark:hover:bg-brand/5"
            >
              <span
                className={cn(
                  'inline-flex items-center gap-1 text-2xl font-extrabold leading-none tabular-nums',
                  VALUE_TONE[cell.tone],
                )}
              >
                {alarm ? (
                  // §20.5 — the only blinking element: finite, reduced-motion
                  // safe; mounted when the cell enters the alarm.
                  <AlertTriangle
                    size={14}
                    aria-hidden
                    className="shrink-0 text-danger animate-blink-alarm motion-reduce:animate-none"
                  />
                ) : null}
                {cell.value}
              </span>
              <span
                aria-hidden
                className="line-clamp-2 text-[11px] font-medium uppercase tracking-wide text-text-sub"
              >
                <span className="hidden sm:inline">{cell.label}</span>
                <span className="sm:hidden">{cell.shortLabel}</span>
              </span>
              {alarm ? (
                <span
                  aria-hidden
                  className="text-[11px] font-medium tabular-nums text-danger-dark dark:text-danger"
                >
                  {t('tile.thresholdShort', { pct: cell.alarmPct ?? 0 })}
                </span>
              ) : null}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
