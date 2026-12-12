'use client';

// The six «Kontrola» tiles (docs/14 §20.2.4, §20.3, §20.5) in two groups:
//
//   «Wskaźniki · stan na teraz»  A1 Obsadzenie · A2 Ciągniki z GPS · A3 Na porozumieniu
//   «Do wyjaśnienia»             A6 Dni poniżej progu · A5 Por. postój · A4 Postój
//
// The «Do wyjaśnienia» tiles stand in the order of the sections below them.
// They reflect the FILTERED view (`?carrier` / `?planista` / `?opiekun` /
// `?week`); the local search narrows only list rows, never the tiles.
//
//   A1 / A2  `floor(%)`, `sub` «n z total…», `meter` with the threshold mark,
//            `note` «próg / poniżej progu {pct} %»; green at or above the
//            threshold, `alarm` below it (the api's flag) — the only tiles
//            that blink (finite, the icon only). Link: sort the comparison.
//            A2 also carries the `footerLink` «Wolne urządzenia: n →» to the
//            registry filtered on `wolny` (docs/31 stage 11; `freeGpsDevices`
//            counts the WHOLE registry, not the filtered view — devices are
//            myfloat property) for the registry's staff (`gps_devices.read`).
//   A3       «n / total», `sub` «{pct} % floty», `meter` without a threshold;
//            always neutral, never an alarm.
//   A6       days of the week; «—» + «brak danych za W45» while the week has
//            no mark; orange when > 0. Link: its section.
//   A5       count, `sub` «n po terminie»; red with a violated row (a tone, NOT
//            an alarm — no wash, no blink), orange when > 0.
//   A4       count; orange when > 0.
// Denominator 0 → «—», `sub` «brak ciągników», no meter, neutral. A failed
// load → «—» everywhere, neutral — an error never looks like «all clear».
//
// Thresholds are text from the api (ICU params, §20.6) — nothing here knows
// «70», «100», «7» or «500».

import {
  CalendarClock,
  CircleParking,
  Handshake,
  Route,
  Satellite,
  TrendingDown,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useId } from 'react';
import type { KontrolaRatio } from '@magguarantee/shared';

import {
  KpiCard,
  type KpiFooterLink,
  type KpiTone,
} from '@/components/dashboard/KpiCard';
import { gpsRegistryHref } from '@/lib/gps/url';
import { useCan } from '@/lib/hooks/useCan';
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
  type KontrolaUrlState,
} from '@/lib/kontrola/url';

import { useKontrolaPage } from './KontrolaPageContext';

const KPI_TONE: Record<KontrolaTone, KpiTone> = {
  neutral: 'neutral',
  warning: 'orange',
  danger: 'red',
};

interface KontrolaTilesProps {
  /** The current URL state — the A1–A3 links keep the filters. */
  url: KontrolaUrlState;
}

