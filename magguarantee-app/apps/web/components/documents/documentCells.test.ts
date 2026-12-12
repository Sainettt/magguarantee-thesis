// docs/14 B.5 — «Ważny do» and «Status» of one file.

import { describe, expect, it } from 'vitest';

import { expiryCellModel, statusBadgeModel } from './documentCells';

// 2026-11-02 12:00 Warsaw.
const NOW = new Date('2026-11-02T11:00:00.000Z');

describe('expiryCellModel', () => {
  it('approved — tone from the api severity, countdown words on line 2', () => {
    expect(
      expiryCellModel({ expiresAt: '2026-10-30', rule: 'required', status: 'approved', expirySeverity: 'expired', now: NOW }),
    ).toEqual({ kind: 'date', date: '2026-10-30', tone: 'danger', countdown: { key: 'expired', days: 3 } });
    expect(
      expiryCellModel({ expiresAt: '2026-11-02', rule: 'required', status: 'approved', expirySeverity: 'critical', now: NOW }),
    ).toEqual({ kind: 'date', date: '2026-11-02', tone: 'danger', countdown: { key: 'today' } });
    expect(
      expiryCellModel({ expiresAt: '2026-11-04', rule: 'required', status: 'approved', expirySeverity: 'warning', now: NOW }),
    ).toMatchObject({ tone: 'warning', countdown: { key: 'upcoming', days: 2 } });
    expect(
      expiryCellModel({ expiresAt: '2026-11-08', rule: 'required', status: 'approved', expirySeverity: 'upcoming', now: NOW }),
    ).toMatchObject({ tone: 'info', countdown: { key: 'upcoming', days: 6 } });
  });

  it('beyond the window — plain date, no line 2', () => {
    expect(
      expiryCellModel({ expiresAt: '2027-05-01', rule: 'required', status: 'approved', expirySeverity: null, now: NOW }),
    ).toEqual({ kind: 'date', date: '2027-05-01', tone: 'neutral', countdown: null });
  });

  it('pending is toned by the shared classifier (the api sends no severity)', () => {
    expect(
      expiryCellModel({ expiresAt: '2026-11-03', rule: 'required', status: 'pending', expirySeverity: null, now: NOW }),
    ).toMatchObject({ tone: 'warning', countdown: { key: 'upcoming', days: 1 } });
  });

  it('rejected — muted date, no countdown', () => {
    expect(
      expiryCellModel({ expiresAt: '2026-10-01', rule: 'required', status: 'rejected', expirySeverity: null, now: NOW }),
    ).toEqual({ kind: 'date', date: '2026-10-01', tone: 'muted', countdown: null });
  });

  it('no date — «brak daty» when required, «—» when optional', () => {
    expect(expiryCellModel({ expiresAt: null, rule: 'required', status: 'approved', expirySeverity: null })).toEqual({
      kind: 'noDate',
    });
    expect(expiryCellModel({ expiresAt: null, rule: 'optional', status: 'approved', expirySeverity: null })).toEqual({
      kind: 'dash',
    });
  });

  it('rule `none` — always «—», drawn by the rule, not by a leftover date (umowa GPS / porozumienie, 2026-11-12)', () => {
    for (const status of ['approved', 'pending', 'rejected'] as const) {
      expect(
        expiryCellModel({ expiresAt: '2026-10-30', rule: 'none', status, expirySeverity: 'expired', now: NOW }),
      ).toEqual({ kind: 'dash' });
      expect(expiryCellModel({ expiresAt: null, rule: 'none', status, expirySeverity: null, now: NOW })).toEqual({
        kind: 'dash',
      });
    }
  });
});

describe('statusBadgeModel', () => {
  it('approved has no badge, only the screen-reader word', () => {
    expect(statusBadgeModel('approved', null)).toEqual({ kind: 'approved', srKey: 'status.approvedSr' });
  });

  it('pending is the warning badge', () => {
    expect(statusBadgeModel('pending', null)).toEqual({
      kind: 'pending',
      variant: 'warning',
      labelKey: 'status.pending',
    });
  });

  it('rejected is the danger badge with the full reason as a second line', () => {
    const reason = 'Skan nieczytelny — prześlij proszę wyraźniejsze zdjęcie całej polisy, z datą ważności.';
    expect(statusBadgeModel('rejected', `  ${reason} `)).toEqual({
      kind: 'rejected',
      variant: 'danger',
      labelKey: 'status.rejected',
      reason,
    });
    expect(statusBadgeModel('rejected', null)).toMatchObject({ reason: null });
  });
});
