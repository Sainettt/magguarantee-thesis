// Pure rules of the km-board's low-km layer (docs/31 §5.2, §5.3, 2026-11-04).
//
// Kept pure (like `planner-transfer.rules.ts`) so the decision matrix is tested
// without a database, and shared by the mutation (403) and the board DTO's
// `canExplain` flag so the UI and the server can never disagree.

import type { AuditTargetType } from '@magguarantee/shared';

import { can } from '../../common/authz/can';
import type { AuthUser } from '../auth/decorators/current-user.decorator';
import type { VehiclePlannerLink } from './vehicles.repository';

/**
 * Audit identity of `PUT /vehicles/:id/daily-km/:date/explanation` (docs/13
 * «Vehicle daily-km»): target key = `<vehicleId>:<YYYY-MM-DD>` (the cell).
 */
export const DAILY_KM_EXPLAIN_AUDIT = {
  action: 'vehicle.explainDailyKm',
  targetType: 'VehicleDailyKm' satisfies AuditTargetType,
} as const;

/**
 * May `viewer` write the explanation of this vehicle's days?
 *  - admin — any vehicle;
 *  - planista — the vehicle's CURRENT planista (`Vehicle.plannerId`) only. A
 *    lider is no exception (revised 2026-11-17: a lider sees and explains
 *    only his own vehicles' km — before, docs/31 §3 let him explain his
 *    planistów' days too);
 *  - anyone else — no.
 * Scope only: the route's `@RequirePermission('km.explain')` decides who
 * reaches the handler at all.
 */
export function mayExplainDailyKm(
  viewer: Pick<AuthUser, 'sub' | 'role'>,
  vehicle: VehiclePlannerLink,
): boolean {
  // scope: the vehicles whose days a caller may explain — admin all; planista
  // Vehicle.plannerId = sub; keyed on role, not on `permissions` (docs/25 §0,
  // docs/31 §5.3).
  if (viewer.role === 'admin') return true;
  if (viewer.role !== 'planista') return false;
  return vehicle.plannerId !== null && vehicle.plannerId === viewer.sub;
}

/**
 * The board / history row flag `canExplain`: the capability (`km.explain`,
 * which a per-user denial can remove — docs/25 B6) AND the scope above.
 */
export function canExplainDailyKm(
  viewer: Pick<AuthUser, 'sub' | 'role' | 'permissions'>,
  vehicle: VehiclePlannerLink,
): boolean {
  return can(viewer, 'km.explain') && mayExplainDailyKm(viewer, vehicle);
}

/**
 * Who reads the low-km classification. A CARRIER never sees it — `lowKm` is
 * always `false`, `explanation` always `null`, no threshold (docs/31 §3: «na
 * własnej tablicy przewoźnika podświetlenia nie ma — to wewnętrzna
 * klasyfikacja winy»). Everyone else who reaches a km read is myfloat staff.
 */
export type DailyKmAudience = 'internal' | 'carrier';

export function dailyKmAudience(viewer: Pick<AuthUser, 'role'>): DailyKmAudience {
  // scope: the carrier is the external party of the blame classification —
  // keyed on role like the rest of the km-report scope (docs/25 §0).
  return viewer.role === 'przewoznik' ? 'carrier' : 'internal';
}
