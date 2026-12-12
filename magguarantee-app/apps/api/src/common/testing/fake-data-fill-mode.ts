import type { DataFillModeService } from '../../modules/data-fill-mode/data-fill-mode.service';

/**
 * A `DataFillModeService` stand-in for controller specs (docs/37): the create
 * routes read `isActive()` once per request. Default — the mode is off (the
 * strict create, as before 2026-11-19). `calls()` — how many snapshots the
 * request took (the contract is exactly one).
 */
export function fakeDataFillMode(active = false): DataFillModeService & { calls(): number } {
  let calls = 0;
  const fake = {
    isActive: async (): Promise<boolean> => {
      calls += 1;
      return active;
    },
    calls: (): number => calls,
  };
  return fake as unknown as DataFillModeService & { calls(): number };
}
