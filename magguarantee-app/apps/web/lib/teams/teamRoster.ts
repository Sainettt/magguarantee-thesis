// Pure logic of the two roster fields of the admin `TeamSheet` (docs/14
// §7.9.15, T1 «Zespoły — общефирменные команды»): the <MultiSelect> options,
// the planista-move box and the roster part of the request body. Kept out of
// the component so it is unit-tested (vitest runs `.ts` only).
//
// The two rosters differ in one rule: a planista is in ONE team (picking him
// here moves him — «obecnie: …» + the move box), a dyspozytor may be in
// SEVERAL (T3, §7.9.21 — picking him here keeps his other teams; the option
// only says «także w: …», there is no move box for dispatchers).

import type {
  LookupDispatcherDto,
  LookupPlannerDto,
  LookupUserDto,
  TeamMemberDto,
  UpdateTeamDto,
} from '@magguarantee/shared';

import type { MultiSelectOption } from '@/components/ui/MultiSelect';

/** A person as the team UI names him — `name ?? login` (`name` is nullable). */
export function personLabel(person: { name: string | null; login: string }): string {
  return person.name?.trim() || person.login;
}

export interface RosterOptionsInput<U extends LookupUserDto> {
  /** The people lookup (`/lookups/dyspozytor`, `/lookups/planisci`) — active users only. `undefined` while it loads. */
  lookup: readonly U[] | undefined;
  /** The edited team's roster as stored (`TeamDto.dispatchers` / `.planners`); `[]` when creating. */
  roster: readonly TeamMemberDto[];
  /** The ids currently selected in the field. */
  selected: readonly string[];
  /** `team.memberInactive` — «(nieaktywny)», appended to an inactive member's label. */
  inactiveSuffix: string;
  /** Second line of a lookup option (`MultiSelectOption.description`), if any. */
  describe?: (user: U) => string | undefined;
}

/**
 * Options of a roster <MultiSelect>: every lookup user, plus every roster
 * member the lookup does not list (a deactivated user — the lookup returns
 * active users only) for as long as he is still SELECTED. Such a member stays a
 * removable chip labelled «{name} (nieaktywny)»; once removed he drops out of
 * the list, so he cannot be added back (the api would 422 him anyway).
 *
 * While the lookup loads (`undefined`) there are no options at all — the field
 * is disabled then, and an empty lookup must not paint the whole roster as
 * "missing".
 */
export function buildRosterOptions<U extends LookupUserDto>({
  lookup,
  roster,
  selected,
  inactiveSuffix,
  describe,
}: RosterOptionsInput<U>): MultiSelectOption[] {
  if (!lookup) return [];
  const options: MultiSelectOption[] = lookup.map((user) => {
    const description = describe?.(user);
    return description
      ? { value: user.id, label: personLabel(user), description }
      : { value: user.id, label: personLabel(user) };
  });
  const listed = new Set(lookup.map((user) => user.id));
  const chosen = new Set(selected);
  for (const member of roster) {
    if (listed.has(member.id) || !chosen.has(member.id)) continue;
    options.push({
      value: member.id,
      label:
        member.active === false
          ? `${personLabel(member)} ${inactiveSuffix}`
          : personLabel(member),
    });
  }
  return options;
}

/**
 * The «obecnie: {team}» hint of a planista option: shown when he is in a team
 * other than the edited one (`teamId`); when creating (`teamId = null`) — when
 * he is in any team. `null` — no hint.
 */
export function plannerOtherTeam(
  planner: Pick<LookupPlannerDto, 'team'>,
  teamId: string | null,
): string | null {
  if (!planner.team || planner.team.id === teamId) return null;
  return planner.team.name;
}

/**
 * The teams of the «także w: {teams}» hint of a dyspozytor option (T3,
 * §7.9.21): every team he is in except the edited one (`teamId`); when
 * creating (`teamId = null`) — all of them. Inactive teams count (the
 * membership exists). The api's order is kept (by name). `[]` — no hint.
 */
export function dispatcherOtherTeams(
  dispatcher: Pick<LookupDispatcherDto, 'teams'>,
  teamId: string | null,
): string[] {
  // `?? []` — an api from before T3 sends rows without `teams`.
  return (dispatcher.teams ?? [])
    .filter((team) => team.id !== teamId)
    .map((team) => team.name);
}

export interface PlannerMove {
  id: string;
  /** `name ?? login`. */
  name: string;
  /** The team he leaves on save. */
  team: string;
}

/**
 * The lines of the planista-move box under «Planiści»: every SELECTED planista
 * who is in another team right now (he moves to the edited team on save), in
 * selection order. Empty while the lookup loads, and for a selected id the
 * lookup does not list (an inactive roster member — he is already in this team).
 */
export function plannerMoves(
  lookup: readonly LookupPlannerDto[] | undefined,
  teamId: string | null,
  selected: readonly string[],
): PlannerMove[] {
  if (!lookup) return [];
  const byId = new Map(lookup.map((planner) => [planner.id, planner]));
  const moves: PlannerMove[] = [];
  for (const id of new Set(selected)) {
    const planner = byId.get(id);
    if (!planner) continue;
    const team = plannerOtherTeam(planner, teamId);
    if (team === null) continue;
    moves.push({ id, name: personLabel(planner), team });
  }
  return moves;
}

/** True when `next` holds a different set of ids than `initial` (order and repeats ignored). */
export function rosterChanged(
  initial: readonly string[],
  next: readonly string[],
): boolean {
  const before = new Set(initial);
  const after = new Set(next);
  if (before.size !== after.size) return true;
  for (const id of before) if (!after.has(id)) return true;
  return false;
}

/**
 * The roster keys of a `PATCH /teams/:id` body: each roster is sent only when
 * the admin changed it (the key is a FULL replacement; an absent key leaves the
 * roster untouched). Sending an untouched roster would
 *   - 422 a plain rename of a team that holds a deactivated member (the api
 *     accepts active users only, retained ones included), and
 *   - silently pull back a planista another admin moved away meanwhile.
 */
export function teamRosterPatch(
  team: { dispatchers: readonly { id: string }[]; planners: readonly { id: string }[] },
  values: { dispatcherIds: string[]; plannerIds: string[] },
): Pick<UpdateTeamDto, 'dispatcherIds' | 'plannerIds'> {
  const patch: Pick<UpdateTeamDto, 'dispatcherIds' | 'plannerIds'> = {};
  if (rosterChanged(team.dispatchers.map((m) => m.id), values.dispatcherIds)) {
    patch.dispatcherIds = values.dispatcherIds;
  }
  if (rosterChanged(team.planners.map((m) => m.id), values.plannerIds)) {
    patch.plannerIds = values.plannerIds;
  }
  return patch;
}
