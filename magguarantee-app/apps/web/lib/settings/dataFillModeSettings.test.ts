// docs/14 §20.10.1 — the «Tryb uzupełniania danych» section of «Ustawienia»:
// the status of the SAVED state (D2, D3), the form's start, the one client
// rule (no day before today) and the PUT body (off → `until: null`).

import { UpdateDataFillModeSchema } from '@magguarantee/shared';
import { describe, expect, it } from 'vitest';

import {
  UNTIL_PAST_MESSAGE,
  dataFillModeFormSchema,
  dataFillModeFormValues,
  dataFillModePayload,
  dataFillModeSettingsStatus,
} from './dataFillModeSettings';

const TODAY = '2026-11-20';

describe('dataFillModeSettingsStatus — the badge', () => {
  it('off', () => {
    expect(dataFillModeSettingsStatus({ enabled: false, until: null, active: false }, TODAY)).toEqual({
      kind: 'off',
    });
  });

  it('active with / without an end date (D2 — both warning-toned by the view)', () => {
    expect(
      dataFillModeSettingsStatus({ enabled: true, until: '2026-11-30', active: true }, TODAY),
    ).toEqual({ kind: 'activeUntil', until: '2026-11-30' });
    expect(dataFillModeSettingsStatus({ enabled: true, until: null, active: true }, TODAY)).toEqual({
      kind: 'active',
    });
  });

  it('enabled with a past date → «Wygasł {date}» (D3)', () => {
    expect(
      dataFillModeSettingsStatus({ enabled: true, until: '2026-11-15', active: false }, TODAY),
    ).toEqual({ kind: 'expired', until: '2026-11-15' });
  });

  it('a page left open past midnight stops claiming «Aktywny» (shared Warsaw-day rule)', () => {
    // The DTO was read yesterday, when the end day was still today.
    expect(
      dataFillModeSettingsStatus({ enabled: true, until: '2026-11-19', active: true }, TODAY),
    ).toEqual({ kind: 'expired', until: '2026-11-19' });
  });
});

describe('dataFillModeFormValues — the form start', () => {
  it('the stored switch as it is', () => {
    expect(dataFillModeFormValues({ enabled: true, until: '2026-11-30', active: true }, TODAY)).toEqual({
      enabled: true,
      until: '2026-11-30',
    });
    expect(dataFillModeFormValues({ enabled: true, until: null, active: true }, TODAY)).toEqual({
      enabled: true,
      until: '',
    });
    expect(dataFillModeFormValues({ enabled: false, until: null, active: false }, TODAY)).toEqual({
      enabled: false,
      until: '',
    });
  });

  it('D3 — expired opens OFF with an empty date, so «Zapisz» never meets «date in the past»', () => {
    expect(dataFillModeFormValues({ enabled: true, until: '2026-11-15', active: false }, TODAY)).toEqual({
      enabled: false,
      until: '',
    });
  });
});

describe('dataFillModeFormSchema — the one client rule', () => {
  const schema = dataFillModeFormSchema(TODAY);

  it('today is fine (the end day is inclusive), a later day, or no date', () => {
    for (const until of [TODAY, '2026-11-21', '2027-01-01', '']) {
      expect(schema.safeParse({ enabled: true, until }).success).toBe(true);
    }
  });

  it('a day before today → `untilPast` on `until`', () => {
    const r = schema.safeParse({ enabled: true, until: '2026-11-19' });
    expect(r.success).toBe(false);
    if (!r.success) {
      expect(r.error.issues).toEqual([
        expect.objectContaining({ path: ['until'], message: UNTIL_PAST_MESSAGE }),
      ]);
    }
  });

  it('off: the date is not checked (it is hidden and not sent)', () => {
    expect(schema.safeParse({ enabled: false, until: '2020-01-01' }).success).toBe(true);
  });
});

describe('dataFillModePayload — the PUT body', () => {
  it('on with a date / without one', () => {
    expect(dataFillModePayload({ enabled: true, until: '2026-11-30' })).toEqual({
      enabled: true,
      until: '2026-11-30',
    });
    expect(dataFillModePayload({ enabled: true, until: '' })).toEqual({ enabled: true, until: null });
  });

  it('off ALWAYS sends `until: null` (the api clears the date; a date with off is a 400)', () => {
    const body = dataFillModePayload({ enabled: false, until: '2026-11-30' });
    expect(body).toEqual({ enabled: false, until: null });
    expect(UpdateDataFillModeSchema.safeParse(body).success).toBe(true);
  });

  it('a malformed date → null (never sent)', () => {
    expect(dataFillModePayload({ enabled: true, until: '30.11.2026' })).toBeNull();
  });
});
