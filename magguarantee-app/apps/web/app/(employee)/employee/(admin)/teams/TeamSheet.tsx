'use client';

// Phase 11 — Create / edit drawer for a team. Mode is implicit:
//   - `team === null` → create (POST /teams)
//   - `team` set      → edit  (PATCH /teams/:id)
//
// Fields (docs/14 §7.9.15): `name` («Nazwa zespołu» — the team's single
// identifier: required, unique, free-form; validated by the shared
// `CreateTeamSchema`), the two rosters — `dispatcherIds` («Dyspozytorzy») and
// `plannerIds` («Planiści», 2026-11-12) — each a <MultiSelect>, then `active`.
//
// Rosters on save. Create sends both. Edit sends a roster only when the admin
// changed it (`teamRosterPatch`): its key is a FULL replacement server-side, and
// re-sending an untouched roster would 422 a rename of a team with a
// deactivated member and could pull back a planista moved away meanwhile.
//
// A planista is in exactly one team: picking one from another team MOVES him
// here on save. The list says so per option («obecnie: {team}»), and a soft
// warning under the field lists every pending move (`aria-live`). A dispatcher
// may be in several teams (T3, 2026-11-13, docs/14 §7.9.21): picking him keeps
// his other teams, removing him takes him off THIS team only — so no move box
// for dispatchers, just «także w: {teams}» under an option of one who is in
// other teams. A roster member the lookup does not list (a deactivated user)
// stays a removable chip «{name} (nieaktywny)» and cannot be added back.
//
// T2 (2026-11-13, docs/14 §7.9.20 B / C) — a vehicle follows its planista's
// ACTIVE team, so a save that brings planiści into an active team moves their
// vehicles. «Zapisz» first asks the read-only `POST /teams/planner-impact`
// with a body mirroring the save (`plannerImpactRequest`; skipped when the
// body itself rules a move out — the team saved inactive, a new team without
// planiści): an empty answer saves at once; a non-empty one opens a
// <ConfirmDialog> over the Sheet with a line per planista × source team
// («Anuluj» — back to the Sheet, nothing written; «Zapisz i przenieś» — the
// SAME body is saved); a failed preview toasts and saves nothing. Under the
// move box: `plannerRemoved` per planista taken off (his vehicles stay in this
// team) and `inactiveNoMove` while «Aktywny» is off.

