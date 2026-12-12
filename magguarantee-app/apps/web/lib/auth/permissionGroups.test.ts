// docs/14 A.5 / A.12 — every catalog permission has a domain and a PL/EN label,
// domains follow the catalog sections, labels follow the convention.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createTranslator, type AbstractIntlMessages } from 'next-intl';
import { describe, expect, it } from 'vitest';

import {
  PERMISSION_GROUPS,
  groupPermissions,
  permissionGroupKey,
  permissionGroupOf,
  permissionLabelKey,
  sortPermissions,
} from './permissionGroups';
import { PERMISSIONS, type Permission } from './permissions';

type Messages = { [key: string]: string | Messages };

function load(locale: 'pl' | 'en'): Messages {
  const file = fileURLToPath(new URL(`../../messages/${locale}.json`, import.meta.url));
  return JSON.parse(readFileSync(file, 'utf8')) as Messages;
}

function lookup(messages: Messages, key: string): unknown {
  let node: unknown = messages;
  for (const part of key.split('.')) {
    if (typeof node !== 'object' || node === null) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

const LOCALES = ['pl', 'en'] as const;

// Given verbatim by docs/14 A.12 although it is 47 characters long.
const LENGTH_EXEMPT: readonly Permission[] = ['claims.verify_pending_authorization'];

describe('permission domains (A.5)', () => {
  // 50 since 2026-11-04: `gps_devices.read` / `.manage` (docs/31 §6.2, stage 10).
  // 51 since 2026-11-06: `delegations.restore` (docs/33 §4.2).
  // 52 since 2026-11-06: `gps_devices.rename` (admin rename of a GPS device number).
  // 53 since 2026-11-10: `live.subscribe` (docs/35 stage 2, SSE live updates).
  // 54 since 2026-11-12: `push.subscribe` (docs/35 stage 5, browser push).
  // 55 since 2026-11-20: `fleet.carrier_fields.write` (docs/38 stage 2, trailer mats by the carrier).
  // 56 since 2026-11-24: `carriers.archive` (docs/39 stage 1, carrier archive / restore).
  // 57 since 2026-12-10: `carriers.read_own` (docs/42 stage 2, «Moja firma» of the carrier).
  it('the catalog has 55 permissions', () => {
    expect(PERMISSIONS).toHaveLength(55);
  });

  it('live.subscribe and push.subscribe form the «notifications» domain', () => {
    expect(PERMISSIONS.filter((p) => permissionGroupOf(p) === 'notifications')).toEqual([
      'live.subscribe',
      'push.subscribe',
    ]);
  });

  it.each(PERMISSIONS)('%s has a domain', (p) => {
    expect(permissionGroupOf(p)).toBeDefined();
  });

  it('a prefix belongs to one domain only', () => {
    const prefixes = PERMISSION_GROUPS.flatMap((g) => g.prefixes);
    expect(new Set(prefixes).size).toBe(prefixes.length);
  });

  it('every domain owns at least one permission', () => {
    for (const g of PERMISSION_GROUPS) {
      expect(PERMISSIONS.some((p) => permissionGroupOf(p) === g.id)).toBe(true);
    }
  });

  it('domains are contiguous catalog sections, in catalog order', () => {
    const sequence = PERMISSIONS.map((p) => permissionGroupOf(p));
    const runs = sequence.filter((g, i) => i === 0 || g !== sequence[i - 1]);
    expect(runs).toEqual(PERMISSION_GROUPS.map((g) => g.id));
  });

  it('sortPermissions = catalog order, deduplicated', () => {
    expect(sortPermissions(['km.read', 'claims.read', 'km.read', 'audit.read'])).toEqual([
      'claims.read',
      'km.read',
      'audit.read',
    ]);
  });

  it('groupPermissions keeps only non-empty domains, in domain order', () => {
    expect(groupPermissions(['km.verify', 'claims.read', 'vehicles.read', 'km.read'])).toEqual([
      { group: 'claims', permissions: ['claims.read'] },
      { group: 'fleet', permissions: ['vehicles.read'] },
      { group: 'delegations', permissions: ['km.read', 'km.verify'] },
    ]);
    expect(groupPermissions([])).toEqual([]);
  });
});

describe.each(LOCALES)('permission labels — %s', (locale) => {
  const messages = load(locale);
  const t = createTranslator({
    locale,
    messages: messages as AbstractIntlMessages,
    namespace: 'permissions',
    onError: (error) => {
      throw error;
    },
  });

  it.each(PERMISSIONS)('%s has a label', (p) => {
    const raw = lookup(messages, `permissions.${permissionLabelKey(p)}`);
    expect(typeof raw).toBe('string');
    expect(t(permissionLabelKey(p))).not.toBe(p);
  });

  it('labels follow the convention: ≤ 45 chars, capitalised, no final dot, not an id', () => {
    for (const p of PERMISSIONS) {
      const label = t(permissionLabelKey(p));
      if (!LENGTH_EXEMPT.includes(p)) expect(label.length, p).toBeLessThanOrEqual(45);
      expect(label[0], p).toBe(label[0]?.toUpperCase());
      expect(label.endsWith('.'), p).toBe(false);
      expect(label.includes('_'), p).toBe(false);
    }
  });

  it('no two permissions share a label', () => {
    const labels = PERMISSIONS.map((p) => t(permissionLabelKey(p)));
    expect(new Set(labels).size).toBe(labels.length);
  });

  it('the label tree has no keys outside the catalog', () => {
    const flatten = (node: Messages, prefix: string): string[] =>
      Object.entries(node).flatMap(([k, v]) =>
        typeof v === 'string' ? [`${prefix}${k}`] : flatten(v, `${prefix}${k}.`),
      );
    const labels = lookup(messages, 'permissions.labels') as Messages;
    expect(flatten(labels, '').sort()).toEqual([...PERMISSIONS].sort());
  });

  it('every domain heading and the leader suffix exist', () => {
    for (const g of PERMISSION_GROUPS) {
      expect(typeof lookup(messages, `permissions.${permissionGroupKey(g.id)}`)).toBe('string');
    }
    expect(typeof lookup(messages, 'permissions.liderSuffix')).toBe('string');
  });

  it('the labels docs/14 A.12 gives verbatim', () => {
    const given: Partial<Record<Permission, [string, string]>> = {
      'carrier_documents.read': ['Podgląd dokumentów firmy i floty', 'View company and fleet documents'],
      // Renamed 2026-11-02 (docs/30 §6 «Этап 6» open item, stage 7): the right
      // covers the fleet groups of the «Dokumenty» tab too (docs/30 §3 row 10),
      // so «…firmy» / «company» undersold it.
      'carrier_documents.add': ['Dodawanie dokumentów przewoźnika', 'Add carrier documents'],
      // Renamed 2026-11-04 (docs/14 A.12): since that day the right also
      // gates deleting fleet files (the three fleet DELETE routes and
      // `removeAttachmentIds` of the vehicle / trailer / driver PATCH).
      'carrier_documents.delete': ['Usuwanie dokumentów przewoźnika', 'Delete carrier documents'],
      'claims.read': ['Podgląd wniosków', 'View claims'],
      'claims.verify': ['Weryfikacja wniosków', 'Verify claims'],
      'claims.verify_pending_authorization': [
        'Weryfikacja wniosków czekających na autoryzację',
        'Verify claims awaiting authorisation',
      ],
      'dashboard.read': ['Podgląd pulpitu', 'View dashboard'],
      'vehicles.rates.read': ['Podgląd stawek ciągnika', 'View vehicle rates'],
      'vehicles.fuel_card.read': ['Podgląd karty paliwowej', 'View fuel card'],
      'fleet.write': ['Edycja floty (ciągniki, kierowcy, naczepy)', 'Edit fleet (vehicles, drivers, trailers)'],
      'km.verify': ['Weryfikacja przebiegu dziennego', 'Verify daily mileage'],
      'panel.opiekun': ['Panel opiekuna', 'Carrier-success manager panel'],
    };
    for (const [p, [pl, en]] of Object.entries(given) as [Permission, [string, string]][]) {
      expect(t(permissionLabelKey(p))).toBe(locale === 'pl' ? pl : en);
    }
  });
});
