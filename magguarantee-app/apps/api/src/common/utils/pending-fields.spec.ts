import { AuditContext, type AuditContextStore } from '../audit';
import { makeAuthUser, withoutPermission } from '../testing/make-auth-user';
import {
  auditPendingMarksAdded,
  auditPendingMarksSynced,
  auditStaleMarksDropped,
  hidePendingFromCarrier,
  hideVehiclePendingFrom,
  hidesPendingFrom,
  pendingFieldsAfterSave,
  pendingFieldsAfterState,
  pendingFieldsAfterSync,
} from './pending-fields';

// docs/36 §3.1 p. 11 (when the api writes the marks), decision 11 (who sees
// them) and decision 15 (rate keys only to a viewer who sees the rates). The
// clearing RULE itself is `clearedPendingKeys` in shared — tested there; here
// only the api wrapper.

describe('pendingFieldsAfterSave', () => {
  it('answers the keys that stay when the save clears one', () => {
    expect(
      pendingFieldsAfterSave('carrier', ['nip', 'accountEur'], { accountEur: 'PL61 1090' }),
    ).toEqual(['nip']);
  });

  it('answers [] when the save clears the last key', () => {
    expect(pendingFieldsAfterSave('driver', ['phone'], { phone: '+48 600' })).toEqual([]);
  });

  it('answers undefined when nothing changes (nothing pending / nothing cleared)', () => {
    expect(pendingFieldsAfterSave('vehicle', [], { certificateL: true })).toBeUndefined();
    expect(pendingFieldsAfterSave('carrier', ['nip'], { phone: '+48 600' })).toBeUndefined();
  });

  it('decision 15: a rate (0 included) and a licence date clear', () => {
    expect(
      pendingFieldsAfterSave('vehicle', ['rateDe', 'rateUe'], { rateDe: 0 }),
    ).toEqual(['rateUe']);
    expect(
      pendingFieldsAfterSave('driver', ['licenseExpiry'], { licenseExpiry: '2027-03-31' }),
    ).toEqual([]);
    expect(pendingFieldsAfterSave('vehicle', ['rateDe'], { rateDe: null })).toBeUndefined();
    expect(
      pendingFieldsAfterSave('driver', ['licenseExpiry'], { licenseExpiry: null }),
    ).toBeUndefined();
  });

  it('null never clears', () => {
    expect(
      pendingFieldsAfterSave('carrier', ['contactPerson', 'accountEur'], {
        contactPerson: null,
        accountEur: null,
      }),
    ).toBeUndefined();
  });

  it('a placeholder e-mail does not clear the email mark', () => {
    expect(
      pendingFieldsAfterSave('carrier', ['email'], { email: 'brak+pwz@myfloat.invalid' }),
    ).toBeUndefined();
  });

  it('writes a de-duplicated list (a changed list, even with no key cleared)', () => {
    expect(pendingFieldsAfterSave('trailer', ['sideClearance', 'sideClearance'], {})).toEqual([
      'sideClearance',
    ]);
  });
});

describe('hidePendingFromCarrier', () => {
  const item = { id: 'v-1', pendingFields: ['certificateL', 'type'] };

  it('blanks the marks for a przewoźnik', () => {
    const out = hidePendingFromCarrier(item, makeAuthUser('przewoznik'));
    expect(out).toEqual({ id: 'v-1', pendingFields: [] });
    // The input is not mutated.
    expect(item.pendingFields).toEqual(['certificateL', 'type']);
  });

  it.each(['admin', 'opiekun', 'planista', 'dyspozytor', 'pracownik'] as const)(
    'keeps them for staff (%s)',
    (role) => {
      expect(hidePendingFromCarrier(item, makeAuthUser(role))).toBe(item);
    },
  );

  it('keeps them without a viewer (internal callers)', () => {
    expect(hidePendingFromCarrier(item, undefined)).toBe(item);
    expect(hidesPendingFrom(undefined)).toBe(false);
  });
});

describe('hideVehiclePendingFrom (decisions 11, 15)', () => {
  const item = {
    id: 'v-1',
    pendingFields: ['certificateL', 'rateDe', 'type', 'rateUe', 'rateExport', 'rateImport'],
  };

  it('blanks the marks for a przewoźnik (he holds the rates, decision 11 wins)', () => {
    expect(hideVehiclePendingFrom(item, makeAuthUser('przewoznik'))).toEqual({
      id: 'v-1',
      pendingFields: [],
    });
  });

  it('drops the rate keys for a dyspozytor (no vehicles.rates.read), order kept', () => {
    const out = hideVehiclePendingFrom(item, makeAuthUser('dyspozytor'));
    expect(out).toEqual({ id: 'v-1', pendingFields: ['certificateL', 'type'] });
    // The input is not mutated.
    expect(item.pendingFields).toHaveLength(6);
  });

  it.each(['admin', 'opiekun', 'planista'] as const)(
    'keeps them for %s (vehicles.rates.read) — the same object',
    (role) => {
      expect(hideVehiclePendingFrom(item, makeAuthUser(role))).toBe(item);
    },
  );

  it('follows the capability, not the role', () => {
    const opiekunNoRates = withoutPermission(makeAuthUser('opiekun'), 'vehicles.rates.read');
    expect(hideVehiclePendingFrom(item, opiekunNoRates).pendingFields).toEqual([
      'certificateL',
      'type',
    ]);
  });

  it('a viewer without rates but nothing to drop gets the same object', () => {
    const clean = { id: 'v-2', pendingFields: ['certificateL'] };
    expect(hideVehiclePendingFrom(clean, makeAuthUser('dyspozytor'))).toBe(clean);
  });

  it('keeps everything without a viewer (internal callers)', () => {
    expect(hideVehiclePendingFrom(item, undefined)).toBe(item);
  });
});

