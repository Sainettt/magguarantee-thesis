'use client';

// Phase 3 — wrapper around <Badge> that maps a ClaimStatus or
// DelegationStatus enum to the brand-appropriate variant + icon + label.
// Labels are translated via next-intl (`carrier.claims.status.*` and
// `carrier.delegations.status.*`).
//
// Per docs/14 § Phase 3, this lives under `components/carrier/` because
// carriers are the first consumers; the employee verification UI in
// Phase 4 imports the same component.
//
// docs/14 §22 U1 (docs/33, 2026-11-06) — an `anulowany` wyjazd with
// `cancelReason: 'auto_stale'` reads «Anulowany automatycznie» with
// <TimerOff>: a VARIANT of the label, the same `danger` tone, not a new status
// (the status filters do not change). Callers pass `cancelReason`; the
// wyjazd surfaces use <DelegationStatusBadge>, which also adds the tooltip.

import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  FileText,
  type LucideIcon,
  PackageCheck,
  ParkingSquare,
  TimerOff,
  Truck,
  XCircle,
} from 'lucide-react';
import { useTranslations } from 'next-intl';

import { Badge } from '@/components/ui/Badge';
import type {
  ClaimStatus,
  DelegationCancelReason,
  DelegationStatus,
} from '@magguarantee/shared';

type Variant = 'success' | 'danger' | 'warning' | 'info' | 'muted';

interface StatusMeta {
  variant: Variant;
  icon: LucideIcon;
}

const CLAIM_META: Record<ClaimStatus, StatusMeta> = {
  NA_WERYFIKACJI: { variant: 'info', icon: Clock },
  ZAAKCEPTOWANO: { variant: 'success', icon: CheckCircle2 },
  ODRZUCONO: { variant: 'danger', icon: XCircle },
  REKLAMACJA: { variant: 'warning', icon: AlertTriangle },
  OCZEKUJE_NA_AUTORYZACJE: { variant: 'info', icon: Clock },
};

// §7.10.1 — the LOCKED 5-status delegation tone-map. `gotowy` (NEW) is the
// eksport-owned holding step between carrier-`zgloszony` and weryfikator-
// `w_trasie`; it reuses the existing `warning` (amber) variant — NO new variant
// — to read as "a human still has to move this forward". Icons are the §7.10.1
// optional 12px Lucide set. The 6 ClaimStatus rows above stay untouched.
const DELEGATION_META: Record<DelegationStatus, StatusMeta> = {
  zgloszony: { variant: 'info', icon: FileText },
  gotowy: { variant: 'warning', icon: PackageCheck },
  w_trasie: { variant: 'success', icon: Truck },
  zjechal: { variant: 'muted', icon: ParkingSquare },
  anulowany: { variant: 'danger', icon: XCircle },
};

/** §22 U1 — the auto-cancel label variant: same tone, own icon. */
const AUTO_CANCELLED_META: StatusMeta = { variant: 'danger', icon: TimerOff };

export interface StatusBadgeProps {
  status: ClaimStatus | DelegationStatus;
  /**
   * Delegations only — `auto_stale` on `anulowany` renders «Anulowany
   * automatycznie» (§22 U1). Ignored for every other status.
   */
  cancelReason?: DelegationCancelReason | null;
  /** Optional tooltip (`title`) — the wyjazd badge carries the auto-cancel one. */
  title?: string;
  className?: string;
}

function isClaimStatus(s: string): s is ClaimStatus {
  return s in CLAIM_META;
}

export function StatusBadge({
  status,
  cancelReason,
  title,
  className,
}: StatusBadgeProps) {
  const tClaim = useTranslations('carrier.claims.status');
  const tDelegation = useTranslations('carrier.delegations.status');

  const isClaim = isClaimStatus(status);
  const isAutoCancelled =
    !isClaim && status === 'anulowany' && cancelReason === 'auto_stale';
  const meta = isClaim
    ? CLAIM_META[status as ClaimStatus]
    : isAutoCancelled
      ? AUTO_CANCELLED_META
      : DELEGATION_META[status as DelegationStatus];
  const Icon = meta.icon;
  const label = isClaim
    ? tClaim(status as ClaimStatus)
    : isAutoCancelled
      ? tDelegation('anulowanyAuto')
      : tDelegation(status as DelegationStatus);

  return (
    <Badge variant={meta.variant} className={className} title={title}>
      <Icon size={12} className="mr-1" aria-hidden />
      {label}
    </Badge>
  );
}
