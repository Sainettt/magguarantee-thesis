// Daily-km request schemas (docs/31 §5.1 `drove 0`, §5.3 explanation, 2026-11-04)
// and the fractional km / `gps_import` / cell provenance of docs/34 (2026-11-09).

import { describe, expect, it } from 'vitest';

import { KontrolaLowKmDayRowSchema } from '../src/schemas/kontrola';
import {
  DAILY_KM_EXPLANATION_MAX_LENGTH,
  SetDailyKmExplanationSchema,
  SetVehicleDailyKmSchema,
  VehicleDailyKmDtoSchema,
  VehicleKmBoardItemDtoSchema,
  VehicleKmCellDtoSchema,
  VehicleStatusSourceSchema,
} from '../src/schemas/vehicles';

const UUID = '7f1c2a7e-3b9d-4c55-9d1e-2f4a8b6c0d11';

describe('daily-km read DTOs — fractional km, gps_import, cell provenance (docs/34)', () => {
  it('the source enum mirrors Prisma: manual, gps, gps_import', () => {
    expect(VehicleStatusSourceSchema.options).toEqual(['manual', 'gps', 'gps_import']);
  });

  it('a history row carries a fractional km and a gps_import source', () => {
    const r = VehicleDailyKmDtoSchema.safeParse({
      id: UUID,
      vehicleId: UUID,
      date: '2026-11-05',
      state: 'drove',
      km: 632.7,
      source: 'gps_import',
      notedBy: { id: UUID, name: 'Weryfikator' },
      notes: null,
      updatedAt: '2026-11-06T15:05:39.000Z',
      guaranteeDay: true,
      lowKm: false,
      explanation: null,
    });
    expect(r.success).toBe(true);
  });

  it('a board cell carries source / notedBy / updatedAt — all null without a row, optional in the type', () => {
    expect(
      VehicleKmCellDtoSchema.safeParse({
        date: '2026-11-05',
        state: 'drove',
        km: 632.7,
        notes: null,
        source: 'gps_import',
        notedBy: { id: UUID, name: 'Weryfikator' },
        updatedAt: '2026-11-06T15:05:39.000Z',
      }).success,
    ).toBe(true);
    expect(
      VehicleKmCellDtoSchema.safeParse({
        date: '2026-11-08',
        state: null,
        km: null,
        notes: null,
        source: null,
        notedBy: null,
        updatedAt: null,
      }).success,
    ).toBe(true);
    // A client-synthesised cell may omit them.
    expect(VehicleKmCellDtoSchema.safeParse({ date: '2026-11-08', state: null, km: null, notes: null }).success).toBe(
      true,
    );
  });

  it('kmSum and the Kontrola A6 km accept fractions', () => {
    const item = VehicleKmBoardItemDtoSchema.shape.kmSum;
    expect(item.safeParse(2_520.9).success).toBe(true);
    expect(item.safeParse(-0.1).success).toBe(false);
    expect(KontrolaLowKmDayRowSchema.shape.km.safeParse(312.4).success).toBe(true);
  });
});

