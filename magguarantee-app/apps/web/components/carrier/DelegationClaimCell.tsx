'use client';

// The «Wniosek» cell of the carrier's «Wyjazdy» (docs/14 §27.6, docs/42
// stage 3). Five looks, decided by `delegationClaimCellState`
// (`lib/carrier/delegationClaimCell.ts`):
//   - a claim → its number, a link to the claim (`font-mono text-brand`);
//   - `zjechal`, covered → «Złóż wniosek» (outline button look + `FilePlus2`)
//     → `/carrier/claims/new?delegation={id}`;
//   - `zjechal`, not covered → the muted «Bez gwarancji» chip (§22.1 recipe)
//     and the first failing gate under it (`wyjazdPicker.reason.*`, the
//     mapping of the new-claim picker — `CLAIM_GATE_REASON_KEY`);
//   - `zjechal`, the carrier's data waits for myfloat → the
//     `recordUnavailableReason` line;
//   - anything else → «—» («Brak wniosku» for a screen reader).
//
// The row opens the trip card; the link and the «button» stop the click AND
// the Enter / Space keydown from reaching the row (its key handler would
// otherwise `preventDefault` the navigation and open the card instead).

import { FilePlus2, ShieldOff } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import type { KeyboardEvent, MouseEvent } from 'react';
import type { DelegationDto } from '@magguarantee/shared';

import { DelegationFlagChip } from '@/components/delegations/DelegationFlags';
import {
  delegationClaimCellState,
  newClaimForDelegationHref,
} from '@/lib/carrier/delegationClaimCell';
import { carrierClaimDetailHref } from '@/lib/carrier/listUrl';
import { CLAIM_GATE_REASON_KEY } from '@/lib/claims/claimGate';
import { cn } from '@/lib/utils';

/** Keeps a click / key on an inner control away from the activatable row. */
function stopRow(e: MouseEvent | KeyboardEvent) {
  e.stopPropagation();
}

export interface DelegationClaimCellProps {
  delegation: DelegationDto;
  /** The carrier's own data waits for myfloat (`pendingFields`, `GET /carriers/me`). */
  carrierBlocked: boolean;
  /** `{hours}` of the «< 48 h» reason. */
  minNoticeHours: number;
  /**
   * `cell` (default) — the table column, as before. `card` — the phone card
   * (<DelegationCard>, docs/42 stage 4): the link and «Złóż wniosek» are 44 px
   * tall touch targets (`min-h-11`, §27.15.4).
   */
  layout?: 'cell' | 'card';
}

export function DelegationClaimCell({
  delegation,
  carrierBlocked,
  minNoticeHours,
  layout = 'cell',
}: DelegationClaimCellProps) {
  const t = useTranslations('carrier.delegations.claim');
  const tPicker = useTranslations('carrier.claims.wyjazdPicker');
  const tForm = useTranslations('carrier.delegations.form');
  const state = delegationClaimCellState(delegation, carrierBlocked);
  const touch = layout === 'card';

  switch (state.kind) {
    case 'claim':
      return (
        <Link
          href={carrierClaimDetailHref(state.nrZgl)}
          onClick={stopRow}
          onKeyDown={stopRow}
          aria-label={t('openAria', { nr: state.nrZgl })}
          className={cn(
            'whitespace-nowrap rounded-sm font-mono text-sm text-brand hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand',
            touch && 'inline-flex min-h-11 items-center',
          )}
        >
          {state.nrZgl}
        </Link>
      );
    case 'file':
      return (
        <Link
          href={newClaimForDelegationHref(delegation.id)}
          onClick={stopRow}
          onKeyDown={stopRow}
          className={cn(
            'inline-flex h-9 items-center justify-center gap-1.5 whitespace-nowrap rounded-[10px] border border-border bg-transparent px-3 text-[13px] font-bold text-text transition-colors hover:bg-input focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-brand/40',
            touch && 'min-h-11',
          )}
        >
          <FilePlus2 size={14} aria-hidden="true" />
          {t('file')}
        </Link>
      );
    case 'noGuarantee':
      return (
        <span className="flex flex-col items-start gap-0.5">
          <DelegationFlagChip tone="muted" icon={ShieldOff} label={t('noGuarantee')} />
          <span className="text-xs text-text-sub">
            {tPicker(`reason.${CLAIM_GATE_REASON_KEY[state.reason]}`, { hours: minNoticeHours })}
          </span>
        </span>
      );
    case 'blocked':
      return <span className="text-xs text-text-sub">{tForm('recordUnavailableReason')}</span>;
    case 'none':
      return (
        <span className="text-text-sub">
          <span aria-hidden="true">—</span>
          <span className="sr-only">{t('none')}</span>
        </span>
      );
  }
}