export function KontrolaTiles({ url }: KontrolaTilesProps) {
  const t = useTranslations('opieka.kontrola');
  const { data, isLoading, error } = useKontrolaPage();
  const canReadGps = useCan('gps_devices.read');
  const indicatorsId = useId();
  const toExplainId = useId();

  // A failed load with nothing on screen → «—», neutral, no extras.
  const failed = error.isError && !data;
  const totals = failed ? undefined : data?.totals;
  const thresholds = data?.thresholds;
  const week = data?.week;
  const filled = week ? isWeekFilled(week) : true;
  const weekLabel = week ? weekShortLabel(week.key) : '';
  const days = thresholds?.postojDays ?? 0;
  const pctText = (pct: number) => t('value.pct', { pct });

  /** A1 / A2 — the shared recipe of the two alarmable shares. */
  const shareTile = (
    key: 'obsadzenie' | 'gps',
    ratio: KontrolaRatio | undefined,
    thresholdPct: number | undefined,
    icon: typeof Route,
    footerLink?: KpiFooterLink,
  ) => {
    const label = t(`metric.${key}`);
    const pct = ratio ? ratioPercent(ratio) : null;
    const alarm = ratio ? ratioAlarm(ratio) : false;
    const value = pct === null ? '—' : pctText(pct);
    const hasData = ratio !== undefined && pct !== null && thresholdPct !== undefined;
    return (
      <KpiCard
        label={label}
        value={value}
        loading={isLoading}
        icon={icon}
        tone={hasData && !alarm ? 'green' : 'neutral'}
        alarm={hasData && alarm}
        sub={
          ratio === undefined
            ? undefined
            : ratio.total === 0
              ? t('tile.noVehicles')
              : key === 'obsadzenie'
                ? t('tile.inRouteSub', { n: ratio.count, total: ratio.total })
                : t('tile.ofTotal', { n: ratio.count, total: ratio.total })
        }
        meter={
          hasData && ratio.ratio !== null
            ? { ratio: ratio.ratio, threshold: thresholdPct / 100 }
            : undefined
        }
        note={
          hasData
            ? t(alarm ? 'tile.belowThreshold' : 'tile.threshold', { pct: thresholdPct })
            : undefined
        }
        href={comparisonSortHref(url, key)}
        replace
        footerLink={isLoading ? undefined : footerLink}
        ariaLabel={
          hasData && alarm
            ? t('tile.sortAlarmAria', { label, value, pct: thresholdPct })
            : t('tile.sortAria', { label, value })
        }
      />
    );
  };

  const por = totals?.porozumienie;
  const porPct = por ? ratioPercent(por) : null;
  const porValue =
    por && porPct !== null ? t('tile.ratio', { n: por.count, total: por.total }) : '—';

  const ponizejValue = totals && filled ? String(totals.ponizej.days) : '—';
  const porPostojValue = totals ? String(totals.porPostoj.count) : '—';
  const postojValue = totals ? String(totals.postoj.count) : '—';

  const sectionHref = (anchor: string) => `#${anchor}`;

  // A2 footer — only with a number (a failed load shows nothing, never «0»).
  const freeDevices = failed ? null : (data?.freeGpsDevices ?? null);
  const freeDevicesLink: KpiFooterLink | undefined =
    canReadGps && freeDevices !== null
      ? {
          href: gpsRegistryHref({ status: 'wolny' }),
          label: t('tile.freeDevices', { n: freeDevices }),
        }
      : undefined;

  return (
    <div className="mb-6 grid gap-3 lg:grid-cols-2">
      <section aria-labelledby={indicatorsId}>
        <h2
          id={indicatorsId}
          className="mb-2 text-xs font-bold uppercase tracking-wider text-text-sub"
        >
          {t('groups.indicators')}
        </h2>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {shareTile('obsadzenie', totals?.obsadzenie, thresholds?.obsadzenieMinPct, Route)}
          {shareTile('gps', totals?.gps, thresholds?.gpsMinPct, Satellite, freeDevicesLink)}
          <KpiCard
            label={t('metric.porozumienie')}
            value={porValue}
            loading={isLoading}
            icon={Handshake}
            tone="neutral"
            sub={
              por === undefined
                ? undefined
                : porPct === null
                  ? t('tile.noVehicles')
                  : t('tile.fleetShare', { pct: porPct })
            }
            meter={por && por.ratio !== null ? { ratio: por.ratio } : undefined}
            href={comparisonSortHref(url, 'porozumienie')}
            replace
            ariaLabel={t('tile.sortAria', { label: t('metric.porozumienie'), value: porValue })}
          />
        </div>
      </section>

      <section aria-labelledby={toExplainId}>
        <h2
          id={toExplainId}
          className="mb-2 text-xs font-bold uppercase tracking-wider text-text-sub"
        >
          {t('groups.toExplain')}
        </h2>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          <KpiCard
            label={t('metric.ponizej')}
            value={ponizejValue}
            loading={isLoading}
            icon={TrendingDown}
            tone={totals ? KPI_TONE[ponizejTone(totals.ponizej.days, filled)] : 'neutral'}
            sub={
              totals && week
                ? filled
                  ? t('tile.weekUnexplained', {
                      week: weekLabel,
                      n: totals.ponizej.unexplained,
                    })
                  : t('tile.noData', { week: weekLabel })
                : undefined
            }
            href={sectionHref(KONTROLA_ANCHOR.ponizej)}
            ariaLabel={t('tile.sectionAria', { label: t('metric.ponizej'), value: ponizejValue })}
          />
          <KpiCard
            label={t('metric.porPostoj', { days })}
            value={porPostojValue}
            loading={isLoading}
            icon={CalendarClock}
            tone={totals ? KPI_TONE[porPostojTone(totals.porPostoj)] : 'neutral'}
            sub={
              totals && totals.porPostoj.violated > 0
                ? t('tile.overdue', { n: totals.porPostoj.violated })
                : undefined
            }
            href={sectionHref(KONTROLA_ANCHOR.porPostoj)}
            ariaLabel={t('tile.sectionAria', {
              label: t('metric.porPostoj', { days }),
              value: porPostojValue,
            })}
          />
          <KpiCard
            label={t('metric.postoj', { days })}
            value={postojValue}
            loading={isLoading}
            icon={CircleParking}
            tone={totals ? KPI_TONE[postojTone(totals.postoj.count)] : 'neutral'}
            href={sectionHref(KONTROLA_ANCHOR.postoj)}
            ariaLabel={t('tile.sectionAria', {
              label: t('metric.postoj', { days }),
              value: postojValue,
            })}
          />
        </div>
      </section>
    </div>
  );
}
