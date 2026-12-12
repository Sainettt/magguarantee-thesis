'use client';

// <CarrierLegend kind> — what the carrier's labels mean (docs/14 §27.14,
// docs/42 stage 6). The tooltip policy stays: only the native `title` on the
// chips, no Tooltip (§6.5.13, §22.1). A `title` is invisible on a phone, so the
// labels get one VISIBLE legend under the filter row: a native `<details>`
// («Co oznaczają oznaczenia?», closed by default — <CarrierDisclosure>) with a
// `<dl>` of pairs «the chip as in the list → what it means». Tapping a chip in
// the list opens nothing (P11).
//
// | kind          | chips                                                          |
// |---------------|----------------------------------------------------------------|
// | `delegations` | «Powrót opóźniony» · «< {hours} h» · «Bez GPS» · «Przywrócony» |
// | `fleet`       | the six tractor statuses (carrier badge) · GB · IT · FR · ADR · EURO |
//
// Texts (decision 2 of stage 6, docs/14 §27.25): the trip chips' own `title`s
// carry per-row values (`{notice}`, `{date}`), so the legend has generic
// `carrier.legend.*` sentences written from them; «Bez GPS» reuses its title
// (no values). The statuses use the carrier badge's own `title`
// (`vehicleStatusTextKeys(…, 'carrier')`); GB / IT / FR the hints of the
// tractor form, EURO its field label; ADR a `carrier.legend.adr` sentence (the
// form's «ADR» label explains nothing).
//
// The chip in each `<dt>` is decorative for a screen reader (`aria-hidden`)
// with its plain label in `sr-only` text: the badge's own accessible name is
// its `title`, which the `<dd>` already reads out.

import { CalendarX2, Check, Hourglass, Info, MapPinOff, RotateCcw } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { DELEGATION_TIME_RULES_DEFAULTS } from '@magguarantee/shared';

import { CarrierDisclosure } from '@/components/carrier/CarrierDisclosure';
import { VehicleStatusBadge } from '@/components/carrier/VehicleStatusBadge';
import { DelegationFlagChip } from '@/components/delegations/DelegationFlags';
import { Badge } from '@/components/ui/Badge';
import {
  CARRIER_LEGEND_STATUSES,
  vehicleStatusTextKeys,
} from '@/lib/carrier/vehicleStatusAudience';
import { cn } from '@/lib/utils';

export type CarrierLegendKind = 'delegations' | 'fleet';

export interface CarrierLegendProps {
  kind: CarrierLegendKind;
  /**
   * `{hours}` of «< 48 h» — the carrier's threshold from `GET
   * /delegations/eligibility` (U14); the shared default without it.
   */
  minNoticeHours?: number;
  className?: string;
}

interface LegendEntry {
  key: string;
  /** The chip as the list draws it. */
  chip: ReactNode;
  /** The chip's plain text for a screen reader. */
  label: string;
  meaning: string;
}

/** GB / IT / FR as the phone card draws them: the code and a check. */
function PermitLegendChip({ code }: { code: string }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-md border border-border px-1.5 py-0.5 text-xs font-medium text-text">
      {code}
      <Check size={14} className="text-success" aria-hidden="true" />
    </span>
  );
}

function useLegendEntries(kind: CarrierLegendKind, hours: number): LegendEntry[] {
  const t = useTranslations();
  if (kind === 'delegations') {
    const flags = (key: string, values?: Record<string, number>) =>
      t(`carrier.delegations.flags.${key}`, values);
    return [
      {
        key: 'returnOverdue',
        chip: <DelegationFlagChip tone="warning" icon={CalendarX2} label={flags('returnOverdue')} />,
        label: flags('returnOverdue'),
        meaning: t('carrier.legend.returnOverdue'),
      },
      {
        key: 'lateNotice',
        chip: (
          <DelegationFlagChip
            tone="warning"
            icon={Hourglass}
            label={flags('lateNotice', { hours })}
          />
        ),
        label: flags('lateNotice', { hours }),
        meaning: t('carrier.legend.lateNotice', { hours }),
      },
      {
        key: 'noGps',
        chip: <DelegationFlagChip tone="warning" icon={MapPinOff} label={flags('noGps')} />,
        label: flags('noGps'),
        meaning: flags('noGpsTitle'),
      },
      {
        key: 'restored',
        chip: <DelegationFlagChip tone="muted" icon={RotateCcw} label={flags('restored')} />,
        label: flags('restored'),
        meaning: t('carrier.legend.restored'),
      },
    ];
  }

  const statuses: LegendEntry[] = CARRIER_LEGEND_STATUSES.map((status) => {
    const keys = vehicleStatusTextKeys(status, 'carrier');
    return {
      key: status,
      chip: <VehicleStatusBadge status={status} audience="carrier" />,
      label: t(keys.label),
      meaning: t(keys.tooltip),
    };
  });
  const permits: LegendEntry[] = (['gb', 'it', 'fr'] as const).map((code) => {
    const label = t(`carrier.fleet.vehicles.columns.${code}`);
    return {
      key: code,
      chip: <PermitLegendChip code={label} />,
      label,
      meaning: t(`vehicles.sections.${code}Hint`),
    };
  });
  const adr = t('carrier.fleet.vehicles.columns.adr');
  const euro = t('carrier.fleet.vehicles.columns.euro');
  return [
    ...statuses,
    ...permits,
    { key: 'adr', chip: <Badge variant="warning">{adr}</Badge>, label: adr, meaning: t('carrier.legend.adr') },
    { key: 'euro', chip: <Badge variant="muted">{euro}</Badge>, label: euro, meaning: t('vehicles.fields.euro') },
  ];
}

export function CarrierLegend({
  kind,
  minNoticeHours = DELEGATION_TIME_RULES_DEFAULTS.minNoticeHours,
  className,
}: CarrierLegendProps) {
  const t = useTranslations('carrier.legend');
  const entries = useLegendEntries(kind, minNoticeHours);

  return (
    <CarrierDisclosure
      className={cn('mb-4', className)}
      summary={
        <>
          <Info size={16} aria-hidden="true" className="shrink-0 text-text-sub" />
          {t('title')}
        </>
      }
    >
      <dl className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-[max-content_1fr] sm:gap-y-3">
        {entries.map((entry) => (
          <LegendRow key={entry.key} entry={entry} />
        ))}
      </dl>
    </CarrierDisclosure>
  );
}

function LegendRow({ entry }: { entry: LegendEntry }) {
  return (
    <>
      <dt className="mt-2 flex items-start sm:mt-0">
        <span aria-hidden="true" className="inline-flex">
          {entry.chip}
        </span>
        <span className="sr-only">{entry.label}</span>
      </dt>
      <dd className="text-sm text-text-sub">{entry.meaning}</dd>
    </>
  );
}
