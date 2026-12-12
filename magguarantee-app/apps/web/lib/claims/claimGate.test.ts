// docs/14 §22.5 (docs/33 stage 5b) — the carrier new-wniosek picker: eligible
// trips vs the disabled «Bez gwarancji» group, the reason key per gate code,
// the restored-draft reset, and which code (if any) drives the block screen.
// docs/36 decision 10 / docs/14 §19.10.3 — `CARRIER_DATA_INCOMPLETE` is a
// BLOCK code (preview / submit 422) but never a picker reason.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  CARRIER_DATA_INCOMPLETE,
  DELEGATION_LATE_NOTICE,
  DELEGATION_NO_GPS_AT_DEPARTURE,
  DelegationClaimIneligibleReasonSchema,
  VEHICLE_NOT_GUARANTEED,
} from '@magguarantee/shared';
import { describe, expect, it } from 'vitest';

import {
  allClaimableIneligible,
  blockSendsToOpiekun,
  CLAIM_GATE_BLOCK_NAMESPACE,
  CLAIM_GATE_REASON_KEY,
  claimBlockCode,
  isDataIncompleteBlock,
  newClaimScreen,
  partitionClaimable,
  resolveInitialDelegation,
  usableDraftDelegationId,
} from './claimGate';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const D = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

describe('partitionClaimable — picker groups (§22.5)', () => {
  it('splits by claimIneligibleReason, keeping the api order in each group', () => {
    const items = [
      { id: A, claimIneligibleReason: null },
      { id: B, claimIneligibleReason: DELEGATION_NO_GPS_AT_DEPARTURE },
      { id: C, claimIneligibleReason: null },
      { id: D, claimIneligibleReason: DELEGATION_LATE_NOTICE },
    ];
    const { eligible, ineligible } = partitionClaimable(items);
    expect(eligible.map((d) => d.id)).toEqual([A, C]);
    expect(ineligible.map((d) => [d.id, d.claimIneligibleReason])).toEqual([
      [B, DELEGATION_NO_GPS_AT_DEPARTURE],
      [D, DELEGATION_LATE_NOTICE],
    ]);
  });

  it('a missing key (older api) counts as eligible — the 422 still guards', () => {
    const { eligible, ineligible } = partitionClaimable([{ id: A }]);
    expect(eligible.map((d) => d.id)).toEqual([A]);
    expect(ineligible).toEqual([]);
  });

  it('no ineligible trips → empty second group (not rendered)', () => {
    expect(
      partitionClaimable([{ id: A, claimIneligibleReason: null }]).ineligible,
    ).toEqual([]);
  });

  it('keeps the full item (vehicle, dates) for the option label', () => {
    const item = { id: A, claimIneligibleReason: VEHICLE_NOT_GUARANTEED, extra: 1 };
    expect(partitionClaimable([item]).ineligible[0]).toBe(item);
  });
});

describe('allClaimableIneligible', () => {
  it('true only when there are trips and none is eligible', () => {
    expect(allClaimableIneligible([])).toBe(false);
    expect(
      allClaimableIneligible([
        { id: A, claimIneligibleReason: VEHICLE_NOT_GUARANTEED },
        { id: B, claimIneligibleReason: DELEGATION_LATE_NOTICE },
      ]),
    ).toBe(true);
    expect(
      allClaimableIneligible([
        { id: A, claimIneligibleReason: VEHICLE_NOT_GUARANTEED },
        { id: B, claimIneligibleReason: null },
      ]),
    ).toBe(false);
  });
});

