// docs/39 stage 1 — the carrier archive contract: the `POST /carriers/:id/archive`
// body, the open-work 409 lists, the archive fields of `CarrierDto` and the
// `carrierArchived` badge flag of wnioski / wyjazdy.

import { describe, expect, it } from 'vitest';

import {
  ArchiveCarrierSchema,
  CARRIER_ARCHIVE_REASON_MAX,
  CARRIER_HAS_OPEN_WORK,
  CARRIER_HAS_REFERENCES,
  CARRIER_HAS_REFERENCES_MESSAGE,
  CARRIER_LOGIN_ARCHIVED_MESSAGE,
  CARRIER_OPEN_CLAIM_STATUSES,
  CARRIER_OPEN_DELEGATION_STATUSES,
  CarrierDtoSchema,
  CarrierFiltersSchema,
  CarrierHistorySchema,
  CarrierOpenWorkSchema,
} from '../src/schemas/carriers';
import { ClaimListItemSchema } from '../src/schemas/claims';

describe('ArchiveCarrierSchema (docs/39 §4.3)', () => {
  it('no body and `{}` both mean «no reason»', () => {
    expect(ArchiveCarrierSchema.parse(undefined)).toEqual({});
    expect(ArchiveCarrierSchema.parse({})).toEqual({});
  });

  it('trims the reason; whitespace-only and null mean none', () => {
    expect(ArchiveCarrierSchema.parse({ reason: '  Koniec współpracy  ' })).toEqual({
      reason: 'Koniec współpracy',
    });
    expect(ArchiveCarrierSchema.parse({ reason: '   ' })).toEqual({});
    expect(ArchiveCarrierSchema.parse({ reason: null })).toEqual({});
  });

  it(`refuses a reason longer than ${CARRIER_ARCHIVE_REASON_MAX} characters, a non-string and unknown keys`, () => {
    expect(ArchiveCarrierSchema.safeParse({ reason: 'x'.repeat(CARRIER_ARCHIVE_REASON_MAX) }).success).toBe(true);
    expect(ArchiveCarrierSchema.safeParse({ reason: 'x'.repeat(CARRIER_ARCHIVE_REASON_MAX + 1) }).success).toBe(false);
    expect(ArchiveCarrierSchema.safeParse({ reason: 5 }).success).toBe(false);
    expect(ArchiveCarrierSchema.safeParse({ reason: 'ok', force: true }).success).toBe(false);
  });
});

describe('the open work that blocks the archive (docs/39 §4.2)', () => {
  it('is the unfinished wyjazdy and the undecided wnioski', () => {
    expect(CARRIER_OPEN_DELEGATION_STATUSES).toEqual(['zgloszony', 'gotowy', 'w_trasie']);
    expect(CARRIER_OPEN_CLAIM_STATUSES).toEqual(['NA_WERYFIKACJI', 'REKLAMACJA', 'OCZEKUJE_NA_AUTORYZACJE']);
  });

  it('the 409 extensions parse — and a finished status does not', () => {
    const ok = {
      code: CARRIER_HAS_OPEN_WORK,
      delegations: [
        {
          id: '11111111-1111-4111-8111-111111111111',
          status: 'gotowy',
          plateNumber: 'WX 1',
          sideNumber: null,
          departureAt: '2026-11-24T06:00:00.000Z',
        },
      ],
      claims: [{ id: '22222222-2222-4222-8222-222222222222', nrZgl: 'GWA/001/11/26', status: 'NA_WERYFIKACJI' }],
    };
    expect(CarrierOpenWorkSchema.parse(ok)).toEqual(ok);
    expect(
      CarrierOpenWorkSchema.safeParse({ ...ok, claims: [{ ...ok.claims[0], status: 'ZAAKCEPTOWANO' }] }).success,
    ).toBe(false);
    expect(
      CarrierOpenWorkSchema.safeParse({
        ...ok,
        delegations: [{ ...ok.delegations[0], status: 'zjechal' }],
      }).success,
    ).toBe(false);
  });
});

describe('archive fields of the DTOs (docs/39 §4.10, §4.11)', () => {
  it('`archived` is a strict boolean query flag', () => {
    expect(CarrierFiltersSchema.parse({ archived: 'true' }).archived).toBe(true);
    expect(CarrierFiltersSchema.parse({}).archived).toBeUndefined();
    expect(CarrierFiltersSchema.safeParse({ archived: '1' }).success).toBe(false);
  });

  it('the archive fields of CarrierDto are additive: an older payload without them still parses', () => {
    const shape = CarrierDtoSchema.shape;
    for (const key of ['archivedAt', 'archivedBy', 'archiveReason', 'archivedFleet'] as const) {
      expect(shape[key].safeParse(undefined).success).toBe(true);
      expect(shape[key].safeParse(null).success).toBe(true);
    }
  });

  it('`carrierArchived` of a wniosek list row is an optional boolean', () => {
    const shape = ClaimListItemSchema.shape;
    expect(shape.carrierArchived.safeParse(true).success).toBe(true);
    expect(shape.carrierArchived.safeParse(undefined).success).toBe(true);
    expect(shape.carrierArchived.safeParse('yes').success).toBe(false);
  });

  it('the login message is the docs/39 §4.9 wording', () => {
    expect(CARRIER_LOGIN_ARCHIVED_MESSAGE).toBe(
      'Login należy do zarchiwizowanego przewoźnika — przywróć go albo usuń trwale',
    );
  });
});

// docs/39 stage 2 — «Usuń trwale» of a carrier with history.
describe('the CARRIER_HAS_REFERENCES 409 (docs/39 §4.1, §4.3)', () => {
  it('keeps its published code; the message points to the archive', () => {
    expect(CARRIER_HAS_REFERENCES).toBe('CARRIER_HAS_REFERENCES');
    expect(CARRIER_HAS_REFERENCES_MESSAGE).toMatch(/tylko zarchiwizować/);
  });

  it('the extensions carry the three history counts — non-negative integers, another code refused', () => {
    const ok = { code: CARRIER_HAS_REFERENCES, delegations: 2, claims: 0, episodes: 1 };
    expect(CarrierHistorySchema.parse(ok)).toEqual(ok);
    expect(CarrierHistorySchema.safeParse({ ...ok, claims: -1 }).success).toBe(false);
    expect(CarrierHistorySchema.safeParse({ ...ok, episodes: 1.5 }).success).toBe(false);
    expect(CarrierHistorySchema.safeParse({ ...ok, code: CARRIER_HAS_OPEN_WORK }).success).toBe(false);
    expect(CarrierHistorySchema.safeParse({ code: CARRIER_HAS_REFERENCES }).success).toBe(false);
  });
});
