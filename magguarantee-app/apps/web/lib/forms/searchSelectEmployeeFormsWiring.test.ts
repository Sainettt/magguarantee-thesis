// docs/41 stage 5a (docs/14 §26.9, §26.11) — every remaining native <Select>
// of the EMPLOYEE forms and modals on `<SearchSelect>`: the transfer request
// («Ciągnik», «Nowy planista»), the carrier form (VAT prefix, MF account,
// «Opiekun»), the registry / EU / phone countries, the user sheet (role,
// «Przełożony», management, hand-granted role), «Zespół», the vehicle /
// trailer types, the nationality, the SSO grant role, the claim decision, the
// document upload entity and the bulk limits actions.
//
// No DOM in the web tests (vitest.config.ts): the option builders are tested
// in `lib/search/options/*.test.ts`, the picker in `searchSelectModel.test.ts`;
// this file pins the `.tsx` wiring — no native select left, a `Controller`
// (or a value / onChange) instead of `register`, the ids, the side effects of
// a pick, the pinned empty rows of the optional fields.

import { readFileSync } from 'node:fs';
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
  transfer: '../../components/transfers/PlannerTransferRequestDialog.tsx',
  carrier: '../../app/(employee)/employee/carriers/CarrierFormDialog.tsx',
  requiredDocs: '../../app/(employee)/employee/carriers/CarrierRequiredDocuments.tsx',
  carrierUpload: '../../components/carriers/CarrierDocumentUploadDialog.tsx',
  registryCountry: '../../components/carriers/RegistryCountrySelect.tsx',
  country: '../../components/forms/CountrySelect.tsx',
  user: '../../app/(employee)/employee/(admin)/users/UserSheet.tsx',
  team: '../../components/vehicles/VehicleTeamField.tsx',
  vehicle: '../../app/(employee)/employee/vehicles/VehicleFormDialog.tsx',
  trailer: '../../app/(employee)/employee/trailers/TrailerFormDialog.tsx',
  driver: '../../app/(employee)/employee/drivers/DriverFormDialog.tsx',
  grant: '../../app/(employee)/employee/(admin)/sso/GrantAccessDialog.tsx',
  claim: '../../components/claims/ClaimModal.tsx',
  uploadFooter: '../../components/documents/DocumentUploadFooter.tsx',
  bulkWeeks: '../../components/limits/BulkWeeksForm.tsx',
  delegationNew: '../../app/(carrier)/carrier/delegations/new/page.tsx',
} as const;

