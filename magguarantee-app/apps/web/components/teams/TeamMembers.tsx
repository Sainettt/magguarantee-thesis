'use client';

// Phase 11 — <TeamMembers> (docs/14-design-system.md §7.9).
//
// The SINGLE source of truth for rendering a team's identity (name chip) and
// one of its rosters, wherever a team is shown across the app (§7.9.6). It
// replaces ad-hoc "list the dispatchers inline" markup so the states (members /
// empty roster / inactive team / inactive member) look identical everywhere.
//
// 2026-10-29 — a team carries ONE identifier, `name` («Nazwa zespołu»); the
// former `code` chip + optional `name` pair collapsed into a single name chip
// (`showCode` → `showName`, same dedup rule).
//
// 2026-11-12 (T1, §7.9.14) — a team is company-wide with TWO rosters:
// `roster="dispatchers"` (default — every existing call) or `"planners"`;
// `showIdentity={false}` drops the identity line for the «Zespoły» table cells
// (name and status sit in their own columns there); `collapseAfter` folds a
// long roster behind «+N więcej». A member flagged `active: false` (the team
// DTOs carry the flag; the vehicle-embedded team does not) is marked
// «(nieaktywny)».
//
// FIELD NOTE: a team member carries a single nullable `name` plus a `login`
// (NOT firstName/lastName — the §7.9.5 doc predates the final DTO). The display
// label and the avatar initials both derive from `name ?? login`.
//
// NO NEW DESIGN TOKENS — everything composes the existing palette/radius/type/
// spacing (`bg-input`, `text-text`, `text-text-sub`, the `muted` Badge for the
// inactive treatment, the §3.5 soft-warning recipe for the empty-team box).

import { AlertTriangle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useId, useState, type KeyboardEvent, type MouseEvent } from 'react';
import type { TeamDispatcherDto } from '@magguarantee/shared';

import { TeamNameChip } from '@/components/teams/TeamNameChip';
import { Badge } from '@/components/ui/Badge';
import { InitialsAvatar } from '@/components/ui/InitialsAvatar';
import { collapseMembers } from '@/lib/teams/collapseMembers';
import { personLabel } from '@/lib/teams/teamRoster';
import { cn } from '@/lib/utils';

/**
 * A team member — `{ id, name, login }` (name is nullable), plus `active` where
 * the DTO carries it (`TeamDto`, `LookupTeamDto`; not `Vehicle.dispatchTeam`).
 */
export type TeamMember = TeamDispatcherDto & { active?: boolean };

/**
 * The team identity + rosters fed to <TeamMembers> — `Vehicle.dispatchTeam`,
 * `LookupTeamDto` or `TeamDto`. `planners` is optional: a host without it
 * renders `roster="planners"` as an empty roster.
 */
export interface TeamMembersTeam {
  name: string;
  active: boolean;
  dispatchers: readonly TeamMember[];
  planners?: readonly TeamMember[];
}

export type TeamRoster = 'dispatchers' | 'planners';

export interface TeamMembersProps {
  team: TeamMembersTeam;
  /** Which roster to draw. Default `dispatchers`. */
  roster?: TeamRoster;
  /** `chips` (default) — wrap row of member tokens. `list` — stacked rows. */
  variant?: 'chips' | 'list';
  /** `md` (default) — modals/panels/admin. `sm` — inline previews/tight cells. */
  size?: 'sm' | 'md';
  /**
   * `true` (default) — render the name chip. A host that already prints the
   * team name in its own row/header may pass `false` to dedup. The inactive
   * badge still renders either way, so the state is never hidden (§7.9.5).
   */
  showName?: boolean;
  /**
   * `false` — no identity line at all (neither the name chip nor the inactive
   * badge). ONLY for the «Zespoły» table cells, whose row already prints the
   * name and the status in their own columns (§7.9.14). The inactive dim stays.
   */
  showIdentity?: boolean;
  /**
   * Fold a long roster: more than `collapseAfter + 1` members show the first
   * `collapseAfter` plus a «+N więcej» toggle (never «+1»). Unset — no folding.
   */
  collapseAfter?: number;
  className?: string;
}

/** Keeps a click / Enter / Space on an inner control from reaching a clickable host row. */
function stopRowActivation(e: MouseEvent | KeyboardEvent) {
  if ('key' in e && e.key !== 'Enter' && e.key !== ' ') return;
  e.stopPropagation();
}

