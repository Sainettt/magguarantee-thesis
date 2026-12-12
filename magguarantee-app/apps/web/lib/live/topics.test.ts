// docs/35 §4.3 — the live topic → query key table is complete, and the prefix
// relations its comments rely on hold.

import type { QueryKey } from '@tanstack/react-query';
import { LIVE_TOPICS } from '@magguarantee/shared';
import { describe, expect, it } from 'vitest';

import { PLANNER_TRANSFERS_KEY } from '@/lib/hooks/plannerTransferKeys';
import { DOCUMENT_VERIFICATION_COUNT_KEY, DOCUMENT_VERIFICATION_KEY, DOCUMENT_VERIFICATION_QUEUE_KEY } from '@/lib/hooks/documentVerificationKeys';
import { AUDIT_KEY, LOOKUP_USERS_KEY } from '@/lib/hooks/useAudit';
import { ME_QUERY_KEY } from '@/lib/hooks/useAuth';
import { CLAIMS_KEY } from '@/lib/hooks/useClaims';
import { DELEGATIONS_KEY } from '@/lib/hooks/useDelegations';
import { DIAGNOSTICS_KEY } from '@/lib/hooks/useDiagnostics';
import { DYSPOZYTOR_FLEET_KEY } from '@/lib/hooks/useDyspozytorFleet';
import { FRAME_IMPORT_INVALIDATE_KEYS } from '@/lib/hooks/useFrameImport';
import { KONTROLA_KEY } from '@/lib/hooks/useKontrola';
import {
  CARRIERS_LOOKUP_KEY,
  DYSPOZYTORZY_LOOKUP_KEY,
  LOOKUPS_KEY,
  PLANISCI_LOOKUP_KEY,
} from '@/lib/hooks/useLookups';
import { MY_FLEET_KEY } from '@/lib/hooks/useMyFleet';
import { OPIEKUN_KEY } from '@/lib/hooks/useOpiekunFleet';
import { PLANISTA_FLEET_KEY } from '@/lib/hooks/usePlanistaFleet';
import { plannerHistoryKey } from '@/lib/hooks/usePlannerTransfers';
import { DATA_FILL_MODE_KEY } from '@/lib/hooks/useDataFillMode';
import {
  DATA_FILL_MODE_SETTINGS_KEY,
  KONTROLA_SETTINGS_KEY,
  SETTINGS_KEY,
} from '@/lib/hooks/useSettings';
import { TEAM_LOOKUPS_KEY } from '@/lib/hooks/useTeams';
import { CLAIMS_PREVIEW_KEY, VEHICLE_KM_KEY } from '@/lib/hooks/useVehicleKm';
import { VEHICLES_KEY } from '@/lib/hooks/useVehicles';

import { LIVE_TOPIC_KEYS, isKeyPrefix, keysForTopics } from './topics';

const covered = (key: QueryKey, keys: readonly QueryKey[]): boolean =>
  keys.some((k) => isKeyPrefix(k, key));

