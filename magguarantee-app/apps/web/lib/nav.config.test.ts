// docs/25 §3 B4 — the employee nav moved from `roles` to `permission` (+ a
// `roles` scope qualifier on the two «Wyjazdy» entries). GOLDEN is the output
// of the pre-B4 `filterNavForRole(role)`, captured from that code and frozen
// here: for every role and leader variant, with the permissions `/auth/me`
// sends today (`permissionsFor(role, lider)`), the visible keys and their
// order must not change.
//
// Additions since the freeze (each one a deliberate new entry, not drift):
//   2026-11-02 — `document-verification` right after `claims` for admin and
//   pracownik (docs/14 §19.4 C.2, `carrier_documents.verify`); the opiekun
//   does not get it.
//   2026-11-04 — `settings` («Ustawienia», docs/31 §3 п. 27 / docs/14 §20.10)
//   right after `limits` for admin (`limits.manage`); nobody else gets it.
//   The «Kontrola» tab (`/employee/opieka/kontrola`) is NOT a nav entry — it
//   lives under «Moja opieka».
//   2026-11-05 — `gps-devices` («Urządzenia GPS», docs/31 §6.3 / docs/14
//   §20.9.1, `gps_devices.read`): admin after `trailer-types` (the pair
//   «Naczepy · Typy naczep» stays together), opiekun right after `trailers`.

import { describe, expect, it } from 'vitest';
import { RoleSchema, type Role } from '@magguarantee/shared';

import {
  effectivePermissionsFor,
  effectivePermissionsOf,
  permissionsFor,
} from './auth/permissions';
import { EMPLOYEE_NAV, EMPLOYEE_SHELL_ROLES, filterNav } from './nav.config';

const GOLDEN: Readonly<Record<Role, readonly string[]>> = {
  admin: [
    'dashboard',
    'claims',
    'document-verification',
    'opieka',
    'alerts',
    'moje-pojazdy',
    'carriers',
    'vehicles',
    'transfers',
    'drivers',
    'trailers',
    'trailer-types',
    'gps-devices',
    'teams',
    'delegations',
    'limits',
    'settings',
    'users',
    'sso',
    'audit',
    'diagnostics',
  ],
  pracownik: ['dashboard', 'claims', 'document-verification'],
  opiekun: [
    'opieka',
    'alerts',
    'moje-pojazdy',
    'opieka-delegations',
    'carriers',
    'vehicles',
    'transfers',
    'drivers',
    'trailers',
    'gps-devices',
  ],
  planista: [],
  dyspozytor: [],
  przewoznik: [],
  eksport: [],
  weryfikator: [],
};

const ALL_ROLES: readonly Role[] = RoleSchema.options;

const keys = (role: Role, lider: boolean): string[] =>
  filterNav(permissionsFor(role, lider), role).map((l) => l.key);

describe('filterNav — golden per role (pre-B4 output)', () => {
  it('covers all 8 roles', () => {
    expect(Object.keys(GOLDEN).sort()).toEqual([...ALL_ROLES].sort());
  });

  describe.each(ALL_ROLES)('%s', (role) => {
    it.each([false, true])('lider: %s', (lider) => {
      expect(keys(role, lider)).toEqual(GOLDEN[role]);
    });

    it('an api without `permissions` (rolling deploy) yields the same nav', () => {
      for (const lider of [false, true]) {
        const legacyUser = { role, lider };
        expect(
          filterNav(effectivePermissionsOf(legacyUser), role).map((l) => l.key),
        ).toEqual(GOLDEN[role]);
      }
    });
  });
});

describe('nav config invariants', () => {
  it('keys are unique', () => {
    const all = EMPLOYEE_NAV.map((l) => l.key);
    expect(new Set(all).size).toBe(all.length);
  });

  it('only the two «Wyjazdy» entries carry a role scope qualifier', () => {
    expect(
      EMPLOYEE_NAV.filter((l) => l.roles !== undefined).map((l) => [l.key, l.roles]),
    ).toEqual([
      ['opieka-delegations', ['opiekun']],
      ['delegations', ['admin']],
    ]);
  });

  it('the shell scope is exactly the roles with a non-empty nav', () => {
    expect([...EMPLOYEE_SHELL_ROLES].sort()).toEqual(
      ALL_ROLES.filter((r) => GOLDEN[r].length > 0).sort(),
    );
  });

  it('a permission is enough on its own — no hidden role check besides the scope', () => {
    // Every permission-only entry shows for an employee-shell role holding just
    // that permission (what B6 overrides will rely on).
    for (const link of EMPLOYEE_NAV.filter((l) => l.roles === undefined)) {
      const rule = typeof link.permission === 'string' ? [link.permission] : link.permission;
      expect(filterNav([rule[0]!], 'pracownik').map((l) => l.key)).toContain(link.key);
    }
  });
});