export function TeamMembers({
  team,
  roster = 'dispatchers',
  variant = 'chips',
  size = 'md',
  showName = true,
  showIdentity = true,
  collapseAfter,
  className,
}: TeamMembersProps) {
  const t = useTranslations('team');
  const listId = useId();
  const [expanded, setExpanded] = useState(false);

  const members =
    roster === 'planners' ? (team.planners ?? []) : team.dispatchers;
  const isPlanners = roster === 'planners';
  const isSm = size === 'sm';
  const isInactive = team.active === false;
  const isEmpty = members.length === 0;
  const hasIdentityLine = showIdentity && (showName || isInactive);

  const { visible, hiddenCount } = collapseMembers(members, collapseAfter);
  const isCollapsible = hiddenCount > 0;
  const shown = isCollapsible && !expanded ? visible : members;

  const listAria = isPlanners
    ? t('plannersAria', { name: team.name })
    : t('membersAria', { name: team.name });

  // No identity line (host prints the name, team active) → no stray top gap.
  const memberGap = hasIdentityLine ? 'mt-2' : '';
  const textSize = isSm ? 'text-xs' : 'text-sm';

  /** Name + the «(nieaktywny)» mark of a deactivated member (avatar unchanged). */
  const memberName = (member: TeamMember, nameClass: string) => {
    const memberInactive = member.active === false;
    return (
      <>
        <span
          className={cn(
            'truncate',
            nameClass,
            textSize,
            memberInactive ? 'text-text-sub' : 'text-text',
          )}
        >
          {personLabel(member)}
        </span>
        {memberInactive && (
          <span className="shrink-0 text-xs text-text-sub">
            {t('memberInactive')}
          </span>
        )}
      </>
    );
  };

  return (
    <div className={cn('min-w-0', className)}>
      {/* ── Identity line: name chip + inactive badge ── */}
      {/* The badge sits OUTSIDE the dimmed chip so it stays full-contrast. */}
      {hasIdentityLine && (
        <div className="flex flex-wrap items-center gap-2">
          {showName && (
            <TeamNameChip name={team.name} size={size} inactive={isInactive} />
          )}
          {isInactive && (
            <Badge variant="muted">{t('inactiveBadge')}</Badge>
          )}
        </div>
      )}

      {/* ── Member area ── */}
      {isEmpty && isPlanners ? (
        // A team without planiści is fine — a neutral line, no warning.
        <p className={cn('text-text-sub', textSize, memberGap)}>
          {t('emptyPlanners')}
        </p>
      ) : isEmpty ? (
        // Amber soft-warning box: nobody steers this team's vehicles. EXEMPT
        // from the inactive dim — `opacity-100` counters any inherited dim so
        // it always clears AA (§7.9.3).
        <div
          className={cn(
            'inline-flex items-center gap-1.5 rounded-md border border-warning/40 bg-warning/10 px-2 py-1 text-xs font-bold text-warning opacity-100',
            memberGap,
          )}
        >
          <AlertTriangle size={12} aria-hidden="true" />
          {t('emptyMembers')}
        </div>
      ) : variant === 'list' ? (
        <ul
          id={listId}
          className={cn('flex flex-col gap-1.5', memberGap, isInactive && 'opacity-70')}
          aria-label={listAria}
        >
          {shown.map((member) => (
            <li key={member.id} className="flex min-w-0 items-center gap-2">
              <InitialsAvatar name={personLabel(member)} size={size} />
              {memberName(member, '')}
            </li>
          ))}
        </ul>
      ) : (
        <div
          id={listId}
          role="list"
          aria-label={listAria}
          className={cn('flex flex-wrap gap-2', memberGap, isInactive && 'opacity-70')}
        >
          {shown.map((member) => (
            <span
              key={member.id}
              role="listitem"
              className="inline-flex items-center gap-1.5 rounded-full bg-input/60 py-1 pl-1 pr-2.5"
            >
              <InitialsAvatar name={personLabel(member)} size={size} />
              {memberName(member, 'max-w-[14ch]')}
            </span>
          ))}
        </div>
      )}

      {/* ── «+N więcej» / «Zwiń» ── local state only; the click must not open
          the host row (the «Zespoły» table opens the TeamSheet on a row click). */}
      {!isEmpty && isCollapsible && (
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={listId}
          onClick={(e) => {
            stopRowActivation(e);
            setExpanded((v) => !v);
          }}
          onKeyDown={stopRowActivation}
          className="mt-1 rounded-sm text-xs font-semibold text-brand hover:underline focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-brand/25"
        >
          {expanded ? t('showLess') : t('showMore', { count: hiddenCount })}
        </button>
      )}
    </div>
  );
}