describe('reason / block-screen keys — one per gate code', () => {
  it('covers every code of the shared enum', () => {
    for (const code of DelegationClaimIneligibleReasonSchema.options) {
      expect(CLAIM_GATE_REASON_KEY[code]).toBeTruthy();
      expect(CLAIM_GATE_BLOCK_NAMESPACE[code]).toBeTruthy();
    }
  });

  it('maps porozumienie → GPS → 48 h to their keys', () => {
    expect(CLAIM_GATE_REASON_KEY).toEqual({
      [VEHICLE_NOT_GUARANTEED]: 'notGuaranteed',
      [DELEGATION_NO_GPS_AT_DEPARTURE]: 'noGps',
      [DELEGATION_LATE_NOTICE]: 'lateNotice',
    });
    expect(CLAIM_GATE_BLOCK_NAMESPACE).toEqual({
      [VEHICLE_NOT_GUARANTEED]: 'noGuarantee',
      [DELEGATION_NO_GPS_AT_DEPARTURE]: 'noGps',
      [DELEGATION_LATE_NOTICE]: 'lateNotice',
      [CARRIER_DATA_INCOMPLETE]: 'dataIncomplete',
    });
  });

  it('«braki danych» has a block screen but no picker reason (it only arrives as a 422)', () => {
    expect(CLAIM_GATE_BLOCK_NAMESPACE[CARRIER_DATA_INCOMPLETE]).toBe('dataIncomplete');
    expect(Object.keys(CLAIM_GATE_REASON_KEY)).not.toContain(CARRIER_DATA_INCOMPLETE);
    expect(DelegationClaimIneligibleReasonSchema.safeParse(CARRIER_DATA_INCOMPLETE).success).toBe(
      false,
    );
  });

  it('isDataIncompleteBlock tells it from the guarantee gates', () => {
    expect(isDataIncompleteBlock(CARRIER_DATA_INCOMPLETE)).toBe(true);
    for (const code of DelegationClaimIneligibleReasonSchema.options) {
      expect(isDataIncompleteBlock(code)).toBe(false);
    }
    expect(isDataIncompleteBlock(null)).toBe(false);
  });

  it('blockSendsToOpiekun — only the screens whose text ends with «skontaktuj się…» (§27.13)', () => {
    expect(blockSendsToOpiekun(VEHICLE_NOT_GUARANTEED)).toBe(true);
    expect(blockSendsToOpiekun(CARRIER_DATA_INCOMPLETE)).toBe(true);
    expect(blockSendsToOpiekun(DELEGATION_NO_GPS_AT_DEPARTURE)).toBe(false);
    expect(blockSendsToOpiekun(DELEGATION_LATE_NOTICE)).toBe(false);
    expect(blockSendsToOpiekun(null)).toBe(false);
  });

  it('…and the texts agree: exactly those two messages send to the opiekun', () => {
    for (const locale of ['pl', 'en'] as const) {
      const messages = JSON.parse(
        readFileSync(fileURLToPath(new URL(`../../messages/${locale}.json`, import.meta.url)), 'utf8'),
      ) as { carrier: { claims: Record<string, { message: string }> } };
      const contact = locale === 'pl' ? /skontaktuj się/i : /contact your account manager/i;
      for (const [code, ns] of Object.entries(CLAIM_GATE_BLOCK_NAMESPACE)) {
        const text = messages.carrier.claims[ns]?.message ?? '';
        expect(contact.test(text), `${locale} ${ns}`).toBe(
          blockSendsToOpiekun(code as Parameters<typeof blockSendsToOpiekun>[0]),
        );
      }
    }
  });
});

describe('usableDraftDelegationId — restored draft (§22.5)', () => {
  const items = [
    { id: A, claimIneligibleReason: null },
    { id: B, claimIneligibleReason: DELEGATION_NO_GPS_AT_DEPARTURE },
  ];

  it('keeps an eligible trip', () => {
    expect(usableDraftDelegationId(A, items)).toBe(A);
  });

  it('drops a trip that became ineligible', () => {
    expect(usableDraftDelegationId(B, items)).toBe('');
  });

  it('drops a trip that is gone (got a wniosek meanwhile)', () => {
    expect(usableDraftDelegationId(C, items)).toBe('');
  });

  it('an empty selection stays empty', () => {
    expect(usableDraftDelegationId('', items)).toBe('');
  });
});

describe('claimBlockCode — block screen source', () => {
  const base = {
    delegationId: A,
    selectedReason: null,
    previewCode: null,
    submitBlock: null,
  } as const;

  it('nothing to block → null (the live preview shows)', () => {
    expect(claimBlockCode(base)).toBeNull();
  });

  it('no trip selected → null, whatever else is set', () => {
    expect(
      claimBlockCode({
        ...base,
        delegationId: '',
        previewCode: DELEGATION_LATE_NOTICE,
        submitBlock: { delegationId: '', code: VEHICLE_NOT_GUARANTEED },
      }),
    ).toBeNull();
  });

  it('a selection that turned ineligible after a refetch blocks with its reason', () => {
    expect(
      claimBlockCode({ ...base, selectedReason: DELEGATION_NO_GPS_AT_DEPARTURE }),
    ).toBe(DELEGATION_NO_GPS_AT_DEPARTURE);
  });

  it('a preview 422 gate code blocks (stale data)', () => {
    expect(claimBlockCode({ ...base, previewCode: DELEGATION_LATE_NOTICE })).toBe(
      DELEGATION_LATE_NOTICE,
    );
  });

  it('the current picker data wins over a preview code', () => {
    expect(
      claimBlockCode({
        ...base,
        selectedReason: VEHICLE_NOT_GUARANTEED,
        previewCode: DELEGATION_LATE_NOTICE,
      }),
    ).toBe(VEHICLE_NOT_GUARANTEED);
  });

  it('a submit 422 blocks only for the trip it was about', () => {
    const submitBlock = { delegationId: A, code: VEHICLE_NOT_GUARANTEED } as const;
    expect(claimBlockCode({ ...base, submitBlock })).toBe(VEHICLE_NOT_GUARANTEED);
    expect(claimBlockCode({ ...base, delegationId: B, submitBlock })).toBeNull();
  });

  it('a preview 422 CARRIER_DATA_INCOMPLETE blocks (docs/36 decision 10)', () => {
    expect(claimBlockCode({ ...base, previewCode: CARRIER_DATA_INCOMPLETE })).toBe(
      CARRIER_DATA_INCOMPLETE,
    );
  });

  it('a submit 422 CARRIER_DATA_INCOMPLETE blocks its trip only — another trip may be complete', () => {
    const submitBlock = { delegationId: A, code: CARRIER_DATA_INCOMPLETE } as const;
    expect(claimBlockCode({ ...base, submitBlock })).toBe(CARRIER_DATA_INCOMPLETE);
    expect(claimBlockCode({ ...base, delegationId: B, submitBlock })).toBeNull();
  });
});