// docs/14 §19.4 C.1 / C.2 — «Weryfikacja dokumentów».
describe('nav — document verification entry', () => {
  const entry = EMPLOYEE_NAV.find((l) => l.key === 'document-verification');

  it('is spelled as C.2 gives it', () => {
    expect(entry).toEqual({
      key: 'document-verification',
      href: '/employee/document-verification',
      labelKey: 'nav.documentVerification',
      iconName: 'FileCheck2',
      permission: 'carrier_documents.verify',
    });
  });

  it('sits immediately after «Wnioski»', () => {
    const keys = EMPLOYEE_NAV.map((l) => l.key);
    expect(keys.indexOf('document-verification')).toBe(keys.indexOf('claims') + 1);
  });

  it('a pracownik whose `carrier_documents.verify` was revoked does not see it', () => {
    const permissions = effectivePermissionsFor('pracownik', false, [], [
      'carrier_documents.verify',
    ]);
    expect(filterNav(permissions, 'pracownik').map((l) => l.key)).toEqual([
      'dashboard',
      'claims',
    ]);
  });

  it('the opiekun never sees it — a stored grant of `.verify` is ignored (not grantable)', () => {
    const permissions = effectivePermissionsFor('opiekun', true, ['carrier_documents.verify'], []);
    expect(permissions).not.toContain('carrier_documents.verify');
    expect(filterNav(permissions, 'opiekun').map((l) => l.key)).not.toContain(
      'document-verification',
    );
  });
});

// docs/31 §3 п. 27 / docs/14 §20.10 (2026-11-04) — admin «Ustawienia».
describe('nav — settings entry', () => {
  const entry = EMPLOYEE_NAV.find((l) => l.key === 'settings');

  it('is spelled as §20.10 gives it', () => {
    expect(entry).toEqual({
      key: 'settings',
      href: '/employee/settings',
      labelKey: 'nav.settings',
      iconName: 'SlidersHorizontal',
      permission: 'limits.manage',
    });
  });

  it('sits immediately after «Limity»', () => {
    const keys = EMPLOYEE_NAV.map((l) => l.key);
    expect(keys.indexOf('settings')).toBe(keys.indexOf('limits') + 1);
  });

  it('an admin whose `limits.manage` was revoked sees neither «Limity» nor «Ustawienia»', () => {
    const permissions = effectivePermissionsFor('admin', false, [], ['limits.manage']);
    const keys = filterNav(permissions, 'admin').map((l) => l.key);
    expect(keys).not.toContain('limits');
    expect(keys).not.toContain('settings');
  });
});

// docs/31 §6.3 / docs/14 §20.9.1 (2026-11-05) — «Urządzenia GPS».
describe('nav — GPS devices entry', () => {
  const entry = EMPLOYEE_NAV.find((l) => l.key === 'gps-devices');

  it('is spelled as §20.9.1 gives it', () => {
    expect(entry).toEqual({
      key: 'gps-devices',
      href: '/employee/gps',
      labelKey: 'nav.gpsDevices',
      iconName: 'Satellite',
      permission: 'gps_devices.read',
    });
  });

  it('follows «Typy naczep» for admin and «Naczepy» for the opiekun', () => {
    const admin = keys('admin', false);
    expect(admin.slice(admin.indexOf('trailers'), admin.indexOf('trailers') + 3)).toEqual([
      'trailers',
      'trailer-types',
      'gps-devices',
    ]);
    const opiekun = keys('opiekun', false);
    expect(opiekun[opiekun.indexOf('trailers') + 1]).toBe('gps-devices');
  });

  it('pracownik never sees it', () => {
    expect(keys('pracownik', false)).not.toContain('gps-devices');
  });
});
