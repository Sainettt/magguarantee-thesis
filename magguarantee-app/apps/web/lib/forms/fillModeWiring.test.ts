// docs/14 §19.12 — «Tryb uzupełniania danych»: the wiring of the four create
// forms, the staff banner, the one hook and the «Ustawienia» section.
//
// No DOM in the web tests (vitest.config.ts): the rules themselves are pinned
// in `fillMode.test.ts`, `dataFillMode.test.ts`, `dataFillModeSettings.test.ts`;
// this file pins that every surface routes through them — the same pattern as
// the `sources` blocks of `pendingJump.test.ts` / `pendingFill.test.ts`.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { FILL_MODE_OPTIONAL_KEYS, PENDABLE_FIELDS, type PendingEntity } from '@magguarantee/shared';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
/** Comments out — a note may mention anything. */
const code = (path: string) =>
  read(path)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

const FORMS = {
  carrier: '../../app/(employee)/employee/carriers/CarrierFormDialog.tsx',
  vehicle: '../../app/(employee)/employee/vehicles/VehicleFormDialog.tsx',
  trailer: '../../app/(employee)/employee/trailers/TrailerFormDialog.tsx',
  driver: '../../app/(employee)/employee/drivers/DriverFormDialog.tsx',
} as const satisfies Record<PendingEntity, string>;

const ENTITIES = ['carrier', 'vehicle', 'trailer', 'driver'] as const satisfies readonly PendingEntity[];

const PREVIEW_VAR: Record<PendingEntity, string> = {
  carrier: 'previewCarrierKeys',
  vehicle: 'previewVehicleKeys',
  trailer: 'previewTrailerKeys',
  driver: 'previewDriverKeys',
};

/** The resolver choice of each form: edit → its schema; create → fill / strict by the LIVE mode. */
const RESOLVER: Record<PendingEntity, RegExp> = {
  carrier: /isEdit\s*\?\s*carrierEditFormSchema\s*:\s*fillMode\s*\?\s*carrierFillModeFormSchema\s*:\s*carrierCreateFormSchema/,
  vehicle: /isEdit\s*\?\s*vehicleEditFormSchemaFor\(pending\)\s*:\s*fillMode\s*\?\s*vehicleFillModeFormSchema\s*:\s*CreateVehicleSchema/,
  trailer: /isEdit\s*\?\s*UpdateTrailerObjectSchema[^:]*:\s*fillMode\s*\?\s*trailerFillModeFormSchema\s*:\s*CreateTrailerSchema/,
  driver: /!isEdit && fillMode \? driverFillModeFormSchema : CreateDriverSchema/,
};

