// Typed API wrappers for /api/v1/lookups/*. These back the people-pickers
// (planista, dyspozytor, opiekun). All endpoints are read-only and accessible
// by every authenticated user.

import type {
  LookupCarrierListDto,
  LookupDispatcherListDto,
  LookupPlannerListDto,
  LookupTeamListDto,
  LookupUserListDto,
} from '@magguarantee/shared';

import { apiJson } from './client';
import { toQuery } from './query';

/**
 * Active planiści, each with his team (`team: { id, name } | null`,
 * 2026-11-12) — the admin TeamSheet hints «obecnie: {team}» from it.
 */
export function listPlanisci(): Promise<LookupPlannerListDto> {
  return apiJson<LookupPlannerListDto>('/lookups/planisci', { method: 'GET' });
}

/**
 * docs/29 U2 — the «Nowy planista» picker of a transfer request: every active
 * planista except the CURRENT planista of `vehicleId`. Roles admin / opiekun /
 * planista (the plain `/lookups/planisci` is admin + opiekun only). Each row
 * carries the planista's `team` like `/lookups/planisci` (docs/41 stage 2) —
 * the second line «login · zespół X» of the picker (docs/14 §26.7).
 */
export function listTransferTargets(
  vehicleId: string,
): Promise<LookupPlannerListDto> {
  return apiJson<LookupPlannerListDto>(
    `/lookups/planisci/transfer-targets${toQuery({ vehicleId })}`,
    { method: 'GET' },
  );
}

/**
 * docs/29 U9 — the «Przełożony (lider)» picker of the admin UserSheet: active
 * planisci with `lider = true`. Admin only. The edited user himself is removed
 * on the client.
 */
export function listPlannerLiders(): Promise<LookupUserListDto> {
  return apiJson<LookupUserListDto>('/lookups/planisci/liders', {
    method: 'GET',
  });
}

/**
 * Active dyspozytorzy, each with every team he is in (`teams: [{ id, name,
 * active }]`, inactive teams too, `[]` for none — T3, 2026-11-13: a dispatcher
 * may be in several teams). The admin TeamSheet hints «także w: …» from it.
 */
export function listDyspozytorzy(): Promise<LookupDispatcherListDto> {
  return apiJson<LookupDispatcherListDto>('/lookups/dyspozytor', { method: 'GET' });
}

/**
 * docs/41 §4.3 — the «Przewoźnik» picker: EVERY live carrier of the caller's
 * scope (no `q`, no cap), sorted by `compareCarriersByLabel`; the web filters
 * in the browser (`<SearchSelect>`, docs/14 §26.7). Admin and opiekun
 * (`lookups.carriers`), scoped like `GET /carriers`.
 */
export function listCarrierLookups(): Promise<LookupCarrierListDto> {
  return apiJson<LookupCarrierListDto>('/lookups/carriers', { method: 'GET' });
}

export function listOpiekuni(): Promise<LookupUserListDto> {
  return apiJson<LookupUserListDto>('/lookups/opiekuni', { method: 'GET' });
}

/**
 * Phase 11 — teams for the vehicle-form dropdown. Carries both rosters of each
 * team (with a per-member `active` flag) so the form renders a <TeamMembers>
 * preview without a second round-trip.
 */
export function listTeamLookups(): Promise<LookupTeamListDto> {
  return apiJson<LookupTeamListDto>('/lookups/teams', { method: 'GET' });
}
