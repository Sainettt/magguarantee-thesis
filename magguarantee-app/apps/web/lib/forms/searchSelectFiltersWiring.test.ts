// docs/41 stage 5c (docs/14 §26.9, §26.11) — the list filters over the tables
// and the rest of group D on `<SearchSelect>`, then `components/ui/Select.tsx`
// deleted (docs/41 §5 п. 14): no native `<select>` is left anywhere in web.
//
// No DOM in the web tests (vitest.config.ts): the option builders are tested
// in `lib/search/options/*.test.ts`, the picker in `searchSelectModel.test.ts`;
// this file walks the sources for a native select and pins the `.tsx` wiring
// of the converted filters — the ids and names, the pinned «all» rows, the
// carrier source of each filter, the unchanged state / URL wiring.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
/** Comments out — a note may mention anything. */
const strip = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
const code = (path: string) => strip(read(path));
/** Whitespace squashed, so a pin does not depend on line wrapping. */
const flat = (path: string) => code(path).replace(/\s+/g, ' ');

const WEB_ROOT = fileURLToPath(new URL('../../', import.meta.url));

/** Every non-test `.ts` / `.tsx` under a directory of the web app, recursively. */
function sourcesUnder(dir: string): string[] {
  const out: string[] = [];
  const walk = (abs: string) => {
    for (const name of readdirSync(abs)) {
      const path = join(abs, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.tsx?$/.test(name) && !/\.(test|spec)\.tsx?$/.test(name)) out.push(path);
    }
  };
  walk(join(WEB_ROOT, dir));
  return out;
}

const FILES = {
  vehicles: '../../app/(employee)/employee/vehicles/VehiclesView.tsx',
  trailers: '../../app/(employee)/employee/trailers/TrailersView.tsx',
  drivers: '../../app/(employee)/employee/drivers/DriversView.tsx',
  carriers: '../../app/(employee)/employee/carriers/CarriersView.tsx',
  carrierSelect: '../../components/carriers/CarrierSelect.tsx',
  verification: '../../app/(employee)/employee/document-verification/DocumentVerificationView.tsx',
  kontrolaFilters: '../../components/opieka/kontrola/KontrolaFilters.tsx',
  kontrolaView: '../../app/(employee)/employee/opieka/kontrola/KontrolaView.tsx',
  kontrolaSection: '../../components/opieka/kontrola/KontrolaSection.tsx',
  audit: '../../app/(employee)/employee/(admin)/audit/AuditView.tsx',
  adminDelegations: '../../app/(employee)/employee/(admin)/delegations/DelegationsView.tsx',
  opiekunDelegations: '../../app/(employee)/employee/opieka/delegations/OpiekunDelegationsView.tsx',
  boardFilters: '../../components/delegations/DelegationsBoardFilters.tsx',
  users: '../../app/(employee)/employee/(admin)/users/UsersListView.tsx',
  claims: '../../app/(employee)/employee/claims/ClaimsListView.tsx',
  gps: '../../app/(employee)/employee/gps/GpsDevicesView.tsx',
  guarantee: '../../components/guarantee/GuaranteeComplianceBoard.tsx',
  km: '../../components/km/KmBoardScreen.tsx',
  transfers: '../../components/transfers/PlannerTransferList.tsx',
  sso: '../../app/(employee)/employee/(admin)/sso/page.tsx',
} as const;

