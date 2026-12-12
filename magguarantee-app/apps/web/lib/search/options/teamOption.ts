// The «Zespół» option of a <SearchSelect> (docs/14 §26.7) — the vehicle form's
// manual team choice (§7.9.20 A, Z3 / Z4 / no planista) since docs/41 stage
// 5a:
//
//   label — the team name;
//   badge — an INACTIVE team: the muted «nieaktywny» `<Badge>` (instead of the
//           former « (nieaktywny)» suffix in the text). Not searched.
//
// The order is the caller's (the api's). React-free — the badge element comes
// from the caller — so it runs in node tests.

import type { ReactNode } from 'react';

import type { SearchSelectOption } from '@/components/ui/SearchSelect';

/** A team row of `/lookups/teams` (or any `{ id, name, active }`). */
export interface TeamOptionSource {
  id: string;
  name: string;
  active: boolean;
}

export interface TeamOptionTexts {
  /** `<Badge variant="muted">` «nieaktywny» (`common.inactive`) — one element for every inactive team. */
  inactiveBadge: ReactNode;
}

/** One team as a `<SearchSelect>` option (value — the team id). */
export function teamOption(team: TeamOptionSource, texts: TeamOptionTexts): SearchSelectOption {
  return {
    value: team.id,
    label: team.name,
    ...(team.active ? {} : { badge: texts.inactiveBadge }),
  };
}

/** The options of a team list, in its order. */
export function teamOptions(
  teams: readonly TeamOptionSource[],
  texts: TeamOptionTexts,
): SearchSelectOption[] {
  return teams.map((team) => teamOption(team, texts));
}
