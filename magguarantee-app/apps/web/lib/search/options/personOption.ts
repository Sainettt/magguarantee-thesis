// The person option of a <SearchSelect> (docs/14 §26.7, «Opiekun / Przełożony
// (lider)») — an employee picked by name where the team does not matter (the
// planista with his team is `plannerOption`):
//
//   label       — the name, else the login (a blank name counts as none);
//   description — the login, only when there is a name to show it under.
//
// No badge: in «Przełożony» everyone is a leader; a stale stored leader keeps
// its suffixed label (§17.7) — the caller overrides `label`. The order is the
// caller's. React-free — runs in node tests.

import type { SearchSelectOption } from '@/components/ui/SearchSelect';

/** A people row: `/lookups/opiekuni`, a lider of `/lookups/planisci/liders`… */
export interface PersonOptionSource {
  id: string;
  login: string;
  name: string | null;
}

/** One person as a `<SearchSelect>` option (value — the user id). */
export function personOption(person: PersonOptionSource): SearchSelectOption {
  const name = person.name?.trim();
  return {
    value: person.id,
    label: name || person.login,
    ...(name ? { description: person.login } : {}),
  };
}

/** The options of a people list, in its order. */
export function personOptions(people: readonly PersonOptionSource[]): SearchSelectOption[] {
  return people.map(personOption);
}