describe('stage 5c — no native select left in web (docs/41 §5 п. 14)', () => {
  it('components/ui/Select.tsx is gone', () => {
    expect(existsSync(join(WEB_ROOT, 'components/ui/Select.tsx'))).toBe(false);
  });

  it('nothing under app/, components/ and lib/ renders <select> or imports components/ui/Select', () => {
    const files = [...sourcesUnder('app'), ...sourcesUnder('components'), ...sourcesUnder('lib')];
    expect(files.length).toBeGreaterThan(300);
    const offenders = files
      .filter((file) => {
        const src = strip(readFileSync(file, 'utf8'));
        return (
          /<select\b|<option\b|<optgroup\b|<Select\b/.test(src) ||
          /components\/ui\/Select['"]/.test(src) ||
          /from ['"]\.{1,2}\/(?:ui\/)?Select['"]/.test(src)
        );
      })
      .map((file) => relative(WEB_ROOT, file));
    expect(offenders).toEqual([]);
  });

  it.each(Object.entries(FILES))('%s: no `components/ui/Select`, no <Select> / <option>', (_key, path) => {
    const src = code(path);
    expect(src).not.toMatch(/components\/ui\/Select['"]/);
    expect(src).not.toMatch(/<Select\b|<select\b|<option\b|<optgroup\b/);
  });
});

describe('«Przewoźnik» filters of the fleet lists — every carrier of the scope (§26.7)', () => {
  it('<CarrierSelect> takes the filter props: the pinned «all» row and the hidden name', () => {
    const one = flat(FILES.carrierSelect);
    expect(one).toContain('allLabel?: string;');
    expect(one).toContain('ariaLabel?: string;');
    expect(one).toContain(
      "return allLabel === undefined ? carriers : [{ value: '', label: allLabel, pinned: true }, ...carriers];",
    );
    expect(one).toContain('ariaLabel={ariaLabel}');
    expect(one).toContain('const carriersQ = useCarrierLookups();');
  });

  it.each([
    ['vehicles', 'vehicles-carrier-filter', 'onChange={(next) => setFilterParam(VEHICLE_CARRIER_PARAM, next)}'],
    ['trailers', 'trailers-carrier-filter', 'onChange={setCarrierId}'],
    ['drivers', 'drivers-carrier-filter', 'onChange={setCarrierId}'],
  ] as const)('%s: <CarrierSelect> from /lookups/carriers, no `useCarriers({ limit: 200 })`', (key, id, onChange) => {
    const src = code(FILES[key]);
    const one = flat(FILES[key]);
    expect(one).toContain(
      `<CarrierSelect id="${id}" ariaLabel={t('filters.carrierLabel')} allLabel={t('filters.allCarriers')} className="sm:max-w-xs" value={carrierId} ${onChange} />`,
    );
    expect(src).not.toMatch(/useCarriers\(/);
  });

  it('«Pojazdy»: the status filter writes the same URL param, six buckets after the pinned «all» row', () => {
    const one = flat(FILES.vehicles);
    expect(one).toContain("{ value: '', label: t('filters.allStatuses'), pinned: true },");
    expect(one).toContain("...VEHICLE_STATUS_OPTIONS.map((s) => ({ value: s, label: tVehStatus(`${s}.tile`) })),");
    expect(one).toContain(
      '<SearchSelect id="vehicles-status-filter" ariaLabel={t(\'filters.statusLabel\')} className="sm:max-w-xs" value={status ?? \'\'} onChange={(next) => setFilterParam(VEHICLE_STATUS_PARAM, next)} options={statusOptions} />',
    );
    // The Kontrola chips and «Wyczyść filtry» are untouched.
    expect(one).toContain("onClick={() => setFilterParam(param, '')}");
    expect(one).toContain('router.replace(pathname, { scroll: false });');
  });

  it('«Naczepy»: the type filter «[SC] name», a failed load retries', () => {
    const one = flat(FILES.trailers);
    expect(one).toContain("{ value: '', label: t('filters.allTypes'), pinned: true },");
    expect(one).toContain('label: tt.shortCode ? `[${tt.shortCode}] ${tt.name}` : tt.name,');
    expect(one).toContain(
      '<SearchSelect id="trailers-type-filter" ariaLabel={t(\'filters.typeLabel\')} className="sm:max-w-xs" value={trailerTypeId} onChange={setTrailerTypeId} options={trailerTypeOptions} loading={typesQ.isLoading} error={typesQ.isError && !typesQ.data} onRetry={() => void typesQ.refetch()} />',
    );
  });
});

describe('filters that keep their own carrier / person source', () => {
  it('«Weryfikacja dokumentów»: the carriers of the queue (login value, file count), not /lookups', () => {
    const src = code(FILES.verification);
    const one = flat(FILES.verification);
    expect(src).not.toMatch(/useCarrierLookups|useCarriers\(/);
    expect(one).toContain(
      "...carrierFilterOptions(queue, filters.carrier).map((option) => ({ value: option.login, label: t('filters.carrierOption', { name: option.label, count: option.count }), ...(option.label !== option.login ? { description: option.login } : {}), })),",
    );
    expect(one).toContain("{ value: '', label: t('filters.allCarriers'), pinned: true },");
    expect(one).toContain("{ value: '', label: t('filters.allKinds'), pinned: true },");
    // The four former optgroups are the groups.
    expect(one).toContain(
      'value: documentTypeValue(ref), label: tDocs(documentTypeTitleKey(ref)), group: tRoot(group.labelKey),',
    );
    expect(one).toContain(
      "<SearchSelect id=\"verification-carrier-filter\" ariaLabel={t('filters.carrier')} className={SELECT_CLASS} value={filters.carrier ?? ''} disabled={isLoading} onChange={(next) => setFilters({ carrier: next || null })} options={carrierOptions} />",
    );
    expect(one).toContain(
      "<SearchSelect id=\"verification-kind-filter\" ariaLabel={t('filters.kind')} className={SELECT_CLASS} value={filters.type ? documentTypeValue(filters.type) : ''} disabled={isLoading} onChange={(next) => setFilters({ type: parseDocumentTypeValue(next) })} options={kindOptions} />",
    );
  });

  it('«Kontrola»: the api\'s filterOptions; «Bez planisty» / «Bez opiekuna» pinned under «Wszyscy …» (W31)', () => {
    const src = code(FILES.kontrolaFilters);
    const one = flat(FILES.kontrolaFilters);
    expect(src).not.toMatch(/useCarrierLookups|useCarriers\(|useOpiekuni|usePlanisci/);
    expect(one).toContain("{ value: '', label: t('carrierAll'), pinned: true },");
    expect(one).toContain("...(c.login !== c.name ? { description: c.login } : {}),");
    expect(one).toContain(
      "{ value: '', label: t('planistaAll'), pinned: true }, { value: KONTROLA_FILTER_NONE, label: t('noPlanista'), pinned: true },",
    );
    expect(one).toContain(
      "{ value: '', label: t('opiekunAll'), pinned: true }, { value: KONTROLA_FILTER_NONE, label: t('noOpiekun'), pinned: true },",
    );
    for (const [id, name, value, handler, options] of [
      ['kontrola-carrier-filter', 'carrier', 'carrier', 'onCarrierChange', 'carrierOptions'],
      ['kontrola-planista-filter', 'planista', 'planista', 'onPlanistaChange', 'planistaOptions'],
      ['kontrola-opiekun-filter', 'opiekun', 'opiekun', 'onOpiekunChange', 'opiekunOptions'],
    ] as const) {
      expect(one).toContain(
        `<SearchSelect id="${id}" ariaLabel={t('${name}')} className="sm:max-w-[14rem]" value={${value} ?? ''} onChange={(next) => ${handler}(orNull(next))} options={${options}} loading={optionsLoading} />`,
      );
    }
    // A URL value reads «Ładowanie…» until the option lists arrive.
    expect(flat(FILES.kontrolaView)).toContain(
      'optionsLoading={ !data && scopeOptions === undefined && !kontrolaQ.isError && !scopeQ.isError }',
    );
  });

  it('«Przewoźnicy»: «Opiekun» — personOptions, named, retried; the onboarding filter «Robocze» only', () => {
    const one = flat(FILES.carriers);
    expect(one).toContain(
      "{ value: '', label: t('filters.allOpiekun'), pinned: true }, ...personOptions(opiekuniQ.data ?? []),",
    );
    expect(one).toContain(
      '{!isOpiekun && ( <SearchSelect id="carriers-opiekun-filter" ariaLabel={t(\'filters.opiekun\')} className="sm:max-w-xs" value={opiekunId} onChange={setOpiekunId} options={opiekunOptions} loading={opiekuniQ.isLoading} error={opiekuniQ.isError && !opiekuniQ.data} onRetry={() => void opiekuniQ.refetch()} /> )}',
    );
    expect(one).toContain(
      '{!isArchive && ( <SearchSelect id="carriers-onboarding-filter" ariaLabel={t(\'filters.onboardingLabel\')} className="sm:max-w-xs" value={onboardingFilter} onChange={(next) => setOnboardingFilter(next as \'\' | \'true\' | \'false\')} options={onboardingOptions} /> )}',
    );
  });
});

describe('status / role / type filters — the pinned «all» row, the state wiring unchanged', () => {
  it.each([
    ['audit', 'audit-target-type-filter', "t('filters.targetType')", "{ value: '', label: t('filters.allTargetTypes'), pinned: true },", 'setTargetType(next); resetCursor();'],
    ['adminDelegations', 'admin-delegations-status-filter', "t('filters.status')", "{ value: '', label: t('filters.allStatuses'), pinned: true },", 'setStatus(next as AdminDelegationStatusFilter); resetCursor();'],
    ['opiekunDelegations', 'opiekun-delegations-status-filter', "t('filters.status')", "{ value: '', label: t('filters.allStatuses'), pinned: true },", "setStatus(next as DelegationStatus | ''); resetCursor();"],
    ['claims', 'claims-status-filter', "t('filters.status')", "{ value: '', label: t('filters.allStatuses'), pinned: true },", "setStatus(next as ClaimStatus | ''); resetCursor();"],
  ] as const)('%s: named, «all» pinned, the cursor reset on a pick', (key, id, name, allRow, onPick) => {
    const one = flat(FILES[key]);
    expect(one).toContain(`<SearchSelect id="${id}" ariaLabel={${name}}`);
    expect(one).toContain(allRow);
    expect(one).toContain(`onChange={(next) => { ${onPick} }}`);
  });

  it('admin «Wyjazdy»: «Anulowane automatycznie» stays the last row', () => {
    expect(flat(FILES.adminDelegations)).toContain(
      "...STATUSES.map((s) => ({ value: s, label: tStatus(s) })), { value: AUTO_CANCELLED_FILTER, label: t('filters.autoCancelled') }, ],",
    );
  });

  it('eksport / weryfikator boards: an id per namespace, «all» pinned', () => {
    const one = flat(FILES.boardFilters);
    expect(one).toContain("id={`${namespace.replace(/\\./g, '-')}-status-filter`}");
    expect(one).toContain("ariaLabel={t('status')}");
    expect(one).toContain("{ value: '', label: t('allStatuses'), pinned: true },");
    expect(one).toContain("onChange={(next) => onStatusChange(next as DelegationStatus | '')}");
  });

  it('users: role and activity, local state', () => {
    const one = flat(FILES.users);
    expect(one).toContain("{ value: '', label: t('filters.allRoles'), pinned: true },");
    expect(one).toContain("{ value: '', label: t('filters.allActive'), pinned: true },");
    expect(one).toContain(
      '<SearchSelect id="users-role-filter" ariaLabel={t(\'filters.role\')} className="sm:max-w-xs" value={role} onChange={(next) => setRole(next as Role | \'\')} options={roleOptions} />',
    );
    expect(one).toContain(
      '<SearchSelect id="users-active-filter" ariaLabel={t(\'filters.activeLabel\')} className="sm:max-w-xs" value={activeFilter} onChange={(next) => setActiveFilter(next as \'\' | \'true\' | \'false\')} options={activeOptions} />',
    );
  });

  it('GPS registry: the status filter shares the toggles\' URL state', () => {
    const one = flat(FILES.gps);
    expect(one).toContain("{ value: '', label: t('filters.statusAll'), pinned: true },");
    expect(one).toContain(
      '<SearchSelect id="gps-status-filter" ariaLabel={t(\'filters.status\')} className="sm:max-w-[14rem]" value={url.status ?? \'\'} onChange={(next) => setStatus(parseGpsStatusParam(next))} options={statusOptions} />',
    );
  });

  it('«Porozumienia» board: the state filter', () => {
    const one = flat(FILES.guarantee);
    expect(one).toContain("{ value: '', label: t('stateAll'), pinned: true },");
    expect(one).toContain(
      '<SearchSelect id="guarantee-state-filter" ariaLabel={t(\'filterState\')} className="sm:max-w-xs" value={stateFilter} onChange={(next) => setStateFilter(next as StateFilter)} options={stateOptions} />',
    );
  });

  it('transfers: the visible label names the picker; «Wszystkie» pinned with its own value', () => {
    const one = flat(FILES.transfers);
    expect(one).toContain('<label htmlFor={id} id={`${id}-label`} className="text-sm font-medium text-text">');
    expect(one).toContain(
      "<SearchSelect id={id} className={cn('h-10 min-w-[160px] flex-1 bg-card sm:max-w-[14rem]')} value={value} onChange={onChange} options={options} />",
    );
    expect(one).toContain("{ value: 'decided', label: t('filter.all'), pinned: true },");
    expect(one).toContain('MINE_FILTERS.map((f) => ({ value: f, label: t(mineFilterLabelKey(f)) })),');
    expect(one).toContain('setDecidedFilter(parseDecidedFilter(v)); decidedPager.reset();');
    expect(one).toContain('setMineFilter(parseMineFilter(v)); minePager.reset();');
  });
});

describe('arrangement pickers — no «all» row', () => {
  it('km board: «Grupuj» / «Sortuj» named by their visible labels, the URL setters kept', () => {
    const one = flat(FILES.km);
    expect(one).toContain('<label htmlFor="km-board-group" id="km-board-group-label">');
    expect(one).toContain(
      '<SearchSelect id="km-board-group" value={groupBy} onChange={(next) => setGroup(parseKmGroupBy(next, groupDefault))} options={groupOptions} className="w-auto min-w-[10rem]" />',
    );
    expect(one).toContain('<label htmlFor="km-board-sort" id="km-board-sort-label">');
    expect(one).toContain(
      '<SearchSelect id="km-board-sort" value={sort} onChange={(next) => setSort(parseKmSort(next))} options={sortOptions} className="w-auto min-w-[10rem]" />',
    );
  });

  it('Kontrola «Sortuj»: an id per section, the value parsed back to a sort', () => {
    const one = flat(FILES.kontrolaSection);
    expect(one).toContain(
      "<SearchSelect id={id} ariaLabel={t('sort')} className={cn('h-9 w-auto max-w-[14rem] text-xs', className)} value={sortToOptionValue(sort)} onChange={(value) => { const next = parseSortOptionValue(value); if (next) onSortChange(next); }} options={options} />",
    );
    for (const [file, anchor] of [
      ['ComparisonSection', 'comparison'],
      ['PonizejSection', 'ponizej'],
      ['PorPostojSection', 'porPostoj'],
      ['PostojSection', 'postoj'],
    ] as const) {
      expect(flat(`../../components/opieka/kontrola/${file}.tsx`)).toContain(
        `<NarrowSortSelect id={\`\${KONTROLA_ANCHOR.${anchor}}-sort\`} columns={columns}`,
      );
    }
  });
});

describe('SSO — the role of a stanowisko saves on a pick', () => {
  const one = flat(FILES.sso);

  it('one trigger per row: its own id and name, disabled while a save runs', () => {
    expect(one).toContain("return `sso-role-${code.replace(/[^A-Za-z0-9_-]/g, '_')}`;");
    expect(one).toContain(
      "<SearchSelect id={roleSelectId(row.code)} ariaLabel={t('roleAria', { stanowisko: row.name })} value={row.role ?? NO_ROLE} disabled={busy} onChange={(value) => void onRoleChange(row, value)} options={roleOptions} />",
    );
    expect(one).toContain('const busy = setM.isPending || deleteM.isPending;');
  });

  it('«Brak dostępu» is the pinned empty row; a pick of it deletes the mapping', () => {
    expect(one).toContain(
      "{ value: NO_ROLE, label: t('noAccess'), pinned: true }, ...AssignableRole.options.map((r) => ({ value: r, label: tRoles(r) })),",
    );
    expect(one).toContain('if (value === NO_ROLE) { await deleteM.mutateAsync(row.code); }');
  });

  it('`sso.roleAria` in both bundles', () => {
    const pl = JSON.parse(read('../../messages/pl.json')) as { sso: Record<string, unknown> };
    const en = JSON.parse(read('../../messages/en.json')) as { sso: Record<string, unknown> };
    expect(pl.sso.roleAria).toBe('Rola — {stanowisko}');
    expect(en.sso.roleAria).toBe('Role — {stanowisko}');
  });
});