describe('newClaimScreen — docs/14 §27.9 (docs/42 stage 6)', () => {
  const eligible = { id: A, claimIneligibleReason: null };
  const ineligible = { id: B, claimIneligibleReason: VEHICLE_NOT_GUARANTEED };

  it('still loading → the form (its picker shows the loading state)', () => {
    expect(newClaimScreen({ isError: false, items: undefined })).toBe('form');
  });

  it('a failed read with no data is an error, never «no trips»', () => {
    expect(newClaimScreen({ isError: true, items: undefined })).toBe('error');
  });

  it('an empty list → noClaimable', () => {
    expect(newClaimScreen({ isError: false, items: [] })).toBe('noClaimable');
  });

  it('every trip outside the guarantee → allIneligible', () => {
    expect(newClaimScreen({ isError: false, items: [ineligible] })).toBe('allIneligible');
  });

  it('one eligible trip is enough for the form', () => {
    expect(newClaimScreen({ isError: false, items: [ineligible, eligible] })).toBe('form');
  });

  it('data that arrived wins over a failed refetch', () => {
    expect(newClaimScreen({ isError: true, items: [eligible] })).toBe('form');
    expect(newClaimScreen({ isError: true, items: [] })).toBe('noClaimable');
  });
});

describe('resolveInitialDelegation — `?delegation=` (§27.9, stage-6 decision 3)', () => {
  const items = [
    { id: A, claimIneligibleReason: null },
    { id: B, claimIneligibleReason: DELEGATION_LATE_NOTICE },
    { id: C, claimIneligibleReason: null },
  ];

  it('no param → today\'s draft rule, nothing reset', () => {
    expect(resolveInitialDelegation({ param: null, draftId: C, items })).toEqual({
      delegationId: C,
      resetDraft: false,
      ineligibleReason: null,
    });
    expect(resolveInitialDelegation({ param: null, draftId: B, items })).toEqual({
      delegationId: '',
      resetDraft: false,
      ineligibleReason: null,
    });
  });

  it('an unknown id is ignored silently (the draft rule applies)', () => {
    expect(resolveInitialDelegation({ param: D, draftId: C, items })).toEqual({
      delegationId: C,
      resetDraft: false,
      ineligibleReason: null,
    });
    expect(resolveInitialDelegation({ param: '   ', draftId: '', items })).toEqual({
      delegationId: '',
      resetDraft: false,
      ineligibleReason: null,
    });
  });

  it('an eligible trip is selected; a draft for the same trip is kept', () => {
    expect(resolveInitialDelegation({ param: A, draftId: A, items })).toEqual({
      delegationId: A,
      resetDraft: false,
      ineligibleReason: null,
    });
  });

  it('the param wins over a draft for another trip — the whole draft resets', () => {
    expect(resolveInitialDelegation({ param: A, draftId: C, items })).toEqual({
      delegationId: A,
      resetDraft: true,
      ineligibleReason: null,
    });
  });

  it('a draft with no trip is reset too (its facts belong to no trip)', () => {
    expect(resolveInitialDelegation({ param: A, draftId: '', items }).resetDraft).toBe(true);
  });

  it('an ineligible trip: empty field and the reason for the note', () => {
    expect(resolveInitialDelegation({ param: B, draftId: '', items })).toEqual({
      delegationId: '',
      resetDraft: true,
      ineligibleReason: DELEGATION_LATE_NOTICE,
    });
    expect(resolveInitialDelegation({ param: B, draftId: C, items })).toEqual({
      delegationId: '',
      resetDraft: true,
      ineligibleReason: DELEGATION_LATE_NOTICE,
    });
  });

  it('the param is trimmed', () => {
    expect(resolveInitialDelegation({ param: ` ${A} `, draftId: A, items }).delegationId).toBe(A);
  });
});
