// PendingMarksService (docs/37 §4.6): re-checks the non-field «Do
// uzupełnienia» marks of ONE vehicle / trailer / driver against its current
// state — for the approval in «Weryfikacja dokumentów» and the unmount in the
// GPS registry (`dropStale`, only removes) and for the mount (`syncHeld`, also
// adds — docs/37 §5.2 decision 9). Writes and notes the audit row only on a
// change.

import type {
  DriverPendingState,
  TrailerPendingState,
  VehiclePendingState,
} from '@magguarantee/shared';

import { AuditContext, type AuditContextStore } from '../../common/audit';
import type { MarkedState, PendingMarksRepository } from './pending-marks.repository';
import { PendingMarksService } from './pending-marks.service';

const APPROVED = { status: 'approved' as const, expiresAt: null, deletedAt: null };

function build(seed: {
  vehicle?: MarkedState<VehiclePendingState> | null;
  trailer?: MarkedState<TrailerPendingState> | null;
  driver?: MarkedState<DriverPendingState> | null;
}) {
  const repo = {
    findVehicle: jest.fn(async () => seed.vehicle ?? null),
    findTrailer: jest.fn(async () => seed.trailer ?? null),
    findDriver: jest.fn(async () => seed.driver ?? null),
    writePendingFields: jest.fn(async () => undefined),
  };
  return { service: new PendingMarksService(repo as unknown as PendingMarksRepository), repo };
}

function vehicle(state: Partial<VehiclePendingState>, pendingFields: string[]): MarkedState<VehiclePendingState> {
  return {
    pendingFields,
    state: { gpsDevice: null, gb: true, it: true, fr: null, attachments: [], ...state },
  };
}

describe('PendingMarksService.dropStale', () => {
  it('vehicle without its device: `gpsAgreementScan` goes, the rest stays — written once', async () => {
    const { service, repo } = build({ vehicle: vehicle({ gpsDevice: null }, ['type', 'gpsAgreementScan']) });
    await expect(service.dropStale('vehicle', 'v-1')).resolves.toEqual(['type']);
    expect(repo.writePendingFields).toHaveBeenCalledWith('vehicle', 'v-1', ['type']);
  });

  it('vehicle: an approved umowa GPS drops it even with the device on', async () => {
    const { service } = build({
      vehicle: vehicle(
        { gpsDevice: { status: 'uzywany' }, attachments: [{ category: 'gps', ...APPROVED }] },
        ['gpsAgreementScan'],
      ),
    });
    await expect(service.dropStale('vehicle', 'v-1')).resolves.toEqual([]);
  });

  it('nothing stale → null, nothing written (device still on, no umowa)', async () => {
    const { service, repo } = build({
      vehicle: vehicle({ gpsDevice: { status: 'uzywany' } }, ['gpsAgreementScan']),
    });
    await expect(service.dropStale('vehicle', 'v-1')).resolves.toBeNull();
    expect(repo.writePendingFields).not.toHaveBeenCalled();
  });

  it('trailer: an approved XL certificate drops `certXlFile`', async () => {
    const { service, repo } = build({
      trailer: {
        pendingFields: ['certXlFile'],
        state: { certXl: true, attachments: [{ category: 'cert_xl', ...APPROVED }] },
      },
    });
    await expect(service.dropStale('trailer', 't-1')).resolves.toEqual([]);
    expect(repo.writePendingFields).toHaveBeenCalledWith('trailer', 't-1', []);
  });

  it('driver: an approved świadectwo ADR drops `adrCertificateFile`', async () => {
    const { service } = build({
      driver: {
        pendingFields: ['adrCertificateFile', 'phone'],
        state: { adr: true, attachments: [{ category: 'adr', ...APPROVED }] },
      },
    });
    await expect(service.dropStale('driver', 'd-1')).resolves.toEqual(['phone']);
  });

  it('a pending file does not count', async () => {
    const { service, repo } = build({
      driver: {
        pendingFields: ['adrCertificateFile'],
        state: { adr: true, attachments: [{ category: 'adr', ...APPROVED, status: 'pending' }] },
      },
    });
    await expect(service.dropStale('driver', 'd-1')).resolves.toBeNull();
    expect(repo.writePendingFields).not.toHaveBeenCalled();
  });

  it('a missing / soft-deleted record → null, nothing written', async () => {
    const { service, repo } = build({ vehicle: null });
    await expect(service.dropStale('vehicle', 'gone')).resolves.toBeNull();
    expect(repo.writePendingFields).not.toHaveBeenCalled();
  });

  it('notes the dropped marks on the active audit row', async () => {
    const { service } = build({ vehicle: vehicle({ gpsDevice: null }, ['gpsAgreementScan']) });
    const store: AuditContextStore = { actor: { userId: 'u-1', userRole: 'admin' }, ipAddress: null };
    await AuditContext.run(store, () => service.dropStale('vehicle', 'v-1'));
    expect(store.metadata).toEqual({
      staleMarksDropped: { entity: 'vehicle', id: 'v-1', pendingFields: [] },
    });
  });
});

