// The «Planista» option of a <SearchSelect> (docs/14 §26.7, docs/41 §6.1
// п. 5) — ONE builder for every planista picker (the vehicle form since stage
// 4; «Nowy planista» of a transfer request and the list filters in stage 5):
//
//   label       — the name, else the login;
//   description — «login · zespół Północ» (`searchSelect.plannerTeam`); the
//                 login only when there is a name to show it under; a planista
//                 without an ACTIVE team — «bez zespołu» (SS8,
//                 `effectivePlannerTeam`: what the form will do with «Zespół»);
//                 a row that carries no team at all (`team` absent) — the login
//                 alone. The team name is searched through this line;
//   badge       — «Lider» (`<Badge variant="muted">`, SS7) for a leader.
//
// The order is the caller's (the api's). React-free — the translated texts
// and the badge element come from the caller — so it runs in node tests.

import { effectivePlannerTeam, type LookupPlannerDto } from '@magguarantee/shared';
import type { ReactNode } from 'react';

import type { SearchSelectOption } from '@/components/ui/SearchSelect';

/**
 * A planista row: `/lookups/planisci` (with `team`), or a people row that
 * carries no team (then the second line is the login alone).
 */
export type PlannerOptionSource = Pick<LookupPlannerDto, 'id' | 'login' | 'name' | 'lider'> & {
  team?: LookupPlannerDto['team'];
};

export interface PlannerOptionTexts {
  /** `searchSelect.plannerTeam` — «zespół {team}». */
  team: (team: string) => string;
  /** `searchSelect.plannerNoTeam` — «bez zespołu». */
  noTeam: string;
  /** `<Badge variant="muted">` «Lider» — one element for every leader. */
  liderBadge: ReactNode;
}

/** One planista as a `<SearchSelect>` option (value — the user id). */
export function plannerOption(
  planner: PlannerOptionSource,
  texts: PlannerOptionTexts,
): SearchSelectOption {
  const name = planner.name?.trim();
  const parts: string[] = name ? [planner.login] : [];
  if (planner.team !== undefined) {
    const team = effectivePlannerTeam(planner.team);
    parts.push(team ? texts.team(team.name) : texts.noTeam);
  }
  return {
    value: planner.id,
    label: name || planner.login,
    ...(parts.length > 0 ? { description: parts.join(' · ') } : {}),
    ...(planner.lider ? { badge: texts.liderBadge } : {}),
  };
}

/** The options of a planista list, in its order. */
export function plannerOptions(
  planners: readonly PlannerOptionSource[],
  texts: PlannerOptionTexts,
): SearchSelectOption[] {
  return planners.map((planner) => plannerOption(planner, texts));
}
