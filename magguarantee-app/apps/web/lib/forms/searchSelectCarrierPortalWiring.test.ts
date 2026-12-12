// docs/41 stage 5b (docs/14 §26.7, §26.9, §26.11) — the native <Select>s of
// the CARRIER PORTAL on `<SearchSelect>`: «Ciągnik» / «Kierowca» / «Naczepa»
// of the new wyjazd (an unavailable record a disabled row with its reason),
// «Delegacja» of the new wniosek (the two former `optgroup`s as groups), and
// the list filters of «Wnioski», «Wyjazdy» and «Flota → Naczepy».
//
// No DOM in the web tests (vitest.config.ts): the option builders are tested
// in `lib/search/options/*.test.ts`, the picker in `searchSelectModel.test.ts`;
// this file pins the `.tsx` wiring — no native select left, a `Controller`
// instead of `register`, the ids and error links, the side effects of a pick,
// the pinned «Wszystkie …» rows of the filters.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
/** Comments out — a note may mention anything. */
const code = (path: string) =>
  read(path)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
/** Whitespace squashed, so a pin does not depend on line wrapping. */
const flat = (path: string) => code(path).replace(/\s+/g, ' ');

const FILES = {
  delegationNew: '../../app/(carrier)/carrier/delegations/new/page.tsx',
  claimNew: '../../app/(carrier)/carrier/claims/new/page.tsx',
  claims: '../../app/(carrier)/carrier/claims/page.tsx',
  delegations: '../../app/(carrier)/carrier/delegations/page.tsx',
  fleetPanel: '../../components/carrier/CarrierFleetPanel.tsx',
} as const;

