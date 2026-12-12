import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../prisma/prisma.service';
import { DISPATCHER_MEMBERS_SELECT, dispatchersOf } from '../../teams/team-roster.select';

/**
 * The delegation projection the chat notifier needs: departure / return fields
 * plus the lead-team names (planista + the dispatch TEAM's dispatchers via the
 * vehicle, opiekun via the carrier). Kept distinct from `DelegationRow` so the
 * existing delegations repository shape stays untouched — we only select what
 * the 6-line message consumes.
 */
export interface ChatWyjazdRow {
  id: string;
  /** `Vehicle.plateNumber` — tractor plate (always present). */
  plateNumber: string;
  /** `Delegation.trailer.plateNumber` — trailer plate (always present). */
  trailerPlate: string;
  /** `Vehicle.sideNumber` (NrBoczny) — nullable; formatter omits when blank. */
  sideNumber: string | null;
  /**
   * The number of the GPS device mounted in the vehicle — the registry
   * «Urządzenia GPS» (`Vehicle.gpsDevice.number`, docs/31 stage 10; history:
   * the old vehicle column `gpsMobilePhone` was dropped in stage 12). `null`
   * without a device; the formatter then omits the ZESTAW segment.
   */
  gpsDeviceNumber: string | null;
  /** `Delegation.driverNameSnapshot` — null when not snapshotted at submit. */
  driverNameSnapshot: string | null;
  /** `Delegation.driverPhoneSnapshot` — null when not snapshotted at submit. */
  driverPhoneSnapshot: string | null;
  /**
   * Driver relation fallback for name/phone when the snapshot is missing. The
   * delegation always has a driver (`driverId` NOT NULL), so this is present.
   */
  driverFirstName: string;
  driverLastName: string;
  driverPhone: string;
  departureAt: Date;
  departureCountry: string;
  departurePostalCode: string;
  plannedReturnAt: Date;
  returnCountry: string;
  returnPostalCode: string;
  /**
   * `Delegation.planner.name` — the planista of THIS trip's period (snapshot,
   * docs/29 §3.3), not the vehicle's current planista. At `add()` time they
   * are the same person; the snapshot keeps the message right even if the job
   * runs after a transfer. Null when the trip has no planista or name unset.
   */
  planistaName: string | null;
  /**
   * Phase 11 — every dispatcher name on the vehicle's dispatch TEAM (its
   * `team_members` kind=dyspozytor rows since T3, by login). Empty when the
   * vehicle is unassigned or the team has no dispatchers. Individual nulls are
   * preserved here (the formatter drops blanks). Replaces the single
   * `dyspozytorName`.
   */
  dyspozytorNames: (string | null)[];
  /** `Carrier.opiekun.name` — null when name unset (opiekun is always present). */
  opiekunName: string | null;
}

/**
 * Read-only repository for the chat wyjazd notification. Owns its Prisma
 * access (repositories own DB access — services/processors never touch
 * `prisma.*`). A single read: the delegation projection (the weryfikator
 * lookup was removed in the Phase 11 chat rework).
 */
@Injectable()
export class ChatRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Fetch the wyjazd context for one delegation. Pulls the planista name off
   * the trip's own snapshot (docs/29), the dispatch TEAM's dispatcher names off
   * the vehicle relation and the opiekun name off the carrier relation in a
   * single query. Returns `null` if the delegation is gone (the processor
   * treats that as a skip).
   */
  async findWyjazdRow(delegationId: string): Promise<ChatWyjazdRow | null> {
    const row = await this.prisma.tx.delegation.findFirst({
      where: { id: delegationId },
      select: {
        id: true,
        departureAt: true,
        departureCountry: true,
        departurePostalCode: true,
        plannedReturnAt: true,
        returnCountry: true,
        returnPostalCode: true,
        driverNameSnapshot: true,
        driverPhoneSnapshot: true,
        driver: {
          select: { firstName: true, lastName: true, phone: true },
        },
        trailer: { select: { plateNumber: true } },
        // docs/29 — the trip's own planista (snapshot).
        planner: { select: { name: true } },
        vehicle: {
          select: {
            plateNumber: true,
            sideNumber: true,
            // docs/31 stage 10 — the registry is the source of the number.
            gpsDevice: { select: { number: true } },
            // T3 — the dispatcher roster is `team_members` (kind=dyspozytor).
            dispatchTeam: { select: { members: DISPATCHER_MEMBERS_SELECT } },
          },
        },
        carrier: {
          select: {
            opiekun: { select: { name: true } },
          },
        },
      },
    });
    if (!row) return null;
    return {
      id: row.id,
      plateNumber: row.vehicle?.plateNumber ?? '',
      trailerPlate: row.trailer?.plateNumber ?? '',
      sideNumber: row.vehicle?.sideNumber ?? null,
      gpsDeviceNumber: row.vehicle?.gpsDevice?.number ?? null,
      driverNameSnapshot: row.driverNameSnapshot,
      driverPhoneSnapshot: row.driverPhoneSnapshot,
      driverFirstName: row.driver?.firstName ?? '',
      driverLastName: row.driver?.lastName ?? '',
      driverPhone: row.driver?.phone ?? '',
      departureAt: row.departureAt,
      departureCountry: row.departureCountry,
      departurePostalCode: row.departurePostalCode,
      plannedReturnAt: row.plannedReturnAt,
      returnCountry: row.returnCountry,
      returnPostalCode: row.returnPostalCode,
      planistaName: row.planner?.name ?? null,
      dyspozytorNames: dispatchersOf(row.vehicle?.dispatchTeam?.members).map((d) => d.name),
      opiekunName: row.carrier?.opiekun?.name ?? null,
    };
  }
}