describe('stage 5a — no native <Select> left in the employee forms and modals', () => {
  const STAGE_5A = Object.entries(FILES).filter(([key]) => key !== 'delegationNew');

  it.each(STAGE_5A)('%s: no `components/ui/Select`, no <option>', (_key, path) => {
    const src = code(path);
    expect(src).not.toMatch(/components\/ui\/Select['"]/);
    expect(src).not.toMatch(/<Select\b|<option\b/);
  });
});

describe('«Wniosek o zmianę planisty» — PlannerTransferRequestDialog', () => {
  const src = code(FILES.transfer);
  const one = flat(FILES.transfer);

  it('both fields through a Controller; no register, no skeleton in their place', () => {
    expect(src).not.toMatch(/form\.register\('(vehicleId|toPlannerId)'/);
    expect(src).not.toContain('<Skeleton');
    expect(one).toContain('<Controller control={form.control} name="vehicleId" render={({ field }) => ( <SearchSelect ref={field.ref} id="transfer-vehicle"');
    expect(one).toContain('<Controller control={form.control} name="toPlannerId" render={({ field }) => ( <SearchSelect ref={field.ref} id="transfer-target"');
    expect(src).toContain('loading={vehiclesLoading}');
    expect(src).toContain('loading={targetsLoading}');
  });

  it('«Ciągnik»: vehicleOption — <VehicleLabel inline>, the carrier as the second line; memoized', () => {
    expect(one).toContain(
      'const vehicleOptions = useMemo<SearchSelectOption[]>( () => pickableVehicles.map((v) => vehicleOption(v, { render: ( <VehicleLabel layout="inline" plateNumber={v.plateNumber} sideNumber={v.sideNumber} /> ), description: v.carrier ? personName(v.carrier) : undefined, }), ), [pickableVehicles], );',
    );
    expect(src).toContain("searchPlaceholder={tSearch('vehicleSearch')}");
    expect(src).toContain("placeholder={t('request.vehiclePlaceholder')}");
    expect(src).not.toContain('request.vehicleOption');
  });

  it('a picked vehicle clears the target and the refusal — on the pick only', () => {
    expect(one).toContain(
      "onChange={(id) => { field.onChange(id); form.setValue('toPlannerId', ''); setInlineError(null); setBlocked(false); }}",
    );
  });

  it('«Nowy planista»: plannerOptions with the team line and «Lider»; a failed load retries', () => {
    expect(one).toContain('plannerOptions(targetsQ.data ?? [], {');
    expect(one).toContain("liderBadge: <Badge variant=\"muted\">{tSearch('liderBadge')}</Badge>,");
    expect(one).toContain('[targetsQ.data, tSearch],');
    expect(src).toContain("searchPlaceholder={tSearch('plannerSearch')}");
    expect(one).toContain(
      "onChange={(id) => { field.onChange(id); if (inlineError === 'targetInvalid') setInlineError(null); }}",
    );
    expect(src).toContain('onRetry={() => void targetsQ.refetch()}');
  });

  it('the error ids are linked; the targets type carries the team', () => {
    expect(src).toContain('errorId="transfer-vehicle-error"');
    expect(src).toContain("describedBy={errors.vehicleId?.message ? 'transfer-vehicle-error' : undefined}");
    expect(src).toContain('errorId="transfer-target-error"');
    expect(src).toContain("describedBy={errors.toPlannerId?.message ? 'transfer-target-error' : undefined}");
    expect(flat('../api/lookups.ts')).toContain(
      'export function listTransferTargets( vehicleId: string, ): Promise<LookupPlannerListDto> {',
    );
  });
});

describe('CarrierFormDialog — VAT prefix, MF account, «Opiekun»', () => {
  const src = code(FILES.carrier);
  const one = flat(FILES.carrier);

  it('VAT prefix: one constant list «DE — Niemcy», no visible label — ariaLabel', () => {
    expect(one).toContain(
      'const VAT_COUNTRY_OPTIONS: readonly SearchSelectOption[] = EU_VAT_COUNTRIES.map((c) => ({ value: c.code, label: `${c.code} — ${c.name}`, }));',
    );
    expect(one).toContain('<Controller control={form.control} name="_vatCountry" render={({ field }) => ( <SearchSelect ref={field.ref} id="carrier-vatCountry" ariaLabel={t(\'fields.vatCountry\')}');
    expect(src).toContain('options={VAT_COUNTRY_OPTIONS}');
  });

  it('MF account: named by its own line, never holds a value, a pick writes «Konto EUR»', () => {
    expect(one).toContain('<SearchSelect id="carrier-accountEur-choice" labelId="carrier-account-picker-label" value=""');
    expect(one).toContain('onChange={(account) => { nipLookup.pickAccount(account); setAccountState(\'idle\'); setAccountMsg(undefined); }}');
    expect(one).toContain('nipLookup.accountChoices.map((acc) => ({ value: acc, label: acc, searchDigits: acc }))');
  });

  it('«Opiekun»: a Controller, personOptions, required (no «—» row); the opiekun caller keeps the hidden input', () => {
    expect(one).toContain('<Controller control={form.control} name="opiekunId" render={({ field }) => ( <SearchSelect ref={field.ref} id="carrier-opiekunId"');
    expect(src).toContain('const opiekunOptions = useMemo(() => personOptions(opiekuniQ.data ?? []), [opiekuniQ.data]);');
    expect(src).not.toContain('<option value="">—</option>');
    expect(src).toContain('errorId="carrier-opiekunId-error"');
    expect(src).toContain('<input type="hidden" {...form.register(\'opiekunId\')} />');
  });

  it('an untouched «Opiekun» is `\'\'` — «Wybierz wartość z listy», as the native select wrote', () => {
    expect(src.match(/opiekunId: defaultOpiekunId \?\? '',/g)).toHaveLength(2);
    expect(src).not.toContain('opiekunId: defaultOpiekunId as unknown as string');
  });
});

describe('countries — <CountrySelect>, <RegistryCountrySelect> (§26.9)', () => {
  it('CountrySelect: a value / onChange wrapper over <SearchSelect>, «Niemcy (DE)», the code searched', () => {
    const one = flat(FILES.country);
    expect(one).toContain('export const CountrySelect = forwardRef<HTMLButtonElement, CountrySelectProps>(');
    expect(one).toContain('.map((c) => ({ code: c.code, label: `${c.name} (${c.code})` }))');
    expect(one).toContain("return allowEmpty ? [{ value: '', label: t('placeholder'), pinned: true }, ...rows] : rows;");
    expect(one).toContain("searchPlaceholder={tSearch('countrySearch')}");
    expect(one).toContain("placeholder={t('placeholder')}");
  });

  it('RegistryCountrySelect: the same; a saved code outside the list stays a row', () => {
    const one = flat(FILES.registryCountry);
    expect(one).toContain('export const RegistryCountrySelect = forwardRef<HTMLButtonElement, RegistryCountrySelectProps>(');
    expect(one).toContain('const kept = savedCode || value || null;');
    expect(one).toContain('() => countryOptions(registryCountryOptions(locale, kept)),');
    expect(one).toContain("searchPlaceholder={tSearch('countrySearch')}");
  });

  it('the carrier form binds «Kraj rejestru» through a Controller, the saved code kept', () => {
    const one = flat(FILES.requiredDocs);
    expect(one).toContain('<Controller control={form.control} name="registryCountry" render={({ field }) => ( <RegistryCountrySelect ref={field.ref} id="carrier-registryCountry"');
    expect(one).toContain('savedCode={carrier?.registryCountry ?? null}');
    expect(one).toContain("describedBy={countryError ? 'carrier-registryCountry-error' : undefined}");
    expect(one).not.toContain("form.register('registryCountry')");
  });

  it('the document upload dialog: the code on a pick clears its errors', () => {
    expect(flat(FILES.carrierUpload)).toContain(
      'onChange={(code) => { setCountry(code); setCountryError(undefined); setFormError(null); }}',
    );
  });

  it('the driver phone prefix: optional — «Wybierz kraj» stays a pinned row', () => {
    const one = flat(FILES.driver);
    expect(one).toContain('<CountrySelect id="driver-phonePrefix" value={phonePrefix} extraCountries={EXTRA_PHONE_COUNTRIES} allowEmpty onChange={(code) => setPhonePrefix(code as PhoneCountryCode | \'\')} />');
  });

  it('shared with the carrier portal: the new-delegation countries take the code, the postal reset on a pick', () => {
    const one = flat(FILES.delegationNew);
    expect(one).toContain("<CountrySelect id=\"del-departureCountry\" value={field.value} onChange={(code) => { field.onChange(code); form.setValue('departurePostalCode', '', {");
    expect(one).toContain("<CountrySelect id=\"del-returnCountry\" value={field.value} onChange={(code) => { field.onChange(code); form.setValue('returnPostalCode', '', {");
  });
});

describe('UserSheet — role, «Przełożony (lider)», management, hand-granted role', () => {
  const src = code(FILES.user);
  const one = flat(FILES.user);

  it('four Controllers, no register of the four fields', () => {
    for (const [name, id] of [
      ['role', 'user-role'],
      ['liderId', 'user-liderId'],
      ['managedBy', 'user-managedBy'],
      ['roleOverride', 'user-roleOverride'],
    ] as const) {
      expect(one).toContain(`<Controller control={form.control} name="${name}" render={({ field }) => ( <SearchSelect ref={field.ref} id="${id}"`);
      expect(src).not.toContain(`form.register('${name}'`);
      expect(src).toContain(`errorId="${id}-error"`);
    }
  });

  it('a picked role drops the leader flag and, off planista, the leader link', () => {
    expect(one).toContain(
      "onChange={(next) => { field.onChange(next); form.setValue('lider', false); clearLiderIdUnlessPlanista(next as Role, form.getValues('roleOverride')); }}",
    );
  });

  it('management and hand-granted role keep their side effects, after the value is set', () => {
    expect(one).toContain(
      "onChange={(next) => { field.onChange(next); clearLiderIdUnlessPlanista( form.getValues('role'), form.getValues('roleOverride'), ); }}",
    );
    expect(one).toContain(
      "onChange={(next) => { field.onChange(next); form.setValue( 'lider', liderAfterRoleOverrideChange(next, user?.lider ?? false), ); clearLiderIdUnlessPlanista(form.getValues('role'), next as Role | ''); }}",
    );
  });

  it('the optional fields keep their empty row pinned; the stale leader keeps its suffix (§17.7)', () => {
    expect(one).toContain("{ value: '', label: t('fields.liderIdNone'), pinned: true },");
    expect(one).toContain("{ value: '', label: t('fields.roleOverrideNone'), pinned: true },");
    expect(one).toContain("t('fields.liderIdStaleInactive', { name: o.name })");
    expect(one).toContain("t('fields.liderIdStaleNotLider', { name: o.name })");
    expect(one).toContain(
      "describedBy={joinDescribedBy( liderIdError ? 'user-liderId-error' : undefined, selectedIsStale ? 'user-liderId-stale' : undefined, )}",
    );
  });
});

describe('«Zespół» — VehicleTeamField (§7.9.20 A, every Z-mode kept)', () => {
  const src = code(FILES.team);
  const one = flat(FILES.team);

  it('the manual faces: a Controller over dispatchTeamId; the locked faces bind nothing', () => {
    expect(one).toContain(
      `<Controller control={control} name="dispatchTeamId" render={({ field: rhf }) => ( <SearchSelect ref={rhf.ref} id={FIELD_ID} labelId={LABEL_ID} value={rhf.value ?? ''} onChange={rhf.onChange} onBlur={rhf.onBlur}`,
    );
    expect(src.match(/<Controller\b/g)).toHaveLength(1);
    expect(src).not.toMatch(/key=\{teams|selectProps|withPlaceholder|UseFormRegisterReturn/);
  });

  it('«Bez zespołu (na razie)» pinned; an inactive team — the muted badge; «Wybierz…» the empty trigger', () => {
    expect(one).toContain("{ value: ASSIGNMENT_NONE, label: t('fields.teamNone'), pinned: true },");
    expect(one).toContain("inactiveBadge: <Badge variant=\"muted\">{tCommon('inactive')}</Badge>,");
    expect(src).toContain("placeholder={t('fields.choosePlaceholder')}");
    expect(src).toContain('loading={teams === undefined}');
    expect(src).toContain("const LABEL_ID = 'vehicle-dispatchTeamId-label';");
  });

  it('the vehicle form hands it `control`, no register of dispatchTeamId', () => {
    const form = flat(FILES.vehicle);
    expect(form).toMatch(/<VehicleTeamField [^>]*?control=\{form\.control\}/);
    expect(form).not.toContain("form.register('dispatchTeamId')");
  });
});

describe('data-fill marked fields — type, trailer type, nationality (§19.10–§19.12)', () => {
  it.each([
    [FILES.vehicle, 'type', 'vehicle-type', 'typePending'],
    [FILES.trailer, 'trailerTypeId', 'trailer-typeId', 'typePending'],
    [FILES.driver, 'nationality', 'driver-nationality', 'nationalityPending'],
  ] as const)('%s: a Controller, «Wybierz…», the error then the badge in describedby, the anchor kept', (path, name, id, pendingFlag) => {
    const one = flat(path);
    expect(one).toContain(`<Controller control={form.control} name="${name}" render={({ field }) => ( <SearchSelect ref={field.ref} id="${id}"`);
    expect(one).toContain(`errorId="${id}-error"`);
    expect(one).toContain(`htmlFor="${id}" labelAdornment=`);
    expect(one).toContain(`pendingAnchor={anchorFor('${name}')}`);
    expect(one).toMatch(new RegExp(`placeholder=\\{(t|tVehicles)\\('fields\\.choosePlaceholder'\\)\\}`));
    expect(one).toContain(
      `describedBy={joinDescribedBy( errs.${name}?.message ? '${id}-error' : undefined, ${pendingFlag} ? '${id}-pending' : undefined, )}`,
    );
    expect(one).not.toContain(`form.register('${name}')`);
  });

  it('the trailer type: from the active types, «[SC] name», a failed load retries; an empty seed is `\'\'`', () => {
    const one = flat(FILES.trailer);
    expect(one).toContain('label: tt.shortCode ? `[${tt.shortCode}] ${tt.name}` : tt.name,');
    expect(one).toContain('onRetry={() => void typesQ.refetch()}');
    expect(one).toContain("trailerTypeId: trailer.trailerTypeId ?? '',");
  });

  it('the nationality: the enum labels, the code a keyword — «Inne» without one', () => {
    const one = flat(FILES.driver);
    expect(one).toContain(
      "return n === 'OTHER' ? { value: n, label } : countryOption({ code: n, label });",
    );
  });

  it('the vehicle type: three constant rows', () => {
    expect(flat(FILES.vehicle)).toContain(
      "const VEHICLE_TYPE_OPTIONS: readonly SearchSelectOption[] = [ { value: 'MEGA', label: 'MEGA' }, { value: 'STD', label: 'STD' }, { value: 'COIL', label: 'COIL' }, ];",
    );
  });

  it('«Odpady» (MultiSelect): the country code rides as a hidden keyword', () => {
    expect(flat(FILES.vehicle)).toContain('return { value: c, label, keywords: countryCodeKeywords(c, label) };');
  });
});

describe('the short pickers of the other modals', () => {
  it('SSO «Nadaj dostęp»: no role preselected — «Wybierz rolę» is the empty trigger; a pick drops «Lider»', () => {
    const one = flat(FILES.grant);
    expect(one).toContain('<SearchSelect id="grant-role" value={role}');
    expect(one).toContain('onChange={(next) => { setRole(next as AssignableRole); setLider(false); }}');
    expect(one).toContain("placeholder={t('grantRolePlaceholder')}");
  });

  it('the claim decision: a Controller, required — «Wybierz decyzję» the empty trigger', () => {
    const one = flat(FILES.claim);
    expect(one).toContain('<SearchSelect ref={field.ref} id="claim-targetStatus" value={field.value} disabled={decisionGated}');
    expect(one).toContain("placeholder={tEdit('targetStatusPlaceholder')}");
    expect(one).toContain('errorId="claim-targetStatus-error"');
    expect(one).toContain('() => targets.map((target) => ({ value: target, label: tStatus(target) })),');
  });

  it('the upload footer (shared with the carrier «Dokumenty» tab): the fleet rows, none → disabled trigger saying so', () => {
    const one = flat(FILES.uploadFooter);
    expect(one).toContain('fleetEntityOptions(fleet, type.entityKind, (v) => ( <VehicleLabel layout="inline" plateNumber={v.plateNumber} sideNumber={v.sideNumber} /> )),');
    expect(one).toContain('disabled={options.length === 0 || pending}');
    expect(one).toContain('onChange={setEntityId}');
    expect(one).toContain('const pickedEntity = options.some((o) => o.value === entityId) ? entityId : \'\';');
  });

  it('the bulk limits actions: the bare label carries the trigger\'s name id; h-9 kept', () => {
    const one = flat(FILES.bulkWeeks);
    expect(one).toContain('<FormLabel id={`${id}-label`} htmlFor={id}>');
    expect(one).toContain('<SearchSelect id={id} className="h-9" value={action} onChange={(next) => onActionChange(next as BulkFieldAction)} options={options} />');
  });
});