/** Every `.tsx` under a directory (relative to this file), recursively. */
function tsxUnder(dir: string): string[] {
  const root = fileURLToPath(new URL(dir, import.meta.url));
  const out: string[] = [];
  const walk = (abs: string) => {
    for (const name of readdirSync(abs)) {
      const path = join(abs, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (name.endsWith('.tsx')) out.push(path);
    }
  };
  walk(root);
  return out;
}

describe('stage 5b — no native <Select> left in the carrier portal', () => {
  it.each(Object.entries(FILES))('%s: no `components/ui/Select`, no <option> / <optgroup>', (_key, path) => {
    const src = code(path);
    expect(src).not.toMatch(/components\/ui\/Select['"]/);
    expect(src).not.toMatch(/<Select\b|<select\b|<option\b|<optgroup\b/);
  });

  it('nothing under app/(carrier) and components/carrier imports the native <Select>', () => {
    const files = [...tsxUnder('../../app/(carrier)/'), ...tsxUnder('../../components/carrier/')];
    expect(files.length).toBeGreaterThan(10);
    const offenders = files.filter((file) => {
      const src = readFileSync(file, 'utf8');
      return /components\/ui\/Select['"]/.test(src) || /<select\b/.test(src);
    });
    expect(offenders).toEqual([]);
  });
});

describe('new wyjazd — «Ciągnik», «Kierowca», «Naczepa» (§19.13.2, §7.9.22 C)', () => {
  const src = code(FILES.delegationNew);
  const one = flat(FILES.delegationNew);

  it('three Controllers; no register of the three fields, no «—» row', () => {
    for (const [name, id] of [
      ['vehicleId', 'del-vehicleId'],
      ['driverId', 'del-driverId'],
      ['trailerId', 'del-trailerId'],
    ] as const) {
      expect(one).toContain(
        `<Controller control={form.control} name="${name}" render={({ field, fieldState }) => ( <SearchSelect ref={field.ref} id="${id}" value={field.value}`,
      );
      expect(src).not.toContain(`form.register('${name}'`);
      expect(one).toContain(`errorId={errorId('${name}')}`);
    }
    expect(one).toContain('function errorId(field: DelegationRecordField): string { return `del-${field}-error`; }');
    expect(src.match(/invalid=\{!!fieldState\.error\}/g)).toHaveLength(3);
  });

  it('the reason without the label: two reason keys, the old «{label} — …» keys gone', () => {
    expect(one).toContain(
      "reason === 'blocked' ? tForm('recordUnavailableReason') : reason === 'awaiting' ? tForm('vehicleAwaitingReason') : undefined,",
    );
    expect(src).not.toMatch(/recordUnavailableOption|vehicleAwaitingOption/);
  });

  it('the options come from the pickers in their order (unavailable last), memoized', () => {
    expect(one).toContain(
      'const vehicleOptions = useMemo<SearchSelectOption[]>( () => vehiclePicker.options.map(({ record: v, reason }) => vehicleOption(v, { render: ( <VehicleLabel layout="inline" plateNumber={v.plateNumber} sideNumber={v.sideNumber} /> ), disabledReason: unavailableReason(reason), }), ), [vehiclePicker, unavailableReason], );',
    );
    expect(one).toContain(
      'const driverOptions = useMemo<SearchSelectOption[]>( () => driverPicker.options.map(({ record: d, reason }) => driverOption(d, { disabledReason: unavailableReason(reason) }), ), [driverPicker, unavailableReason], );',
    );
    expect(one).toContain(
      'const trailerOptions = useMemo<SearchSelectOption[]>( () => trailerPicker.options.map(({ record: tr, reason }) => trailerOption(tr, { typeName: tr.trailerTypeName, disabledReason: unavailableReason(reason), }), ), [trailerPicker, unavailableReason], );',
    );
    expect(src).toContain('options={vehicleOptions}');
    expect(src).toContain('options={driverOptions}');
    expect(src).toContain('options={trailerOptions}');
  });

  it('the tractor and the trailer search by number; the driver keeps the default (SS1)', () => {
    expect(src.match(/searchPlaceholder=\{tSearch\('vehicleSearch'\)\}/g)).toHaveLength(2);
    expect(one).toMatch(/options=\{driverOptions\} invalid=/);
  });

  it('the side effects of a pick — the deep-link note and the «cannot go» error go, on a pick only', () => {
    expect(one).toContain(
      "onChange={(id) => { field.onChange(id); setDeepLinkNote(null); clearUnavailableError('vehicleId'); }}",
    );
    expect(one).toContain("onChange={(id) => { field.onChange(id); clearUnavailableError('driverId'); }}");
    expect(one).toContain("onChange={(id) => { field.onChange(id); clearUnavailableError('trailerId'); }}");
    expect(src.match(/onBlur=\{field\.onBlur\}/g)?.length).toBeGreaterThanOrEqual(3);
  });

  it('aria-describedby: the error first, then the notes and hints of each field', () => {
    expect(one).toContain(
      "const vehicleDescribedBy = joinDescribedBy( errs.vehicleId?.message ? errorId('vehicleId') : undefined, deepLinkNote && VEHICLE_AWAITING_NOTE_ID, vehiclePicker.someBlocked && unavailableHintId('vehicleId'), vehiclePicker.someAwaiting && VEHICLE_AWAITING_HINT_ID, noGpsWarning && 'del-vehicleId-warning', );",
    );
    expect(src).toContain('describedBy={vehicleDescribedBy}');
    expect(one).toContain(
      "describedBy={joinDescribedBy( errs.driverId?.message ? errorId('driverId') : undefined, driverPicker.someBlocked && unavailableHintId('driverId'), )}",
    );
    expect(one).toContain(
      "describedBy={joinDescribedBy( errs.trailerId?.message ? errorId('trailerId') : undefined, trailerPicker.someBlocked && unavailableHintId('trailerId'), )}",
    );
  });

  it('the 409 refusal line under «Ciągnik» carries the error id too', () => {
    expect(one).toContain("<FormMessage id={errorId('vehicleId')} className=\"mt-1.5\">");
  });

  it('the draft, the deep link and the BR5 re-read still go through the form state', () => {
    expect(src).toContain('const draft = useFormDraft(form, DRAFT_KEY, { enabled: true });');
    expect(src).toContain('draft.hydrate();');
    expect(one).toContain("form.setValue('vehicleId', id, { shouldDirty: true, shouldValidate: true, });");
    expect(one).toContain("form.setValue(field, '', { shouldDirty: true });");
    expect(src).toContain('for (const s of found) form.setError(s.field, unavailableError(s));');
  });
});

describe('new wniosek — «Delegacja» (§22.5)', () => {
  const src = code(FILES.claimNew);
  const one = flat(FILES.claimNew);

  it('a Controller; no register of delegationId', () => {
    expect(one).toContain(
      '<Controller control={form.control} name="delegationId" render={({ field, fieldState }) => ( <SearchSelect ref={field.ref} id="claim-delegationId" value={field.value} onChange={field.onChange} onBlur={field.onBlur} options={delegationOptions}',
    );
    expect(src).not.toContain("form.register('delegationId')");
    expect(src).toContain('errorId="claim-delegationId-error"');
    // docs/42 stage 6 (§27.9): the field is also described by the
    // `?delegation=` note while it shows.
    expect(one).toContain(
      "describedBy={ [ errs.delegationId?.message ? 'claim-delegationId-error' : null, preselectNote ? 'claim-delegationId-preselect' : null, ] .filter(Boolean) .join(' ') || undefined }",
    );
  });

  it('the two optgroups are the groups, their headings kept; ineligible rows disabled with the reason', () => {
    expect(one).toContain(
      "...pickerGroups.eligible.map((d) => ({ value: d.id, label: claimableOptionLabel(d), group: tPicker('groupEligible'), })),",
    );
    expect(one).toContain(
      "...pickerGroups.ineligible.map((d) => ({ value: d.id, label: claimableOptionLabel(d), group: tPicker('groupIneligible'), disabledReason: tPicker('ineligibleMarker', { reason: tPicker(`reason.${CLAIM_GATE_REASON_KEY[d.claimIneligibleReason]}`, { hours: minNoticeHours, }), }), })),",
    );
    expect(one).toContain('[pickerGroups, tPicker, minNoticeHours],');
  });

  it('the field placeholder stays; loading is the trigger state, not a disabled field', () => {
    expect(src).toContain("placeholder={tPicker('placeholder')}");
    expect(src).toContain('loading={delegationsQ.isLoading}');
    // docs/42 stage 6 (§27.9): with no trip to file for the form is replaced
    // by an empty screen, so the field is never drawn disabled.
    expect(src).not.toContain('disabled={noClaimable}');
    expect(src).not.toContain("tPicker('loading')");
  });

  it('the draft and its check after the first load are kept — with `?delegation=` (§27.9)', () => {
    expect(src).toContain('sanitize: sanitizeDraft,');
    expect(one).toContain(
      'const initial = resolveInitialDelegation({ param, draftId: current, items: delegationsQ.data.items, });',
    );
    expect(one).toContain(
      'if (initial.resetDraft) { form.reset({ ...getDefaults(), delegationId: initial.delegationId }); } else if (initial.delegationId !== current) { form.setValue(\'delegationId\', initial.delegationId); }',
    );
    expect(src).toContain('if (param != null) replaceUrlParams({ [NEW_CLAIM_DELEGATION_PARAM]: null });');
  });

  it('no trips, all outside the guarantee, a failed read — screens instead of the form (§27.9)', () => {
    expect(one).toContain(
      'const screen = newClaimScreen({ isError: delegationsQ.isError, items: delegationsQ.data?.items, });',
    );
    expect(one).toContain("if (screen !== 'form') { return ( <CarrierPage> <div className=\"max-w-3xl\"> {pageTitle}");
    expect(src).toContain('<ErrorState {...queryErrorProps(delegationsQ)} />');
    // The old «empty list» guess on a failed read is gone.
    expect(src).not.toMatch(/!delegationsQ\.isLoading && delegations\.length === 0/);
  });
});

describe('the list filters of the portal (§26.9 «Фильтры над таблицами»)', () => {
  // docs/42 stage 3 (docs/14 §27.15.2) — the filters moved from local state to
  // the address: the value is read from the parsed URL, a pick writes the
  // parameter (`''` drops it). The query is built by the pure, unit-tested
  // `lib/carrier/listUrl.ts`.
  it('«Wnioski»: status and «Ciągnik» — ariaLabel, «Wszystkie …» pinned with value \'\', in the address', () => {
    const src = code(FILES.claims);
    const one = flat(FILES.claims);
    expect(one).toContain("{ value: '', label: t('allStatuses'), pinned: true },");
    expect(one).toContain("{ value: '', label: t('allVehicles'), pinned: true },");
    expect(one).toContain(
      '<SearchSelect id="carrier-claims-status-filter" ariaLabel={t(\'filterByStatus\')} className="sm:w-52" value={filters.status} onChange={(next) => replaceUrlParams({ status: next || null })} options={statusOptions} />',
    );
    expect(one).toContain(
      '<SearchSelect id="carrier-claims-vehicle-filter" ariaLabel={t(\'filterByVehicle\')} className="sm:w-52" value={filters.vehicle} onChange={(next) => replaceUrlParams({ vehicle: next || null })} options={vehicleOptions} searchPlaceholder={tSearch(\'vehicleSearch\')}',
    );
    // «Sortuj» — two rows, no pinned «Wszystkie» (W34); the default leaves the address.
    expect(one).toContain(
      "[ { value: 'newest', label: t('sort.newest') }, { value: 'oldest', label: t('sort.oldest') }, ]",
    );
    expect(one).toContain(
      '<SearchSelect id="carrier-claims-sort" ariaLabel={t(\'sort.label\')} className="sm:w-40" value={filters.sort} onChange={(next) => replaceUrlParams({ sort: claimsSortParam(next as ClaimListSort) })} options={sortOptions} />',
    );
    // A deactivated tractor: the muted badge, not the text suffix.
    expect(one).toContain(
      'vehicleOption(v, { render: ( <VehicleLabel layout="inline" plateNumber={v.plateNumber} sideNumber={v.sideNumber} /> ), badge: v.active ? undefined : inactiveBadge, }),',
    );
    expect(src).not.toContain('inactiveSuffix');
    // The query: the parsed address → the api filters → an infinite list.
    expect(one).toContain(
      'const filters = useMemo(() => parseCarrierClaimsFilters(searchParams), [searchParams]);',
    );
    expect(one).toContain('const claimsQ = useInfiniteClaims(apiFilters);');
    expect(one).toContain('const hasActiveFilters = hasCarrierClaimsFilters(filters);');
    expect(src).not.toMatch(/useState<ClaimStatus/);
  });

  it('«Wyjazdy»: the status filter in the address, the empty-filtered reset clears every filter', () => {
    const src = code(FILES.delegations);
    const one = flat(FILES.delegations);
    expect(one).toContain("{ value: '', label: t('allStatuses'), pinned: true },");
    expect(one).toContain(
      '<SearchSelect id="carrier-delegations-status-filter" ariaLabel={t(\'filterByStatus\')} className="sm:max-w-xs" value={filters.status} onChange={(next) => replaceUrlParams({ status: next || null })} options={statusOptions} />',
    );
    expect(one).toContain('const hasActiveFilters = hasCarrierDelegationsFilters(filters);');
    expect(one).toContain('hasActiveFilters={hasActiveFilters}');
    expect(one).toContain('replaceUrlParams(clearFiltersPatch(CARRIER_DELEGATIONS_FILTER_PARAMS));');
    expect(one).toContain('onClick={clearFilters}');
    expect(one).toContain('const delegationsQ = useInfiniteDelegations(apiFilters);');
    expect(src).not.toMatch(/useState<DelegationStatus/);
  });

  it('«Flota → Naczepy»: the type filter, «[SC] name», a failed load retries', () => {
    const one = flat(FILES.fleetPanel);
    expect(one).toContain("{ value: '', label: tTrailers('allTypes'), pinned: true },");
    expect(one).toContain('label: tt.shortCode ? `[${tt.shortCode}] ${tt.name}` : tt.name,');
    expect(one).toContain(
      '<SearchSelect id="carrier-fleet-trailer-type-filter" ariaLabel={tTrailers(\'filterByType\')} className="sm:max-w-xs" value={trailerTypeId} onChange={setTrailerTypeId} options={trailerTypeOptions}',
    );
    expect(one).toContain('onRetry={() => void typesQ.refetch()}');
    expect(one).toContain("hasActiveFilters={Boolean(trailerQ.length >= 2 || trailerTypeId)}");
  });
});
