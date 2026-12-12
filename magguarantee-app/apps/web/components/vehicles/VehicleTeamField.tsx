'use client';

// docs/14 §7.9.20 A — the «Zespół» cell of the vehicle create / edit form
// (Teams T2, 2026-11-13). A vehicle belongs to its planista's ACTIVE team; the
// face comes from `vehicleTeamField` (lib/vehicles/vehicleTeamField.ts):
//
//   Z1 `pickPlanner` — §6.5.13 Tier A locked input «—» + lock line
//                      `teamPickPlannerFirst`;
//   Z2 `fromPlanner` — locked input with the planista's team + lock line
//                      `teamFromPlanner` + the dispatcher preview (the same
//                      <TeamMembers> chips as before; an empty roster keeps the
//                      amber box);
//   Z3 / Z4 `manual` — the <SearchSelect> of every team (an inactive one with
//                      the muted «nieaktywny» badge), required, a hint why it
//                      is manual, the preview of the picked team;
//   `noPlanner`      — the same picker for a vehicle without a planista
//                      (§7.9.22 A2 / A6), hint `teamNoPlannerHint`;
//   `loading`        — the planiści lookup has not answered: a skeleton (the
//                      face itself is not known yet).
//
// §7.9.22 A (stage A, 2026-11-13): every manual picker offers «Bez zespołu (na
// razie)» (`ASSIGNMENT_NONE`). docs/41 stage 5a (docs/14 §26): it is the
// PINNED row (SS3); «Wybierz…» is the empty trigger of a create (`''`), not a
// row — an edit always holds an answer. The value changes only on a pick
// (SS2); a restored draft or a prefilled team needs no re-mount — the trigger
// reads «Ładowanie…» until the teams arrive. `describedBy` adds the form-wide
// «bez przypisania» warning to the control's description while it is shown.
//
// The locked faces do not bind `dispatchTeamId` (nothing to type); the form's
// resolver puts the planista's team into the body (`vehicleTeamSubmitValue`).
// A <FormItem>, so it slots into the form's <FormGrid> subgrid (label band +
// control band) like its neighbours.

import { Lock } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';
import { Controller, type Control } from 'react-hook-form';
import type { CreateVehicleDto, LookupTeamDto } from '@magguarantee/shared';