// docs/37 §4.6 — the state-based clearing of the non-field marks (the rule is
// shared `stalePendingKeys`; here only the api wrapper and the audit note).
describe('pendingFieldsAfterState', () => {
  const vehicle = { gpsDevice: null, gb: true, it: true, fr: null, attachments: [] };

  it('answers the new list when a non-field mark went stale', () => {
    expect(pendingFieldsAfterState('vehicle', ['rateDe', 'countries', 'gpsAgreementScan'], vehicle)).toEqual([
      'rateDe',
    ]);
  });

  it('undefined when nothing changed — the column is not written', () => {
    expect(pendingFieldsAfterState('vehicle', ['rateDe'], vehicle)).toBeUndefined();
    expect(
      pendingFieldsAfterState('trailer', ['certXlFile'], { certXl: true, attachments: [] }),
    ).toBeUndefined();
  });

  it('never drops a field key, never adds a key', () => {
    expect(
      pendingFieldsAfterState('driver', ['phone'], { adr: true, attachments: [] }),
    ).toBeUndefined();
  });
});

describe('auditStaleMarksDropped', () => {
  it('merges { staleMarksDropped } into the active audit row', async () => {
    const store: AuditContextStore = { actor: { userId: 'u', userRole: 'admin' }, ipAddress: null };
    await AuditContext.run(store, async () => {
      AuditContext.setMetadata({ category: 'gps' });
      auditStaleMarksDropped('vehicle', 'v-1', ['type']);
    });
    expect(store.metadata).toEqual({
      category: 'gps',
      staleMarksDropped: { entity: 'vehicle', id: 'v-1', pendingFields: ['type'] },
    });
  });

  it('is a no-op outside an audit context', () => {
    expect(() => auditStaleMarksDropped('trailer', 't-1', [])).not.toThrow();
  });
});

// docs/37 §5.2 decisions 9, 13 — the ADDING path (mount, attachment delete).
describe('pendingFieldsAfterSync', () => {
  const mounted = { gpsDevice: { status: 'uzywany' as const }, gb: true, it: true, fr: null, attachments: [] };

  it('adds the file mark whose condition holds', () => {
    expect(pendingFieldsAfterSync('vehicle', ['rateDe'], mounted)).toEqual(['rateDe', 'gpsAgreementScan']);
    expect(pendingFieldsAfterSync('trailer', [], { certXl: true, attachments: [] })).toEqual(['certXlFile']);
    expect(pendingFieldsAfterSync('driver', [], { adr: true, attachments: [] })).toEqual(['adrCertificateFile']);
  });

  it('undefined when nothing changed — the column is not written', () => {
    expect(pendingFieldsAfterSync('vehicle', ['gpsAgreementScan'], mounted)).toBeUndefined();
    expect(pendingFieldsAfterSync('vehicle', [], { ...mounted, gpsDevice: null })).toBeUndefined();
  });

  it('never adds countries', () => {
    expect(
      pendingFieldsAfterSync('vehicle', [], { gpsDevice: null, gb: null, it: null, fr: null, attachments: [] }),
    ).toBeUndefined();
  });
});

describe('auditPendingMarksAdded / auditPendingMarksSynced', () => {
  const store = (): AuditContextStore => ({ actor: { userId: 'u', userRole: 'admin' }, ipAddress: null });

  it('merges { pendingMarksAdded } into the active audit row', async () => {
    const s1 = store();
    await AuditContext.run(s1, async () => {
      AuditContext.setMetadata({ vehicle: { id: 'v-1' } });
      auditPendingMarksAdded('vehicle', 'v-1', ['gpsAgreementScan'], ['type', 'gpsAgreementScan']);
    });
    expect(s1.metadata).toEqual({
      vehicle: { id: 'v-1' },
      pendingMarksAdded: {
        entity: 'vehicle',
        id: 'v-1',
        keys: ['gpsAgreementScan'],
        pendingFields: ['type', 'gpsAgreementScan'],
      },
    });
  });

  it('synced: only added → pendingMarksAdded; only dropped → staleMarksDropped; both → both', async () => {
    const added = store();
    await AuditContext.run(added, async () => auditPendingMarksSynced('trailer', 't-1', [], ['certXlFile']));
    expect(added.metadata).toEqual({
      pendingMarksAdded: { entity: 'trailer', id: 't-1', keys: ['certXlFile'], pendingFields: ['certXlFile'] },
    });

    const dropped = store();
    await AuditContext.run(dropped, async () => auditPendingMarksSynced('vehicle', 'v-1', ['countries'], []));
    expect(dropped.metadata).toEqual({
      staleMarksDropped: { entity: 'vehicle', id: 'v-1', pendingFields: [] },
    });

    const both = store();
    await AuditContext.run(both, async () =>
      auditPendingMarksSynced('vehicle', 'v-1', ['countries'], ['gpsAgreementScan']),
    );
    expect(both.metadata).toEqual({
      pendingMarksAdded: { entity: 'vehicle', id: 'v-1', keys: ['gpsAgreementScan'], pendingFields: ['gpsAgreementScan'] },
      staleMarksDropped: { entity: 'vehicle', id: 'v-1', pendingFields: ['gpsAgreementScan'] },
    });
  });

  it('is a no-op outside an audit context', () => {
    expect(() => auditPendingMarksAdded('driver', 'd-1', ['adrCertificateFile'], ['adrCertificateFile'])).not.toThrow();
  });
});
