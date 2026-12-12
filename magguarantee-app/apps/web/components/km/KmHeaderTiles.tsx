'use client';

// <KmHeaderTiles> — the counter strip above the km-grid
// (docs/14-design-system.md §7.7.2). Composes the existing <KpiCard> only;
// `tone="purple"` is NEVER used. Responsive grid family is identical to the
// §6.3.3 dyspozytor strip.
//
// docs/31 (2026-11-04, §20.7.5): tile 7 «PONIŻEJ PROGU» right after «NOTATEK»
// on every board with the low-km modifier (`lowKm` passed) — days below the
// threshold this week, `sub` «bez wyjaśnienia: n», orange when > 0 (the one
// sanctioned orange here: a follow-up count, not an error — no alarm, no
// blink), a toggle for «Sortuj: dni poniżej progu». The carrier's board does
// not pass it and keeps the six-tile strip.
//
// docs/34 (2026-11-09, §23.0 V2): «Σ KM» prints the week sum rounded to WHOLE
// km (a fractional six-digit sum overflows the tile); the exact «412 345,6 km»
// is the value's title and what screen readers hear (`tiles.sumKmExact`).
//
// docs/42 stage 6 (docs/14 §27.11) — `variant`: `'default'` (every internal
// board — today's strip) | `'carrier'` (the carrier's «Przebieg» only, passed
// explicitly). The carrier's tiles 3 / 4 read «Z przebiegiem» / «Bez
// przebiegu» with a `title` each, counted by the rule of his «Tylko z
// przebiegiem» filter (`lib/carrier/kmMileageCounts.ts`) instead of the
// internal «W RUCHU» / «STOI» (`motionStatus`), which are not his words.

import {
  Car,
  CalendarRange,
  Gauge,
  ParkingSquare,
  StickyNote,
  TrendingDown,
  Truck,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { VehicleKmBoardItemDto } from '@magguarantee/shared';

import { KpiCard } from '@/components/dashboard/KpiCard';
import { kmMileageCounts } from '@/lib/carrier/kmMileageCounts';
import { formatKm, formatKmWhole } from '@/lib/format/numbers';
import { sumKm as sumKmValues } from '@/lib/km/dailyKm';
import { isoWeek, isoWeekShortLabel } from '@/lib/format/week';
import { cn } from '@/lib/utils';

/** Tile 7 «PONIŻEJ PROGU» (§20.7.5). */
export interface KmLowKmTile {
  /** Days below the threshold in the visible week. */
  count: number;
  /** …of which the planista has not explained yet. */
  unexplained: number;
  /** The envelope's `kmLowThreshold` (for the aria label); `null` while loading. */
  threshold: number | null;
  /** `?sort=low` is on — the tile renders pressed. */
  sortActive: boolean;
  onToggleSort: () => void;
}

interface KmHeaderTilesProps {
  items: VehicleKmBoardItemDto[];
  /** Monday `YYYY-MM-DD` of the visible week — drives the TYDZIEŃ label. */
  weekStart: string;
  loading?: boolean;
  /** §20.7.5 — internal boards only; absent ⇒ the six-tile strip. */
  lowKm?: KmLowKmTile;
  /**
   * Whose tiles 3 / 4 (§27.11): `'default'` — «W RUCHU» / «STOI»; `'carrier'`
   * — «Z przebiegiem» / «Bez przebiegu» (the carrier's board only).
   */
  variant?: 'default' | 'carrier';
}

export function KmHeaderTiles({
  items,
  weekStart,
  loading,
  lowKm,
  variant = 'default',
}: KmHeaderTilesProps) {
  const t = useTranslations('weryfikator.km.tiles');
  const tCarrier = useTranslations('myKm.carrier');

  const tractors = items.length;
  const inMotion = items.filter((v) => v.motionStatus === 'w_ruchu').length;
  const idle = items.filter((v) => v.motionStatus === 'nie_jezdzi').length;
  // Σ of the rows' `kmSum` (each already to 0,1), re-rounded to 0,1.
  const sumKm = sumKmValues(items.map((v) => v.kmSum));
  const notes = items.reduce(
    (count, v) =>
      count + v.cells.filter((c) => c.notes && c.notes.trim()).length,
    0,
  );
  const mileage = kmMileageCounts(items);

  return (
    <div
      className={cn(
        'grid gap-3 mb-6',
        // Seven in a row only from 2xl: at lg/xl a tile is ~92–125 px of
        // content (less beside the 240 px employee sidebar) and a six-digit
        // Σ km in `text-3xl` would overflow it — 4 + 3 rows until then.
        lowKm
          ? 'grid-cols-2 sm:grid-cols-4 2xl:grid-cols-7'
          : 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-6',
      )}
    >
      <KpiCard
        label={t('week')}
        // «W45» + `sub` «2026», not «W45/2026» as one value: the full label in
        // `text-3xl` overflows the tile on the seven-tile strip.
        value={isoWeekShortLabel(weekStart)}
        sub={isoWeek(weekStart).year}
        tone="neutral"
        icon={CalendarRange}
        loading={loading}
      />
      <KpiCard
        label={t('tractors')}
        value={tractors}
        tone="neutral"
        icon={Truck}
        loading={loading}
      />
      {variant === 'carrier' ? (
        <>
          <KpiCard
            label={tCarrier('withKm')}
            value={mileage.withKm}
            tone="green"
            icon={Car}
            loading={loading}
            title={tCarrier('withKmTitle')}
          />
          <KpiCard
            label={tCarrier('noKm')}
            value={mileage.noKm}
            tone="neutral"
            icon={ParkingSquare}
            loading={loading}
            title={tCarrier('noKmTitle')}
          />
        </>
      ) : (
        <>
          <KpiCard
            label={t('inMotion')}
            value={inMotion}
            tone="green"
            icon={Car}
            loading={loading}
          />
          <KpiCard
            label={t('idle')}
            value={idle}
            tone="neutral"
            icon={ParkingSquare}
            loading={loading}
          />
        </>
      )}
      <KpiCard
        label={t('sumKm')}
        value={formatKmWhole(sumKm)}
        valueExact={t('sumKmExact', { km: formatKm(sumKm) })}
        tone="blue"
        icon={Gauge}
        loading={loading}
      />
      <KpiCard
        label={t('notes')}
        value={notes}
        tone="neutral"
        icon={StickyNote}
        loading={loading}
      />
      {lowKm ? (
        <KpiCard
          label={t('belowThreshold')}
          value={lowKm.count}
          sub={t('belowThresholdSub', { n: lowKm.unexplained })}
          tone={lowKm.count > 0 ? 'orange' : 'neutral'}
          icon={TrendingDown}
          loading={loading}
          onClick={lowKm.onToggleSort}
          selected={lowKm.sortActive}
          ariaLabel={t('belowThresholdAria', {
            km: formatKm(lowKm.threshold),
            count: lowKm.count,
          })}
        />
      ) : null}
    </div>
  );
}