describe('LIVE_TOPIC_KEYS', () => {
  it('maps every LIVE_TOPICS entry to at least one key — and nothing else', () => {
    for (const topic of LIVE_TOPICS) {
      expect(LIVE_TOPIC_KEYS[topic].length, topic).toBeGreaterThan(0);
    }
    expect(Object.keys(LIVE_TOPIC_KEYS).sort()).toEqual([...LIVE_TOPICS].sort());
  });

  it('never maps the admin journals', () => {
    const all = LIVE_TOPICS.flatMap((t) => LIVE_TOPIC_KEYS[t]);
    for (const key of [AUDIT_KEY, DIAGNOSTICS_KEY]) {
      expect(covered(key, all), String(key)).toBe(false);
    }
  });

  it('re-reads the session on `user` only — the dyspozytor\'s own teams (T3)', () => {
    for (const topic of LIVE_TOPICS) {
      expect(covered(ME_QUERY_KEY, LIVE_TOPIC_KEYS[topic]), topic).toBe(topic === 'user');
    }
  });

  it('a team save (`user`) re-reads both people pickers that name teams', () => {
    for (const key of [PLANISCI_LOOKUP_KEY, DYSPOZYTORZY_LOOKUP_KEY]) {
      expect(covered(key, LIVE_TOPIC_KEYS.user), String(key)).toBe(true);
    }
  });

  it('a team save (`user`) re-reads the outings lists — a dyspozytor\'s scope follows his teams', () => {
    expect(covered(DELEGATIONS_KEY, LIVE_TOPIC_KEYS.user)).toBe(true);
  });

  it('refreshes every daily-km view the Frame import refreshes (but the carrier fleet)', () => {
    for (const key of FRAME_IMPORT_INVALIDATE_KEYS) {
      if (key === MY_FLEET_KEY) continue;
      expect(covered(key, LIVE_TOPIC_KEYS.vehicle_km), String(key)).toBe(true);
    }
  });

  // 2026-11-17 (docs/14 §17.16.6) — filing / cancelling / rejecting a
  // resignation publishes `planner_transfer`; approving it `planner_transfer` +
  // `vehicle` (like a transfer approval) — and its outcome is the removal.
  it('a resignation request re-reads the lists, the counter and the vehicle journal', () => {
    for (const key of [[...PLANNER_TRANSFERS_KEY, 'list', {}], plannerHistoryKey('v1')]) {
      expect(covered(key, LIVE_TOPIC_KEYS.planner_transfer), String(key)).toBe(true);
    }
  });

  it('an approved resignation re-reads everything a direct removal does', () => {
    const keys = keysForTopics(['planner_transfer', 'vehicle']);
    for (const key of [
      PLANNER_TRANSFERS_KEY,
      [...VEHICLES_KEY, 'detail', 'v1'],
      plannerHistoryKey('v1'),
      VEHICLE_KM_KEY,
      PLANISTA_FLEET_KEY,
      DYSPOZYTOR_FLEET_KEY,
      OPIEKUN_KEY,
      PLANISCI_LOOKUP_KEY,
    ]) {
      expect(covered(key, keys), String(key)).toBe(true);
    }
  });

  // docs/37 §4.2, docs/14 §19.12.1 — PUT /settings/data-fill-mode publishes
  // `settings`: every open tab re-reads the mode (banner, create forms) and the
  // admin's section — and no other topic re-reads the mode.
  it('a data-fill mode save (`settings`) re-reads the mode and its settings section', () => {
    for (const key of [DATA_FILL_MODE_KEY, DATA_FILL_MODE_SETTINGS_KEY]) {
      expect(covered(key, LIVE_TOPIC_KEYS.settings), String(key)).toBe(true);
    }
    for (const topic of LIVE_TOPICS) {
      if (topic === 'settings') continue;
      expect(covered(DATA_FILL_MODE_KEY, LIVE_TOPIC_KEYS[topic]), topic).toBe(false);
    }
  });

  it('refreshes the claims on an outing change (auto-recalc of the wniosek)', () => {
    expect(covered([...CLAIMS_KEY, 'list', {}], LIVE_TOPIC_KEYS.delegation)).toBe(true);
  });

  // docs/41 stage 4 — the «Przewoźnik» picker of the fleet create forms: a
  // carrier save / archive (`carrier`, also sent by every vehicle / trailer /
  // driver save) and a GPS mount (`vehicle` alone — it adds / drops the umowa
  // GPS mark) change its rows or their «Do uzupełnienia» badge.
  it('a carrier or fleet change re-reads the carriers picker — and only it of the pickers', () => {
    for (const topic of ['carrier', 'vehicle'] as const) {
      expect(covered(CARRIERS_LOOKUP_KEY, LIVE_TOPIC_KEYS[topic]), topic).toBe(true);
      for (const key of [LOOKUPS_KEY, PLANISCI_LOOKUP_KEY, DYSPOZYTORZY_LOOKUP_KEY, TEAM_LOOKUPS_KEY]) {
        expect(covered(key, LIVE_TOPIC_KEYS[topic]), `${topic}: ${String(key)}`).toBe(false);
      }
    }
    // `user` still re-reads the whole prefix, the carriers picker included.
    expect(covered(CARRIERS_LOOKUP_KEY, LIVE_TOPIC_KEYS.user)).toBe(true);
  });
});