import { zodResolver } from '@hookform/resolvers/zod';
import { AlertTriangle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { toast } from 'sonner';
import {
  CreateTeamSchema,
  UpdateTeamSchema,
  type CreateTeamDto,
  type LookupDispatcherDto,
  type LookupPlannerDto,
  type TeamDto,
  type UpdateTeamDto,
} from '@magguarantee/shared';

import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { Input } from '@/components/ui/Input';
import { MultiSelect } from '@/components/ui/MultiSelect';
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/Sheet';
import { FormField } from '@/components/forms/Form';
import { useFormDraft } from '@/lib/hooks/useFormDraft';
import { useDyspozytorzy, usePlanisci } from '@/lib/hooks/useLookups';
import { useReseedOnOpen } from '@/lib/hooks/useReseedOnOpen';
import {
  useCreateTeam,
  useTeamPlannerImpactPreview,
  useUpdateTeam,
} from '@/lib/hooks/useTeams';
import { SUPPRESS_GLOBAL_ERROR } from '@/lib/query/globalErrors';
import {
  buildRosterOptions,
  dispatcherOtherTeams,
  plannerMoves,
  plannerOtherTeam,
  teamRosterPatch,
} from '@/lib/teams/teamRoster';
import {
  moveLines,
  needsMoveConfirmation,
  plannerImpactRequest,
  plannerRemovals,
  showInactiveNoMove,
  type MoveLine,
} from '@/lib/teams/teamVehicleMoves';

const DRAFT_KEY = 'draft:teams:new';

/** One save, fixed at «Zapisz» — the confirm dialog saves exactly this body. */
type SaveOp =
  | { kind: 'create'; body: CreateTeamDto }
  | { kind: 'update'; id: string; body: UpdateTeamDto };

/** A save waiting for «Zapisz i przenieś» (§7.9.20 B). */
interface PendingMove {
  op: SaveOp;
  /** The team name the dialog and the success toast print (the saved one). */
  teamName: string;
  lines: MoveLine[];
}

interface Props {
  open: boolean;
  team: TeamDto | null;
  onClose: () => void;
}

type FormValues = {
  name: string;
  active: boolean;
  dispatcherIds: string[];
  plannerIds: string[];
};

function getDefaults(): FormValues {
  return { name: '', active: true, dispatcherIds: [], plannerIds: [] };
}

const NO_MEMBERS: TeamDto['planners'] = [];

export function TeamSheet({ open, team, onClose }: Props) {
  const t = useTranslations('teams');
  const tTeam = useTranslations('team');
  const tCommon = useTranslations('common');
  const tMs = useTranslations('multiSelect');
  const isEdit = team !== null;
  const teamId = team?.id ?? null;

  const dyspozytorzyQ = useDyspozytorzy();
  const planisciQ = usePlanisci();

  const form = useForm<FormValues>({
    resolver: zodResolver(
      isEdit ? UpdateTeamSchema : CreateTeamSchema,
    ) as never,
    defaultValues: getDefaults(),
  });

  // Persist create-mode drafts. `sanitize` drops any stale key no longer in the
  // form shape (e.g. the pre-2026-10-29 `code`) so a strict-schema reject can't
  // be triggered by an old draft, and fills a key an older draft lacks (e.g.
  // `plannerIds`, 2026-11-12) — the draft is `form.reset()` as a whole.
  const draft = useFormDraft(form, DRAFT_KEY, {
    enabled: !isEdit,
    sanitize: (raw) => {
      const defaults = getDefaults();
      const allowed = new Set(Object.keys(defaults));
      return {
        ...defaults,
        ...Object.fromEntries(
          Object.entries(raw).filter(([k]) => allowed.has(k)),
        ),
      } as FormValues;
    },
  });

  // Seed on open / another team only — a live refetch of the same team must
  // not wipe what is being typed (docs/35 п. 30).
  useReseedOnOpen(open, [team?.id ?? null], () => {
    if (isEdit && team) {
      form.reset({
        name: team.name,
        active: team.active,
        dispatcherIds: team.dispatchers.map((d) => d.id),
        plannerIds: team.planners.map((p) => p.id),
      });
    } else {
      form.reset(getDefaults());
      draft.hydrate();
    }
  });

  // Awaited in try/catch below — the global error toast stays out of it.
  const createM = useCreateTeam({ meta: SUPPRESS_GLOBAL_ERROR });
  const updateM = useUpdateTeam({ meta: SUPPRESS_GLOBAL_ERROR });
  const previewM = useTeamPlannerImpactPreview();

  const [pendingMove, setPendingMove] = useState<PendingMove | null>(null);
  useEffect(() => {
    if (!open) setPendingMove(null);
  }, [open]);

  /**
   * Writes `op`. Rejects after the error toast (the confirm dialog then stays
   * open; the Sheet keeps its fields either way); on success toasts — the
   * move wording when vehicles were confirmed to move — and closes the Sheet.
   */
  async function runSave(op: SaveOp, teamName: string, moved: boolean): Promise<void> {
    try {
      if (op.kind === 'update') {
        await updateM.mutateAsync({ id: op.id, body: op.body });
      } else {
        await createM.mutateAsync(op.body);
        draft.clear();
        form.reset(getDefaults());
      }
    } catch (err) {
      toast.error(tCommon('errorGeneric'));
      throw err;
    }
    toast.success(
      moved ? t('moveVehicles.success', { team: teamName }) : tCommon('saved'),
    );
    onClose();
  }

  const onSubmit = form.handleSubmit(async (values) => {
    const name = values.name.trim();
    const base = { name, active: values.active };
    const op: SaveOp =
      isEdit && team
        ? {
            kind: 'update',
            id: team.id,
            body: { ...base, ...teamRosterPatch(team, values) },
          }
        : {
            kind: 'create',
            body: {
              ...base,
              dispatcherIds: values.dispatcherIds,
              plannerIds: values.plannerIds,
            },
          };

    // §7.9.20 B — ask what the save would move before writing anything.
    const request = plannerImpactRequest(op.kind === 'update' ? op.id : null, op.body);
    if (request !== null) {
      let impact;
      try {
        impact = await previewM.mutateAsync(request);
      } catch {
        toast.error(t('moveVehicles.previewError'));
        return;
      }
      if (needsMoveConfirmation(impact)) {
        setPendingMove({ op, teamName: name, lines: moveLines(impact) });
        return;
      }
    }
    await runSave(op, name, false).catch(() => undefined);
  });

  const submitting = previewM.isPending || createM.isPending || updateM.isPending;
  const errs = form.formState.errors;

  const selectedDispatchers = useWatch({ control: form.control, name: 'dispatcherIds' });
  const selectedPlanners = useWatch({ control: form.control, name: 'plannerIds' });
  const watchedName = useWatch({ control: form.control, name: 'name' });
  const watchedActive = useWatch({ control: form.control, name: 'active' });
  const inactiveSuffix = tTeam('memberInactive');

  // Dispatcher options — «także w: {teams}» under one who is in other teams
  // (T3, §7.9.21). Informational only: saving never takes him out of them.
  const dispatcherOptions = useMemo(
    () =>
      buildRosterOptions<LookupDispatcherDto>({
        lookup: dyspozytorzyQ.data,
        roster: team?.dispatchers ?? NO_MEMBERS,
        selected: selectedDispatchers ?? [],
        inactiveSuffix,
        describe: (dispatcher) => {
          const others = dispatcherOtherTeams(dispatcher, teamId);
          return others.length === 0
            ? undefined
            : t('fields.dispatcherAlsoIn', { teams: others.join(', ') });
        },
      }),
    [dyspozytorzyQ.data, team, teamId, selectedDispatchers, inactiveSuffix, t],
  );

  // Planista options — «obecnie: {team}» under one who is in another team.
  const plannerOptions = useMemo(
    () =>
      buildRosterOptions<LookupPlannerDto>({
        lookup: planisciQ.data,
        roster: team?.planners ?? NO_MEMBERS,
        selected: selectedPlanners ?? [],
        inactiveSuffix,
        describe: (planner) => {
          const other = plannerOtherTeam(planner, teamId);
          return other === null
            ? undefined
            : t('fields.plannerCurrentTeam', { team: other });
        },
      }),
    [planisciQ.data, team, teamId, selectedPlanners, inactiveSuffix, t],
  );

  const moves = useMemo(
    () => plannerMoves(planisciQ.data, teamId, selectedPlanners ?? []),
    [planisciQ.data, teamId, selectedPlanners],
  );

  // §7.9.20 C — planiści taken off this team keep their vehicles here.
  const removals = useMemo(
    () =>
      team
        ? plannerRemovals(team.planners, planisciQ.data, team.id, selectedPlanners ?? [])
        : [],
    [team, planisciQ.data, selectedPlanners],
  );
  const removalTeamName = watchedName?.trim() || team?.name || '';
  // §7.9.20 B — saved inactive: no vehicle moves until it is activated.
  const inactiveNoMove = showInactiveNoMove(watchedActive !== false, selectedPlanners ?? []);

  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent>
        <form onSubmit={onSubmit} className="flex min-h-0 flex-1 flex-col">
          <SheetHeader>
            <SheetTitle>{isEdit ? t('editTeam') : t('newTeam')}</SheetTitle>
            <SheetDescription>
              {isEdit ? team?.name : null}
            </SheetDescription>
          </SheetHeader>

          <SheetBody>
            <div className="space-y-4">
              <FormField
                label={t('fields.name')}
                required
                error={errs.name?.message}
                htmlFor="team-name"
              >
                <Input id="team-name" {...form.register('name')} />
              </FormField>

              <FormField
                label={t('fields.dispatchers')}
                error={errs.dispatcherIds?.message}
                htmlFor="team-dispatchers"
                description={t('fields.dispatchersHint')}
              >
                <Controller
                  name="dispatcherIds"
                  control={form.control}
                  render={({ field }) => (
                    <MultiSelect
                      id="team-dispatchers"
                      options={dispatcherOptions}
                      value={field.value}
                      onChange={field.onChange}
                      onBlur={field.onBlur}
                      disabled={dyspozytorzyQ.isLoading}
                      placeholder={t('fields.dispatchersPlaceholder')}
                      searchPlaceholder={tCommon('search')}
                      emptyText={t('fields.dispatchersEmpty')}
                      removeAriaLabel={(label) =>
                        tMs('removeAria', { name: label })
                      }
                      selectionSummary={(count) =>
                        t('fields.dispatchersSelected', { count })
                      }
                    />
                  )}
                />
              </FormField>

              <div>
                <FormField
                  label={t('fields.planners')}
                  error={errs.plannerIds?.message}
                  htmlFor="team-planners"
                  description={t('fields.plannersHint')}
                >
                  <Controller
                    name="plannerIds"
                    control={form.control}
                    render={({ field }) => (
                      <MultiSelect
                        id="team-planners"
                        options={plannerOptions}
                        value={field.value}
                        onChange={field.onChange}
                        onBlur={field.onBlur}
                        disabled={planisciQ.isLoading}
                        placeholder={t('fields.plannersPlaceholder')}
                        searchPlaceholder={tCommon('search')}
                        emptyText={t('fields.plannersEmpty')}
                        removeAriaLabel={(label) =>
                          tMs('removeAria', { name: label })
                        }
                        selectionSummary={(count) =>
                          t('fields.plannersSelected', { count })
                        }
                      />
                    )}
                  />
                </FormField>
                {/* Pending moves — soft warning (§13.2.3), not an error and not
                    blocking. The live region stays mounted (empty → no box) so
                    adding a planista from another team is announced — and so
                    are the neutral T2 lines under it (§7.9.20 B, C). */}
                <div role="status" aria-live="polite">
                  {moves.length > 0 && (
                    <div className="mt-2 flex items-start gap-1.5 rounded-md border border-warning/40 bg-warning/10 px-2.5 py-2 text-xs text-warning-dark dark:text-warning">
                      <AlertTriangle
                        size={14}
                        aria-hidden
                        className="mt-px shrink-0"
                      />
                      <ul className="min-w-0 space-y-1">
                        {moves.map((move) => (
                          <li key={move.id}>
                            {t('fields.plannerMove', {
                              name: move.name,
                              team: move.team,
                            })}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {removals.length > 0 && (
                    <ul className="mt-2 space-y-1 text-xs text-text-sub">
                      {removals.map((removal) => (
                        <li key={removal.id}>
                          {t('fields.plannerRemoved', {
                            name: removal.name,
                            team: removalTeamName,
                          })}
                        </li>
                      ))}
                    </ul>
                  )}
                  {inactiveNoMove && (
                    <p className="mt-2 text-xs text-text-sub">
                      {t('fields.inactiveNoMove')}
                    </p>
                  )}
                </div>
              </div>

              <label className="flex items-center gap-2 text-sm text-text">
                <Checkbox {...form.register('active')} />
                {t('fields.active')}
              </label>
            </div>
          </SheetBody>

          <SheetFooter>
            {!isEdit && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  draft.clear();
                  form.reset(getDefaults());
                }}
                disabled={submitting}
              >
                {tCommon('clear')}
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onClose}
              disabled={submitting}
            >
              {tCommon('cancel')}
            </Button>
            <Button type="submit" size="sm" disabled={submitting}>
              {submitting ? tCommon('saving') : tCommon('save')}
            </Button>
          </SheetFooter>
        </form>

        {/* §7.9.20 B — stacked over the Sheet, which stays open with its
            fields. A sibling of the <form> (it portals to <body> itself), so
            its buttons never submit the team form. Escape / «Anuluj» close
            only this dialog and write nothing. */}
        <ConfirmDialog
          open={pendingMove !== null}
          onOpenChange={(o) => {
            if (!o) setPendingMove(null);
          }}
          title={t('moveVehicles.title', { team: pendingMove?.teamName ?? '' })}
          body={t('moveVehicles.intro', { team: pendingMove?.teamName ?? '' })}
          details={
            pendingMove ? (
              <ul className="list-disc space-y-1 pl-5 text-sm text-text">
                {pendingMove.lines.map((line) => (
                  <li key={line.key}>
                    {line.from === null
                      ? t('moveVehicles.lineNoTeam', {
                          name: line.name,
                          count: line.count,
                        })
                      : t('moveVehicles.line', {
                          name: line.name,
                          count: line.count,
                          from: line.from,
                        })}
                  </li>
                ))}
              </ul>
            ) : null
          }
          confirmLabel={t('moveVehicles.confirm')}
          cancelLabel={tCommon('cancel')}
          onConfirm={async () => {
            if (!pendingMove) return;
            await runSave(pendingMove.op, pendingMove.teamName, true);
          }}
        />
      </SheetContent>
    </Sheet>
  );
}
