// docs/31 §5.3 — who may explain a vehicle's day; docs/31 §3 — who reads the
// low-km classification. Pure matrix, no database.

import { RoleSchema, type Role } from '@magguarantee/shared';

import { makeAuthUser, withoutPermission } from '../../common/testing/make-auth-user';
import {
  canExplainDailyKm,
  dailyKmAudience,
  mayExplainDailyKm,
} from './vehicle-daily-km.rules';

const VEHICLE = { plannerId: 'pl-1' };

describe('mayExplainDailyKm (scope)', () => {
  it('admin: any vehicle, with or without a planista', () => {
    const admin = makeAuthUser('admin', { sub: 'adm' });
    expect(mayExplainDailyKm(admin, VEHICLE)).toBe(true);
    expect(mayExplainDailyKm(admin, { plannerId: null })).toBe(true);
  });

  it('planista: the vehicle’s current planista', () => {
    expect(mayExplainDailyKm(makeAuthUser('planista', { sub: 'pl-1' }), VEHICLE)).toBe(true);
    expect(mayExplainDailyKm(makeAuthUser('planista', { sub: 'pl-2' }), VEHICLE)).toBe(false);
  });

  it('planista-lider: only his own vehicles — not his planistów’ (2026-11-17)', () => {
    // lider-1 leads pl-1, but the vehicle is pl-1's: no.
    expect(mayExplainDailyKm(makeAuthUser('planista', { sub: 'lider-1', lider: true }), VEHICLE)).toBe(false);
    // His own vehicle: yes, as for any planista.
    expect(
      mayExplainDailyKm(makeAuthUser('planista', { sub: 'lider-1', lider: true }), { plannerId: 'lider-1' }),
    ).toBe(true);
  });

  it('a vehicle without a planista: only admin', () => {
    const none = { plannerId: null };
    expect(mayExplainDailyKm(makeAuthUser('planista', { sub: 'pl-1', lider: true }), none)).toBe(false);
  });

  it.each(RoleSchema.options.filter((r): r is Role => r !== 'admin' && r !== 'planista'))(
    '%s: never (no scope branch), even with sub = plannerId',
    (role) => {
      expect(mayExplainDailyKm(makeAuthUser(role, { sub: 'pl-1', lider: true }), VEHICLE)).toBe(false);
    },
  );
});

describe('canExplainDailyKm (capability ∧ scope)', () => {
  it('needs km.explain on top of the scope', () => {
    const planista = makeAuthUser('planista', { sub: 'pl-1' });
    expect(canExplainDailyKm(planista, VEHICLE)).toBe(true);
    expect(canExplainDailyKm(withoutPermission(planista, 'km.explain'), VEHICLE)).toBe(false);
  });
});

describe('dailyKmAudience', () => {
  it('przewoznik is the only carrier audience', () => {
    for (const role of RoleSchema.options) {
      expect(dailyKmAudience({ role })).toBe(role === 'przewoznik' ? 'carrier' : 'internal');
    }
  });
});
