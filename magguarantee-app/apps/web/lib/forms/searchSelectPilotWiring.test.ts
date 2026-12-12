// docs/41 stage 4 (docs/14 §26.9, §26.12) — the pilot: «Planista» of the
// vehicle form and the free «Przewoźnik» of the three fleet create forms on
// `<SearchSelect>`.
//
// No DOM in the web tests (vitest.config.ts): the option builders are tested
// in `lib/search/options/*.test.ts`, the picker in `searchSelectModel.test.ts`;
// this file pins the `.tsx` wiring — a `Controller` instead of `register`, the
// label / error ids, the data source, no native <select> left in these fields.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { CARRIERS_LOOKUP_KEY, LOOKUPS_KEY } from '@/lib/hooks/useLookups';

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
/** Comments out — a note may mention anything. */
const code = (path: string) =>
  read(path)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

const FORMS = {
  vehicle: '../../app/(employee)/employee/vehicles/VehicleFormDialog.tsx',
  trailer: '../../app/(employee)/employee/trailers/TrailerFormDialog.tsx',
  driver: '../../app/(employee)/employee/drivers/DriverFormDialog.tsx',
} as const;

describe('«Planista» — VehiclePlannerField on <SearchSelect>', () => {
  const src = code('../../components/vehicles/VehiclePlannerField.tsx');

  it('a Controller over `plannerId`, the ref on the trigger — no native <select>, no re-mount key', () => {
    expect(src).toMatch(/<Controller\s+control=\{control\}\s+name="plannerId"/);
    expect(src).toContain('ref={field.ref}');
    expect(src).toContain("value={field.value ?? ''}");
    expect(src).toContain('onBlur={field.onBlur}');
    expect(src).not.toMatch(/<Select\b|<option\b|key=\{planners/);
    expect(src).not.toContain('UseFormRegisterReturn');
  });

  it('the bare <FormLabel> carries the label id the trigger is named by (§26.5)', () => {
    expect(src).toContain("const LABEL_ID = 'vehicle-plannerId-label';");
    expect(src).toContain('<FormLabel id={LABEL_ID} htmlFor={FIELD_ID} required={required ?? mode === \'choose\'}>');
    expect(src).toContain('labelId={LABEL_ID}');
    expect(src).toContain("const FIELD_ID = 'vehicle-plannerId';");
  });

  it('«Bez planisty (na razie)» is the pinned row; «Wybierz…» the empty trigger', () => {
    expect(src).toContain("{ value: ASSIGNMENT_NONE, label: t('fields.plannerNone'), pinned: true },");
    expect(src).toContain("placeholder={t('fields.choosePlaceholder')}");
    expect(src).toContain("searchPlaceholder={tSearch('plannerSearch')}");
  });

  it('the rows come from plannerOptions, memoized (the picker caches by identity)', () => {
    expect(src).toMatch(/const options = useMemo<SearchSelectOption\[\]>\(\s*\(\) => \[/);
    expect(src).toContain('...plannerOptions(planners ?? [], {');
    expect(src).toContain('liderBadge: <Badge variant="muted">{tSearch(\'liderBadge\')}</Badge>,');
    expect(src).toContain('[planners, t, tSearch],');
  });

  it('a pick sets the value, then the form\'s «Zespół» follow-up', () => {
    expect(src).toMatch(/onChange=\{\(value\) => \{\s*field\.onChange\(value\);\s*onPlannerChange\(value\);\s*\}\}/);
  });

  it('describedby: the error (else the hint), then the form-wide warning; the error drawn by `invalid`', () => {
    expect(src).toContain("const describedByIds = [error ? ERROR_ID : HINT_ID, describedBy].filter(Boolean).join(' ');");
    expect(src).toContain('describedBy={describedByIds}');
    expect(src).toContain('invalid={Boolean(error)}');
    expect(src).toContain('<FormMessage id={ERROR_ID}>{error}</FormMessage>');
  });

  it('loading / a failed load keep the trigger; «Spróbuj ponownie» re-reads', () => {
    expect(src).toContain('loading={planners === undefined && !plannersFailed}');
    expect(src).toContain('error={plannersFailed && planners === undefined}');
    expect(src).toContain('onRetry={onRetryPlanners}');
  });

  it('the vehicle form passes `control` and the team follow-up — no register of plannerId', () => {
    const form = code(FORMS.vehicle);
    expect(form).not.toContain("form.register('plannerId'");
    expect(form).toMatch(/<VehiclePlannerField[\s\S]*?control=\{form\.control\}[\s\S]*?\/>/);
    expect(form).toMatch(
      /onPlannerChange=\{\(plannerValue\) => \{\s*form\.setValue\(\s*'dispatchTeamId',\s*teamValueAfterPlannerChange\(\{\s*mode: isEdit \? 'edit' : 'create',\s*plannerValue,\s*teamField: teamFieldForForm\(plannerValue\),\s*vehicleTeamId: vehicle\?\.dispatchTeamId \?\? null,\s*\}\),\s*\);\s*form\.clearErrors\('dispatchTeamId'\);\s*\}\}/,
    );
    expect(form).toContain('plannersFailed={planisciQ.isError}');
    expect(form).toContain('onRetryPlanners={() => void planisciQ.refetch()}');
  });
});

describe('«Przewoźnik» — <CarrierSelect> in the three create forms', () => {
  it.each(Object.entries(FORMS))('%s: a Controller over carrierId, the same id, the error id in describedby', (entity, path) => {
    const src = code(path);
    const id = `${entity}-carrierId`;
    expect(src).not.toMatch(/useCarriers\b/);
    expect(src).not.toContain('<option value="">—</option>');
    expect(src).toContain(`errorId="${id}-error"`);
    expect(src).toMatch(
      new RegExp(
        `<Controller\\s+control=\\{form\\.control\\}\\s+name="carrierId"\\s+render=\\{\\(\\{ field \\}\\) => \\(\\s*<CarrierSelect\\s+ref=\\{field\\.ref\\}\\s+id="${id}"\\s+value=\\{field\\.value \\?\\? ''\\}\\s+onChange=\\{field\\.onChange\\}\\s+onBlur=\\{field\\.onBlur\\}\\s+invalid=\\{Boolean\\(errs\\.carrierId\\)\\}\\s+describedBy=\\{\\s*errs\\.carrierId\\?\\.message \\? '${id}-error' : undefined\\s*\\}`,
      ),
    );
    // Only the free choice — the wizard / locked carrier keep the read-only input.
    expect(src).toMatch(/carrierField === 'readonly' \? \(\s*<Input\s+id="[a-z]+-carrierId"/);
  });

  it('CarrierSelect: its own lookup, the option builder, memoized; the static badge', () => {
    const src = code('../../components/carriers/CarrierSelect.tsx');
    expect(src.startsWith("'use client';")).toBe(true);
    expect(src).toContain('const carriersQ = useCarrierLookups();');
    expect(src).toMatch(
      /const options = useMemo<SearchSelectOption\[\]>\(\(\) => \{\s*const carriers = carrierOptions\(carriersQ\.data \?\? \[\], \{/,
    );
    expect(src).toContain('pendingBadge: <PendingDataBadge />,');
    // docs/41 stage 5c — `allLabel` (the filters' «Wszyscy przewoźnicy») is a dep.
    expect(src).toContain('[carriersQ.data, t, allLabel]);');
    expect(src).toContain("searchPlaceholder={t('carrierSearch')}");
    expect(src).toContain('loading={carriersQ.isPending}');
    expect(src).toContain('const failed = carriersQ.isError && carriersQ.data === undefined;');
    expect(src).toContain('onRetry={() => void carriersQ.refetch()}');
    // Required: the empty trigger is the default «Wybierz…», no «—» row. The
    // only pinned row is the filters' `allLabel` (stage 5c) — the forms never
    // pass it.
    expect(src).not.toMatch(/placeholder=\{/);
    expect(src.match(/pinned: true/g)).toHaveLength(1);
    expect(src).toContain("[{ value: '', label: allLabel, pinned: true }, ...carriers]");
    for (const path of Object.values(FORMS)) expect(code(path)).not.toContain('allLabel');
  });

  it('the data: GET /lookups/carriers without `q`, under the lookups prefix', () => {
    expect(CARRIERS_LOOKUP_KEY).toEqual([...LOOKUPS_KEY, 'carriers']);
    expect(code('../api/lookups.ts')).toContain(
      "return apiJson<LookupCarrierListDto>('/lookups/carriers', { method: 'GET' });",
    );
  });

  it('FormField hands its error an id only when asked (`errorId`)', () => {
    expect(code('../../components/forms/Form.tsx')).toContain(
      '{error && <FormMessage id={errorId}>{error}</FormMessage>}',
    );
  });
});