describe('the four create forms', () => {
  for (const entity of ENTITIES) {
    const src = () => code(FORMS[entity]);

    it(`${entity}: follows the LIVE mode through useCreateFillMode (create only)`, () => {
      expect(src()).toMatch(/const fill = useCreateFillMode\(\{\s*open,\s*isEdit,/);
      expect(src()).toContain('const fillMode = fill.fillMode;');
    });

    it(`${entity}: the resolver — the api's relaxed schema only for a create in the mode`, () => {
      expect(src()).toMatch(RESOLVER[entity]);
    });

    it(`${entity}: the mode coming on drops the errors of the now-optional keys`, () => {
      expect(src()).toContain(`fillModeRelaxedKeys('${entity}')`);
    });

    it(`${entity}: the notice is the FIRST thing in the body, with the form's own consequence (§19.13.5 BR12)`, () => {
      expect(src()).toMatch(
        // `{}` — what `code()` leaves of a JSX comment.
        new RegExp(
          String.raw`<FormDialogBody>\s*(?:\{\}\s*)?\{fill\.notice && <DataFillModeNotice variant=\{fill\.notice\} entity="${entity}" \/>\}`,
        ),
      );
    });

    it(`${entity}: the footer count — only without a validation line (D7)`, () => {
      expect(src()).toMatch(
        new RegExp(
          `<FormDialogFooter>\\s*\\{(attachmentError|documents\\.summary) \\? \\([\\s\\S]*?\\) : \\(\\s*` +
            `fillMode && <DataFillModeSummary entity="${entity}" keys=\\{${PREVIEW_VAR[entity]}\\} \\/>\\s*\\)\\}`,
        ),
      );
    });

    it(`${entity}: the preview badges and the count read the same list (fillModePreviewKeys)`, () => {
      expect(src()).toMatch(
        new RegExp(
          `const ${PREVIEW_VAR[entity]} = fillMode\\s*\\?\\s*fillModePreviewKeys\\(\\s*'${entity}',\\s*form\\.watch\\(\\) as Record<string, unknown>`,
        ),
      );
      expect(src()).toContain(`const previewKeys: readonly string[] = ${PREVIEW_VAR[entity]};`);
    });

    it(`${entity}: the \`*\` of every value-pendable field comes from createFieldRequired`, () => {
      expect(src()).toContain(`const req = (key: string) => createFieldRequired('${entity}', key, fillMode);`);
      const keys = [...src().matchAll(/required=\{req\((?:'(\w+)'|key)\)\}/g)].flatMap((m) =>
        m[1] !== undefined ? [m[1]] : ['rateDe', 'rateUe', 'rateExport', 'rateImport'],
      );
      expect([...keys].sort()).toEqual([...PENDABLE_FIELDS[entity]].sort());
      // Every one of them is an optional key of the mode (shared list, not a web copy).
      for (const key of keys) {
        expect(FILL_MODE_OPTIONAL_KEYS[entity] as readonly string[]).toContain(key);
      }
    });

    it(`${entity}: a save in the mode is remembered, and its 400 / 422 re-reads the mode first`, () => {
      const s = src();
      expect(s.match(/fill\.markSubmit\(\);/g)).toHaveLength(1);
      expect(s).toMatch(/fill\.markSubmit\(\);\s*createM\.mutate\(/);
      expect(s).toMatch(
        /async function handleSubmitError\(err: unknown\) \{[\s\S]*?if \(await fill\.recheckAfterRefusal\(err\)\) return;/,
      );
      expect(s.match(/onError: \(err\) => void handleSubmitError\(err\),/g)).toHaveLength(2);
      // The strict re-check after a refusal found the mode off.
      expect(s).toContain('onStrictRecheck: () => void strictRecheck(),');
      expect(s).toMatch(/async function strictRecheck\(\) \{\s*const valid = await form\.trigger\(\);/);
    });
  }

  it('the edits tolerate the FIELD marks only (a non-field mark has no value)', () => {
    for (const entity of ['vehicle', 'trailer', 'driver'] as const) {
      expect(code(FORMS[entity])).toContain(
        `const toleratedFields = isEdit && ${entity} ? pendingFieldKeysOf('${entity}', ${entity}.pendingFields) : [];`,
      );
    }
  });
});

describe('per form', () => {
  it('vehicle: «Certyfikat L» starts unanswered in the mode, «Nie» otherwise', () => {
    const src = code(FORMS.vehicle);
    expect(src).toContain('certificateL: fillMode ? (null as unknown as boolean) : false,');
    // A draft's «Nie» is no answer in the mode; the mode coming on un-answers an untouched «Nie».
    expect(src).toMatch(/draft\.hydrate\(\);\s*if \(fillMode && form\.getValues\('certificateL'\) === false\)/);
    expect(src).toMatch(
      /form\.getValues\('certificateL'\) === false && !form\.getFieldState\('certificateL'\)\.isDirty/,
    );
  });

  // §19.12.9 W7 (docs/37 decision 2): only carrier + plate are required.
  it('vehicle: «Planista» / «Zespół» — no `*` in the mode, «Wybierz…» = «na razie brak»', () => {
    const src = code(FORMS.vehicle);
    expect(src).toContain("required={plannerMode === 'choose' && !fillMode}");
    expect(src).toMatch(/<VehicleTeamField[\s\S]*?required=\{!fillMode\}[\s\S]*?\/>/);
    expect(src).toContain('plannerChoiceForTeam(formPlannerId, fillMode)');
    expect(src).toMatch(
      /vehicleAssignmentSubmitValues\(values, \{\s*plannerMode,\s*teamField: teamFieldForForm\(values\.plannerId\),\s*emptyIsNone: fillMode,\s*\}\)/,
    );
    expect(src).toMatch(
      /vehicleAssignmentWarningShown\(\{[\s\S]*?teamValue: dispatchTeamId,\s*emptyIsNone: fillMode,\s*\}\)/,
    );
    // The mode coming on drops a strict-time «choose an answer» error.
    expect(src).toMatch(/form\.clearErrors\(\[[\s\S]*?'plannerId',\s*'dispatchTeamId',\s*\]\)/);
    // Not marks — never in the footer count.
    expect(PENDABLE_FIELDS.vehicle as readonly string[]).not.toContain('plannerId');
    expect(PENDABLE_FIELDS.vehicle as readonly string[]).not.toContain('dispatchTeamId');
  });

  it('the planner / team fields keep their `*` by default (strict create, edit unchanged)', () => {
    expect(code('../../components/vehicles/VehiclePlannerField.tsx')).toContain(
      "required={required ?? mode === 'choose'}",
    );
    const team = code('../../components/vehicles/VehicleTeamField.tsx');
    expect(team).toContain('required = true,');
    // docs/41 stage 5a — the label carries the id the <SearchSelect> trigger is named by.
    expect(team).toContain('<FormLabel id={LABEL_ID} htmlFor={FIELD_ID} required={required}>');
  });

  it('vehicle: the umowa GPS rule knows the mode (create) and the mark (D10, edit)', () => {
    expect(code(FORMS.vehicle)).toMatch(
      /gpsScanState\(\{[\s\S]*?fillMode,\s*marked: pending\.includes\('gpsAgreementScan'\),\s*\}\)/,
    );
  });

  it('trailer: TRAILER_STD_TYPE_MISSING → under «Typ naczepy», focused, no toast', () => {
    const src = code(FORMS.trailer);
    expect(src).toMatch(
      /if \(isTrailerStdTypeMissing\(err\)\) \{\s*form\.setError\(\s*'trailerTypeId',\s*\{ type: 'server', message: t\('errors\.stdTypeMissing'\) \},\s*\{ shouldFocus: true \},\s*\);\s*return;\s*\}/,
    );
  });

  it('trailer / driver: the file under a checkbox — by the mode (create) or the mark (edit)', () => {
    expect(code(FORMS.trailer)).toContain(
      "const certFileTolerated = fillMode || fileSlotTolerated(pending, 'certXlFile');",
    );
    expect(code(FORMS.trailer)).toContain('fileRequired={!certFileTolerated}');
    expect(code(FORMS.driver)).toContain(
      "const adrFileTolerated = fillMode || fileSlotTolerated(pending, 'adrCertificateFile');",
    );
    expect(code(FORMS.driver)).toContain('fileRequired={!adrFileTolerated}');
  });

  it('carrier: documents follow the mode; the e-mail hint (D11) while the e-mail is empty', () => {
    const src = code(FORMS.carrier);
    expect(src).toContain('useCarrierFormDocuments({ form, carrier, open, fillMode })');
    expect(src).toContain('fillMode={fillMode}');
    expect(src).toContain('const emailHintShown = fillMode && isEmptyFormValue(watchedPending[0]);');
    expect(src).toMatch(/aria-describedby=\{\s*\[pendingDescribedBy\('email'\), emailHintShown \? 'carrier-email-fill-hint' : null\]/);
    // Login, name and opiekun keep their `*` (decision 2).
    expect(src).toMatch(/label=\{t\('fields\.name'\)\}\s*required\s/);
    expect(src).toMatch(/label=\{t\('fields\.opiekun'\)\}\s*required\s/);
  });

  it('carrier documents (D12): no `*` on the registry, one hint line, no preview badge', () => {
    const src = code('../../app/(employee)/employee/carriers/CarrierRequiredDocuments.tsx');
    expect(src).toContain("{fillMode && <p className=\"text-xs text-text-sub\">{tFill('carrierDocsHint')}</p>}");
    expect(src).toContain('required={!isEdit && !fillMode}');
    expect(src).not.toContain('PendingDataBadge');
  });
});

describe('the banner, the hook, the settings section', () => {
  it('EmployeeShell: the banner first in <main>', () => {
    expect(code('../../components/layout/EmployeeShell.tsx')).toMatch(
      /<main className="flex-1 min-w-0">\s*(?:\{\}\s*)?<DataFillModeBanner \/>\s*\{children\}\s*<\/main>/,
    );
  });

  it('the banner: a note (not an alert), «Ustawienia» only with limits.manage, hidden per session', () => {
    const src = code('../../components/layout/DataFillModeBanner.tsx');
    expect(src).toContain('role="note"');
    expect(src).not.toContain('role="alert"');
    expect(src).toContain("const canManage = useCan('limits.manage');");
    expect(src).toMatch(/\{canManage \? \(\s*<Link\s+href="\/employee\/settings#data-fill-mode"/);
    expect(src).toContain('window.sessionStorage');
    expect(src).not.toContain('localStorage');
    // A real «off» forgets the «×» — not «not known yet».
    expect(src).toContain('const offKnown = mode.known && !mode.active;');
  });

  it('useDataFillMode: only for a creator, fresh on focus, a failed read is «off» without a toast', () => {
    const src = code('../hooks/useDataFillMode.ts');
    expect(src).toContain("const CREATOR_RIGHTS = ['carriers.write', 'fleet.write'] as const;");
    expect(src).toContain('enabled: canCreate,');
    expect(src).toContain('refetchOnWindowFocus: true,');
    expect(src).toContain('staleTime: 60_000,');
    expect(src).toContain('meta: SUPPRESS_GLOBAL_ERROR,');
    expect(src).toContain('businessTodayIso()');
  });

  it('«Ustawienia»: the section in its own card with the banner link target', () => {
    const src = code('../../app/(employee)/employee/(admin)/settings/SettingsView.tsx');
    expect(src).toMatch(/id="data-fill-mode"[\s\S]*?<DataFillModeSettingsSection \/>/);
  });

  it('the section: no Switch (D1), the api 422 lands under the date, off sends `until: null`', () => {
    const src = code('../../app/(employee)/employee/(admin)/settings/DataFillModeSettingsSection.tsx');
    expect(src).not.toMatch(/\bSwitch\b/);
    expect(src).toContain('<Checkbox');
    expect(src).toMatch(/if \(isDataFillModeUntilInPast\(err\)\) \{\s*form\.setError\('until'/);
    expect(src).toContain('const body = dataFillModePayload(values);');
    expect(src).toContain('min={today}');
  });
});