import {
  FormDescription,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/forms/Form';
import { TeamMembers } from '@/components/teams/TeamMembers';
import { Badge } from '@/components/ui/Badge';
import { Input } from '@/components/ui/Input';
import { SearchSelect, type SearchSelectOption } from '@/components/ui/SearchSelect';
import { Skeleton } from '@/components/ui/Skeleton';
import { joinDescribedBy } from '@/lib/forms/describedBy';
import { teamOptions } from '@/lib/search/options/teamOption';
import { ASSIGNMENT_NONE } from '@/lib/vehicles/vehicleAssignmentForm';
import type { VehicleTeamField as VehicleTeamFieldState } from '@/lib/vehicles/vehicleTeamField';

const FIELD_ID = 'vehicle-dispatchTeamId';
/** The trigger is named «{label}, {value}» (§26.5) — a bare <FormLabel> sets it itself. */
const LABEL_ID = 'vehicle-dispatchTeamId-label';
const HINT_ID = 'vehicle-dispatchTeamId-hint';
const ERROR_ID = 'vehicle-dispatchTeamId-error';

export interface VehicleTeamFieldProps {
  field: VehicleTeamFieldState;
  /** `vehicles.fields.dispatchTeam` — «Zespół». */
  label: string;
  /** `/lookups/teams` (the picker's options and the dispatcher previews). */
  teams: readonly LookupTeamDto[] | undefined;
  /** The form's current `dispatchTeamId` — the manual picker's preview. */
  selectedTeamId: string | null | undefined;
  /** The vehicle form's `control` — `dispatchTeamId` is bound only in the manual faces. */
  control: Control<CreateVehicleDto>;
  /** RHF error of `dispatchTeamId` — shown only where the operator can fix it. */
  error?: string;
  /** Extra `aria-describedby` id(s) — the form-wide assignment warning. */
  describedBy?: string;
  /**
   * The `*` of the manual picker (default `true`). A create in the data-fill
   * mode passes `false`: «Wybierz…» left as it is = «Bez zespołu» (docs/14
   * §19.12.9 W7).
   */
  required?: boolean;
}

export default function VehicleTeamField({
  field,
  label,
  teams,
  selectedTeamId,
  control,
  error,
  describedBy,
  required = true,
}: VehicleTeamFieldProps) {
  const t = useTranslations('vehicles');
  const tCommon = useTranslations('common');

  // Memoized: the picker caches the search texts by the array's identity.
  const options = useMemo<SearchSelectOption[]>(
    () => [
      { value: ASSIGNMENT_NONE, label: t('fields.teamNone'), pinned: true },
      ...teamOptions(teams ?? [], {
        inactiveBadge: <Badge variant="muted">{tCommon('inactive')}</Badge>,
      }),
    ],
    [teams, t, tCommon],
  );

  if (field.kind === 'pickPlanner' || field.kind === 'fromPlanner') {
    const lookupTeam =
      field.kind === 'fromPlanner'
        ? (teams ?? []).find((team) => team.id === field.team.id) ?? null
        : null;
    return (
      <FormItem>
        {/* No «*»: nothing to fill in — the team follows the planista. */}
        <FormLabel htmlFor={FIELD_ID}>{label}</FormLabel>
        <div className="relative">
          <Input
            id={FIELD_ID}
            readOnly
            tabIndex={-1}
            aria-readonly="true"
            aria-describedby={joinDescribedBy(HINT_ID, describedBy)}
            value={field.kind === 'fromPlanner' ? field.team.name : '—'}
            className="bg-input/40 pr-9 font-semibold text-text-sub cursor-not-allowed focus:border-border focus:ring-0"
          />
          <Lock
            aria-hidden
            className="pointer-events-none absolute right-3 top-1/2 size-3.5 -translate-y-1/2 text-text-sub/70"
          />
        </div>
        <FormDescription className="flex items-center gap-1">
          <Lock aria-hidden className="size-3 shrink-0" />
          <span id={HINT_ID}>
            {field.kind === 'fromPlanner'
              ? t('fields.teamFromPlanner')
              : t('fields.teamPickPlannerFirst')}
          </span>
        </FormDescription>
        {lookupTeam && (
          <TeamMembers team={lookupTeam} variant="chips" size="sm" showName={false} />
        )}
      </FormItem>
    );
  }

  if (field.kind === 'loading') {
    return (
      <FormItem>
        <FormLabel htmlFor={FIELD_ID}>{label}</FormLabel>
        <Skeleton className="h-10 w-full rounded-[10px]" />
        {error && <FormMessage id={ERROR_ID}>{error}</FormMessage>}
      </FormItem>
    );
  }

  // Z3 / Z4 / no planista — manual choice; «Bez zespołu» is an answer (pinned).
  const selectedTeam = (teams ?? []).find((team) => team.id === selectedTeamId) ?? null;
  const hint =
    field.kind === 'noPlanner'
      ? t('fields.teamNoPlannerHint')
      : field.inactiveTeam !== null
        ? t('fields.teamManualHintInactive', { team: field.inactiveTeam })
        : t('fields.teamManualHint');
  return (
    <FormItem>
      <FormLabel id={LABEL_ID} htmlFor={FIELD_ID} required={required}>
        {label}
      </FormLabel>
      <Controller
        control={control}
        name="dispatchTeamId"
        // `rhf` — not to shadow the `field` prop (the Z-face).
        render={({ field: rhf }) => (
          <SearchSelect
            ref={rhf.ref}
            id={FIELD_ID}
            labelId={LABEL_ID}
            value={rhf.value ?? ''}
            onChange={rhf.onChange}
            onBlur={rhf.onBlur}
            options={options}
            placeholder={t('fields.choosePlaceholder')}
            loading={teams === undefined}
            invalid={Boolean(error)}
            describedBy={joinDescribedBy(error ? ERROR_ID : HINT_ID, describedBy)}
          />
        )}
      />
      {error ? (
        <FormMessage id={ERROR_ID}>{error}</FormMessage>
      ) : (
        <FormDescription id={HINT_ID}>{hint}</FormDescription>
      )}
      {selectedTeam && <TeamMembers team={selectedTeam} variant="chips" size="sm" />}
    </FormItem>
  );
}

export { VehicleTeamField };