describe('SetVehicleDailyKmSchema — state ↔ km', () => {
  it('drove 0 is accepted (w trasie without a load — myfloat’s fault)', () => {
    const r = SetVehicleDailyKmSchema.safeParse({ date: '2026-11-03', state: 'drove', km: 0 });
    expect(r.success).toBe(true);
  });

  it('drove with km > 0 is accepted', () => {
    expect(SetVehicleDailyKmSchema.safeParse({ date: '2026-11-03', state: 'drove', km: 540 }).success).toBe(true);
  });

  it('drove without km is refused (km_required_when_drove)', () => {
    const r = SetVehicleDailyKmSchema.safeParse({ date: '2026-11-03', state: 'drove' });
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.message)).toContain('km_required_when_drove');
  });

  it('drove with a negative km is refused', () => {
    expect(SetVehicleDailyKmSchema.safeParse({ date: '2026-11-03', state: 'drove', km: -1 }).success).toBe(false);
    expect(SetVehicleDailyKmSchema.safeParse({ date: '2026-11-03', state: 'drove', km: -0.1 }).success).toBe(false);
  });

  // docs/34 decisions 3, 10 (2026-11-09): km is fractional — one decimal, ≤ 999 999.9.
  it.each([1.5, 0.1, 632.7, 0.1 + 0.2, 999_999.9])('drove with km %d (one decimal) is accepted', (km) => {
    const r = SetVehicleDailyKmSchema.safeParse({ date: '2026-11-03', state: 'drove', km });
    expect(r.success).toBe(true);
    expect(r.data?.km).toBe(km); // passed through as is — the service rounds to 0.1
  });

  it.each([1.55, 632.75, 0.05])('drove with km %d (two decimals) is refused (km_one_decimal)', (km) => {
    const r = SetVehicleDailyKmSchema.safeParse({ date: '2026-11-03', state: 'drove', km });
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.message)).toContain('km_one_decimal');
  });

  it.each([1_000_000, 999_999.95, 9_999_999])('drove with km %d above DECIMAL(7,1) is refused', (km) => {
    const r = SetVehicleDailyKmSchema.safeParse({ date: '2026-11-03', state: 'drove', km });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.path).toEqual(['km']);
  });

  it('non-finite km is refused', () => {
    for (const km of [Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(SetVehicleDailyKmSchema.safeParse({ date: '2026-11-03', state: 'drove', km }).success).toBe(false);
    }
  });

  it('idle refuses a fractional km too', () => {
    const r = SetVehicleDailyKmSchema.safeParse({ date: '2026-11-03', state: 'idle', km: 0.1 });
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.message)).toContain('km_forbidden_when_idle');
  });

  it('idle refuses any km, 0 included (km_forbidden_when_idle)', () => {
    const r = SetVehicleDailyKmSchema.safeParse({ date: '2026-11-03', state: 'idle', km: 0 });
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.message)).toContain('km_forbidden_when_idle');
    expect(SetVehicleDailyKmSchema.safeParse({ date: '2026-11-03', state: 'idle' }).success).toBe(true);
  });

  it('the explanation is not part of the weryfikator body (strict)', () => {
    const r = SetVehicleDailyKmSchema.safeParse({
      date: '2026-11-03',
      state: 'drove',
      km: 100,
      explanation: 'x',
    });
    expect(r.success).toBe(false);
  });
});

describe('SetDailyKmExplanationSchema', () => {
  it('trims the text', () => {
    expect(SetDailyKmExplanationSchema.parse({ text: '  Czekał na załadunek.  ' })).toEqual({
      text: 'Czekał na załadunek.',
    });
  });

  it('an empty (or blank) text is valid — it clears the explanation', () => {
    expect(SetDailyKmExplanationSchema.parse({ text: '' })).toEqual({ text: '' });
    expect(SetDailyKmExplanationSchema.parse({ text: '   ' })).toEqual({ text: '' });
  });

  it(`max ${DAILY_KM_EXPLANATION_MAX_LENGTH} characters after trimming`, () => {
    const max = 'a'.repeat(DAILY_KM_EXPLANATION_MAX_LENGTH);
    expect(SetDailyKmExplanationSchema.safeParse({ text: max }).success).toBe(true);
    expect(SetDailyKmExplanationSchema.safeParse({ text: `  ${max}  ` }).success).toBe(true);
    expect(SetDailyKmExplanationSchema.safeParse({ text: `${max}a` }).success).toBe(false);
  });

  it('is strict and requires text', () => {
    expect(SetDailyKmExplanationSchema.safeParse({}).success).toBe(false);
    expect(SetDailyKmExplanationSchema.safeParse({ text: 'x', by: 'me' }).success).toBe(false);
    expect(SetDailyKmExplanationSchema.safeParse({ text: 5 }).success).toBe(false);
  });
});
