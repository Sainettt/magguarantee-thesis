'use client';

// docs/14 §7.9.22 A (stage A, 2026-11-13) — the «Planista» picker of the
// vehicle form, in its two editable faces (`vehiclePlannerFieldMode`):
//
//   `choose`      — create (standalone, onboarding wizard, locked carrier):
//                   the empty trigger «Wybierz…» (`''`) · «Bez planisty (na
//                   razie)» · planiści, `*` — an answer is required, «na razie
//                   brak» IS one;
//   `firstAssign` — A6, edit of a vehicle WITHOUT a planista: «Bez planisty
//                   (na razie)» (the current state) · planiści, no `*`. Picking
//                   one is the first assignment — sticky, later changes only
//                   by a transfer request (docs/29).
//
// Both carry the same hint `transfers.form.createHint` («Późniejsza zmiana
// planisty wymaga wniosku i zatwierdzenia.»). The vehicle WITH a planista
// (A5) renders <VehiclePlannerLockedField> instead (§17.2.2).
//
// docs/41 stage 4 (docs/14 §26) — a `<SearchSelect>` through an RHF
// `Controller`, no longer a native <select>:
//   • «Bez planisty (na razie)» (`ASSIGNMENT_NONE`) is the PINNED row — on top,
//     never filtered (SS3); «Wybierz…» is the empty trigger, not a row;
//   • a planista row — name, «login · zespół X» / «bez zespołu», «Lider»
//     (`plannerOptions`, §26.7); the team name is searched too;
//   • the value changes only on a pick (SS2), so `onPlannerChange` — the
//     «Zespół» follow-up of the form — runs only then;
//   • a restored draft id needs no re-mount: it sits in the form, the trigger
//     reads «Ładowanie…» until the planiści arrive, then the name.
//
// A <FormItem>, so it slots into the form's <FormGrid> subgrid.

import { useTranslations } from 'next-intl';
import { useMemo } from 'react';
import { Controller, type Control } from 'react-hook-form';
import type { CreateVehicleDto, LookupPlannerDto } from '@magguarantee/shared';

import {
  FormDescription,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/forms/Form';
import { Badge } from '@/components/ui/Badge';
import { SearchSelect, type SearchSelectOption } from '@/components/ui/SearchSelect';
import { plannerOptions } from '@/lib/search/options/plannerOption';
import { ASSIGNMENT_NONE } from '@/lib/vehicles/vehicleAssignmentForm';

const FIELD_ID = 'vehicle-plannerId';
/** The trigger is named «{label}, {value}» (§26.5) — a bare <FormLabel> sets it itself. */
const LABEL_ID = 'vehicle-plannerId-label';
const HINT_ID = 'vehicle-plannerId-hint';
const ERROR_ID = 'vehicle-plannerId-error';

export interface VehiclePlannerFieldProps {
  mode: 'choose' | 'firstAssign';
  /** `vehicles.fields.planner` — «Planista». */
  label: string;
  /** `/lookups/planisci` (active planiści); `undefined` while loading. */
  planners: readonly LookupPlannerDto[] | undefined;
  /** The planiści did not load (and none are cached) — «Spróbuj ponownie». */
  plannersFailed?: boolean;
  onRetryPlanners?: () => void;
  /** The vehicle form's `control` — the field is `plannerId`. */
  control: Control<CreateVehicleDto>;
  /**
   * After a pick (never for the value already picked) — §7.9.20 A: another
   * planista, another «Zespół» face.
   */
  onPlannerChange: (plannerValue: string) => void;
  /** The «choose an answer» error (`plannerChoiceRequired`). */
  error?: string;
  /** Extra `aria-describedby` id(s) — the form-wide assignment warning. */
  describedBy?: string;
  /**
   * The `*` — default: `choose` only. A create in the data-fill mode passes
   * `false`: «Wybierz…» left as it is = «Bez planisty» (docs/14 §19.12.9 W7).
   */
  required?: boolean;
}

export default function VehiclePlannerField({
  mode,
  label,
  planners,
  plannersFailed = false,
  onRetryPlanners,
  control,
  onPlannerChange,
  error,
  describedBy,
  required,
}: VehiclePlannerFieldProps) {
  const t = useTranslations('vehicles');
  const tSearch = useTranslations('searchSelect');
  const tRoot = useTranslations();
  const describedByIds = [error ? ERROR_ID : HINT_ID, describedBy].filter(Boolean).join(' ');

  // Memoized: the picker caches the search texts by the array's identity.
  const options = useMemo<SearchSelectOption[]>(
    () => [
      { value: ASSIGNMENT_NONE, label: t('fields.plannerNone'), pinned: true },
      ...plannerOptions(planners ?? [], {
        team: (team) => tSearch('plannerTeam', { team }),
        noTeam: tSearch('plannerNoTeam'),
        liderBadge: <Badge variant="muted">{tSearch('liderBadge')}</Badge>,
      }),
    ],
    [planners, t, tSearch],
  );

  return (
    <FormItem>
      <FormLabel id={LABEL_ID} htmlFor={FIELD_ID} required={required ?? mode === 'choose'}>
        {label}
      </FormLabel>
      <Controller
        control={control}
        name="plannerId"
        render={({ field }) => (
          <SearchSelect
            ref={field.ref}
            id={FIELD_ID}
            labelId={LABEL_ID}
            value={field.value ?? ''}
            onChange={(value) => {
              field.onChange(value);
              onPlannerChange(value);
            }}
            onBlur={field.onBlur}
            options={options}
            placeholder={t('fields.choosePlaceholder')}
            searchPlaceholder={tSearch('plannerSearch')}
            loading={planners === undefined && !plannersFailed}
            error={plannersFailed && planners === undefined}
            onRetry={onRetryPlanners}
            invalid={Boolean(error)}
            describedBy={describedByIds}
          />
        )}
      />
      {error ? (
        <FormMessage id={ERROR_ID}>{error}</FormMessage>
      ) : (
        <FormDescription id={HINT_ID}>{tRoot('transfers.form.createHint')}</FormDescription>
      )}
    </FormItem>
  );
}

export { VehiclePlannerField };