// docs/37 §5.2 decisions 9, 13 — the ADDING half: a registry mount without an
// approved umowa GPS sets `gpsAgreementScan`.
describe('PendingMarksService.syncHeld', () => {
  const MOUNTED = { status: 'uzywany' as const };

  it('vehicle with a mounted device and no approved umowa → gpsAgreementScan added, written once', async () => {
    const { service, repo } = build({ vehicle: vehicle({ gpsDevice: MOUNTED }, ['type']) });
    await expect(service.syncHeld('vehicle', 'v-1')).resolves.toEqual(['type', 'gpsAgreementScan']);
    expect(repo.writePendingFields).toHaveBeenCalledTimes(1);
    expect(repo.writePendingFields).toHaveBeenCalledWith('vehicle', 'v-1', ['type', 'gpsAgreementScan']);
  });

  it('a pending / rejected umowa does not count — the mark is added', async () => {
    const { service } = build({
      vehicle: vehicle(
        {
          gpsDevice: MOUNTED,
          attachments: [
            { category: 'gps', ...APPROVED, status: 'pending' },
            { category: 'gps', ...APPROVED, status: 'rejected' },
          ],
        },
        [],
      ),
    });
    await expect(service.syncHeld('vehicle', 'v-1')).resolves.toEqual(['gpsAgreementScan']);
  });

  it('an approved umowa GPS on the vehicle → no mark, nothing written', async () => {
    const { service, repo } = build({
      vehicle: vehicle({ gpsDevice: MOUNTED, attachments: [{ category: 'gps', ...APPROVED }] }, []),
    });
    await expect(service.syncHeld('vehicle', 'v-1')).resolves.toBeNull();
    expect(repo.writePendingFields).not.toHaveBeenCalled();
  });

  it('the mark already stands → null, nothing written', async () => {
    const { service, repo } = build({ vehicle: vehicle({ gpsDevice: MOUNTED }, ['gpsAgreementScan']) });
    await expect(service.syncHeld('vehicle', 'v-1')).resolves.toBeNull();
    expect(repo.writePendingFields).not.toHaveBeenCalled();
  });

  it('countries is never added (< 2 of GB / IT / FR)', async () => {
    const { service, repo } = build({
      vehicle: vehicle({ gpsDevice: null, gb: null, it: null, fr: null }, []),
    });
    await expect(service.syncHeld('vehicle', 'v-1')).resolves.toBeNull();
    expect(repo.writePendingFields).not.toHaveBeenCalled();
  });

  it('trailer / driver: the certificate marks are added too (decision 13)', async () => {
    const t = build({ trailer: { pendingFields: [], state: { certXl: true, attachments: [] } } });
    await expect(t.service.syncHeld('trailer', 't-1')).resolves.toEqual(['certXlFile']);
    const d = build({ driver: { pendingFields: [], state: { adr: true, attachments: [] } } });
    await expect(d.service.syncHeld('driver', 'd-1')).resolves.toEqual(['adrCertificateFile']);
  });

  it('a missing / soft-deleted record → null, nothing written', async () => {
    const { service, repo } = build({ vehicle: null });
    await expect(service.syncHeld('vehicle', 'gone')).resolves.toBeNull();
    expect(repo.writePendingFields).not.toHaveBeenCalled();
  });

  it('notes the added marks on the active audit row (pendingMarksAdded)', async () => {
    const { service } = build({ vehicle: vehicle({ gpsDevice: MOUNTED }, ['rateDe']) });
    const store: AuditContextStore = { actor: { userId: 'u-1', userRole: 'admin' }, ipAddress: null };
    await AuditContext.run(store, () => service.syncHeld('vehicle', 'v-1'));
    expect(store.metadata).toEqual({
      pendingMarksAdded: {
        entity: 'vehicle',
        id: 'v-1',
        keys: ['gpsAgreementScan'],
        pendingFields: ['rateDe', 'gpsAgreementScan'],
      },
    });
  });

  it('still drops a stale mark (and notes both when both happen)', async () => {
    // Device off, 2 of 3 on: both non-field marks go, nothing is added.
    const dropOnly = build({ vehicle: vehicle({ gpsDevice: null, gb: true, it: true }, ['gpsAgreementScan', 'countries']) });
    const store: AuditContextStore = { actor: { userId: 'u-1', userRole: 'admin' }, ipAddress: null };
    await AuditContext.run(store, () => dropOnly.service.syncHeld('vehicle', 'v-1'));
    expect(store.metadata).toEqual({
      staleMarksDropped: { entity: 'vehicle', id: 'v-1', pendingFields: [] },
    });

    // Device on, no umowa, 2 of 3 now on: gpsAgreementScan added, countries dropped.
    const both = build({ vehicle: vehicle({ gpsDevice: MOUNTED, gb: true, it: true }, ['countries']) });
    const store2: AuditContextStore = { actor: { userId: 'u-1', userRole: 'admin' }, ipAddress: null };
    await AuditContext.run(store2, () => both.service.syncHeld('vehicle', 'v-1'));
    expect(store2.metadata).toEqual({
      pendingMarksAdded: { entity: 'vehicle', id: 'v-1', keys: ['gpsAgreementScan'], pendingFields: ['gpsAgreementScan'] },
      staleMarksDropped: { entity: 'vehicle', id: 'v-1', pendingFields: ['gpsAgreementScan'] },
    });
  });

  it('dropStale never adds (the mount path is the only adding caller)', async () => {
    const { service, repo } = build({ vehicle: vehicle({ gpsDevice: MOUNTED }, []) });
    await expect(service.dropStale('vehicle', 'v-1')).resolves.toBeNull();
    expect(repo.writePendingFields).not.toHaveBeenCalled();
  });
});
