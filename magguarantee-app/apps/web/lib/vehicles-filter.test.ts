// docs/14 §15.2 / §20.1 — the URL contract of the `/employee/vehicles` filters:
// lifecycle status + carrier (KPI tiles) and the Kontrola flags (docs/31,
// 2026-11-04) `inRoute` / `gps` / `agreement`.

import { describe, expect, it } from 'vitest';
import { VehicleLifecycleStatusSchema } from '@magguarantee/shared';

import {
  VEHICLE_FLAG_PARAMS,
  VEHICLE_STATUS_OPTIONS,
  parseVehicleFlagFilters,
  parseVehicleFlagParam,
  parseVehicleStatusParam,
  vehiclesListHref,
} from './vehicles-filter';

const CARRIER = '11111111-1111-4111-8111-111111111111';

describe('parseVehicleStatusParam', () => {
  it.each(VehicleLifecycleStatusSchema.options)('%s is a known status', (status) => {
    expect(parseVehicleStatusParam(status)).toBe(status);
  });

  it('`bez_wyjazdu` — no completed wyjazd yet (2026-11-12)', () => {
    expect(parseVehicleStatusParam('bez_wyjazdu')).toBe('bez_wyjazdu');
  });

  it.each([null, undefined, '', 'aktywne', 'bez-wyjazdu', 'BEZ_WYJAZDU'])(
    '%j → not filtered',
    (raw) => {
      expect(parseVehicleStatusParam(raw)).toBeNull();
    },
  );
});

describe('VEHICLE_STATUS_OPTIONS', () => {
  it('lists every lifecycle status exactly once', () => {
    expect([...VEHICLE_STATUS_OPTIONS].sort()).toEqual(
      [...VehicleLifecycleStatusSchema.options].sort(),
    );
  });

  it('lists «Bez wyjazdu» right after «Z wyjazdem» (no tile of its own)', () => {
    expect(VEHICLE_STATUS_OPTIONS).toEqual([
      'aktywna',
      'bez_wyjazdu',
      'stojaca',
      'nieaktywna',
      'do_usuniecia',
      'wylaczona',
    ]);
  });
});

describe('parseVehicleFlagParam', () => {
  it('only `1` / `0` are flags', () => {
    expect(parseVehicleFlagParam('1')).toBe(true);
    expect(parseVehicleFlagParam('0')).toBe(false);
  });

  it.each([null, undefined, '', 'true', 'false', 'yes', '2', ' 1'])(
    '%j → not filtered',
    (raw) => {
      expect(parseVehicleFlagParam(raw)).toBeNull();
    },
  );
});

describe('parseVehicleFlagFilters', () => {
  it('reads all three from the query string', () => {
    const params = new URLSearchParams('inRoute=0&gps=1&agreement=x');
    expect(parseVehicleFlagFilters(params)).toEqual({
      inRoute: false,
      gps: true,
      agreement: null,
    });
  });

  it('the chip order is inRoute · gps · agreement', () => {
    expect(VEHICLE_FLAG_PARAMS).toEqual(['inRoute', 'gps', 'agreement']);
  });
});

describe('vehiclesListHref', () => {
  it('bare list without options', () => {
    expect(vehiclesListHref({})).toBe('/employee/vehicles');
  });

  it('status + carrier (KPI tiles) unchanged', () => {
    expect(vehiclesListHref({ status: 'stojaca', carrierId: CARRIER })).toBe(
      `/employee/vehicles?status=stojaca&carrier=${CARRIER}`,
    );
  });

  it('a `bez_wyjazdu` list link round-trips', () => {
    const href = vehiclesListHref({ status: 'bez_wyjazdu', carrierId: CARRIER });
    expect(href).toBe(`/employee/vehicles?status=bez_wyjazdu&carrier=${CARRIER}`);
    const params = new URL(href, 'http://x').searchParams;
    expect(parseVehicleStatusParam(params.get('status'))).toBe('bez_wyjazdu');
  });

  it('the Kontrola comparison cells — `false` is written as 0', () => {
    expect(vehiclesListHref({ carrierId: CARRIER, inRoute: false })).toBe(
      `/employee/vehicles?carrier=${CARRIER}&inRoute=0`,
    );
    expect(vehiclesListHref({ carrierId: CARRIER, gps: false })).toBe(
      `/employee/vehicles?carrier=${CARRIER}&gps=0`,
    );
    expect(vehiclesListHref({ carrierId: CARRIER, agreement: false })).toBe(
      `/employee/vehicles?carrier=${CARRIER}&agreement=0`,
    );
    expect(vehiclesListHref({ inRoute: true, gps: true, agreement: true })).toBe(
      '/employee/vehicles?inRoute=1&gps=1&agreement=1',
    );
  });

  it('null flags are omitted', () => {
    expect(vehiclesListHref({ inRoute: null, gps: undefined })).toBe('/employee/vehicles');
  });

  it('the produced links parse back to the same filters', () => {
    const href = vehiclesListHref({ carrierId: CARRIER, gps: false, status: 'aktywna' });
    const params = new URL(href, 'http://x').searchParams;
    expect(parseVehicleFlagFilters(params)).toEqual({ inRoute: null, gps: false, agreement: null });
    expect(parseVehicleStatusParam(params.get('status'))).toBe('aktywna');
    expect(params.get('carrier')).toBe(CARRIER);
  });
});