describe('the prefix relations the table relies on', () => {
  it.each([
    ['VEHICLE_KM_KEY under VEHICLES_KEY', VEHICLES_KEY, VEHICLE_KM_KEY],
    ['planner history under VEHICLES_KEY', VEHICLES_KEY, plannerHistoryKey('v1')],
    ['the opiekun fleet under OPIEKUN_KEY', OPIEKUN_KEY, [...OPIEKUN_KEY, 'fleet']],
    ['KONTROLA_KEY under OPIEKUN_KEY', OPIEKUN_KEY, KONTROLA_KEY],
    ['CLAIMS_PREVIEW_KEY under CLAIMS_KEY', CLAIMS_KEY, CLAIMS_PREVIEW_KEY],
    ['LOOKUP_USERS_KEY under LOOKUPS_KEY', LOOKUPS_KEY, LOOKUP_USERS_KEY],
    ['TEAM_LOOKUPS_KEY under LOOKUPS_KEY', LOOKUPS_KEY, TEAM_LOOKUPS_KEY],
    ['PLANISCI_LOOKUP_KEY under LOOKUPS_KEY', LOOKUPS_KEY, PLANISCI_LOOKUP_KEY],
    ['DYSPOZYTORZY_LOOKUP_KEY under LOOKUPS_KEY', LOOKUPS_KEY, DYSPOZYTORZY_LOOKUP_KEY],
    ['CARRIERS_LOOKUP_KEY under LOOKUPS_KEY', LOOKUPS_KEY, CARRIERS_LOOKUP_KEY],
    ['KONTROLA_SETTINGS_KEY under SETTINGS_KEY', SETTINGS_KEY, KONTROLA_SETTINGS_KEY],
    ['DATA_FILL_MODE_SETTINGS_KEY under SETTINGS_KEY', SETTINGS_KEY, DATA_FILL_MODE_SETTINGS_KEY],
    ['the queue under DOCUMENT_VERIFICATION_KEY', DOCUMENT_VERIFICATION_KEY, DOCUMENT_VERIFICATION_QUEUE_KEY],
    ['the nav pill under DOCUMENT_VERIFICATION_KEY', DOCUMENT_VERIFICATION_KEY, DOCUMENT_VERIFICATION_COUNT_KEY],
  ] as const)('%s', (_name, prefix, key) => {
    expect(isKeyPrefix(prefix, key)).toBe(true);
  });

  it('isKeyPrefix is not a substring match', () => {
    expect(isKeyPrefix(['vehicles'], ['vehicle'])).toBe(false);
    expect(isKeyPrefix(['vehicles', 'list'], ['vehicles'])).toBe(false);
    expect(isKeyPrefix([], ['x'])).toBe(true);
  });
});

describe('keysForTopics', () => {
  it('drops keys an other key covers, and duplicates', () => {
    const keys = keysForTopics(['vehicle_km', 'vehicle']);
    expect(keys).toContainEqual(VEHICLES_KEY);
    expect(keys).not.toContainEqual(VEHICLE_KM_KEY);
    expect(keys).toContainEqual(OPIEKUN_KEY);
    expect(keys).not.toContainEqual(KONTROLA_KEY);
    expect(new Set(keys.map((k) => JSON.stringify(k))).size).toBe(keys.length);
    for (const a of keys) {
      for (const b of keys) {
        if (a !== b) expect(isKeyPrefix(a, b), `${String(a)} ⊂ ${String(b)}`).toBe(false);
      }
    }
  });

  it('still covers every key of every topic asked for', () => {
    const keys = keysForTopics(LIVE_TOPICS);
    for (const topic of LIVE_TOPICS) {
      for (const key of LIVE_TOPIC_KEYS[topic]) {
        expect(covered(key, keys), `${topic}: ${String(key)}`).toBe(true);
      }
    }
  });

  it('is empty for no topics', () => {
    expect(keysForTopics([])).toEqual([]);
  });
});
