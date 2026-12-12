import { Injectable } from '@nestjs/common';

import type { Prisma } from '@magguarantee/database';
import {
  CARRIER_OPEN_CLAIM_STATUSES,
  CARRIER_OPEN_DELEGATION_STATUSES,
  type CarrierArchivedBy,
  type CarrierArchivedFleet,
  type CarrierAttachmentCategory,
  type CarrierOpenClaim,
  type CarrierPendingFleet,
  type CarrierRegistryKind,
} from '@magguarantee/shared';

import { PrismaService } from '../prisma/prisma.service';
import { INCLUDE_SOFT_DELETED } from '../prisma/soft-delete.extension';
import {
  CARRIER_ARCHIVING_AUDIT_ACTIONS,
  CARRIER_AUDIT_TARGET_TYPE,
} from './carriers.constants';

/** An active, non-soft-deleted child (vehicle / trailer / driver). */
const ACTIVE_CHILD = { active: true, deletedAt: null } as const;

/**
 * docs/36 §2, §7 — an ACTIVE, live child that still holds a mark. Nested reads
 * bypass the soft-delete extension, hence the explicit `deletedAt: null`.
 */
const PENDING_CHILD_WHERE = { ...ACTIVE_CHILD, pendingFields: { isEmpty: false } } as const;

/**
 * docs/42 stage 2 — a child the carrier's «Flota» tab lists: live
 * (non-soft-deleted), active or switched off. Nested reads bypass the
 * soft-delete extension, hence the explicit filter.
 */
const LISTED_CHILD = { deletedAt: null } as const;

/** Nested select of the {@link PENDING_CHILD_WHERE} children (id only). */
const PENDING_CHILD_SELECT = {
  where: PENDING_CHILD_WHERE,
  select: { id: true },
} as const;

/**
 * Filtered relation `_count` of the {@link PENDING_CHILD_WHERE} children — one
 * number per relation, no child rows loaded. Only where `_count.<relation>` is
 * not already the active count (Prisma takes one filtered count per relation).
 */
const PENDING_CHILD_COUNT = { where: PENDING_CHILD_WHERE } as const;

/**
 * The carrier's approved, live company documents. Nested reads bypass the
 * soft-delete extension, so the live filter is explicit; pending / rejected
 * files count nowhere (docs/30 §3 row 3) — an upload awaiting approval does
 * not close «Brak» nor «braki danych» (docs/36 decision 12).
 */
const APPROVED_DOCUMENTS_SELECT = {
  where: { deletedAt: null, status: 'approved' },
  select: { category: true, status: true, expiresAt: true, createdAt: true },
} as const;

/**
 * Row shape returned by the carrier repository — flattens `user` so the
 * service can map straight to the wire DTO without re-walking the join.
 *
 * `phone` and `opiekunId` are non-nullable since the phase-2 migration; the
 * phase3_blocks migration tightened the rest of the operational fields
 * (`contactPerson`, `ordersEmail`, `accountEur`, `paymentTerms`,
 * `insuranceValue`, `companyAddress`) to NOT NULL — the row shape mirrors
 * that. `insuranceValue` is NOT NULL Decimal(12,2) and surfaces here as
 * `number`. The former `insuranceExpiry` / `licenseExpiry` columns were
 * dropped 2026-10-29 (docs/30 §3 rows 1, 8) — expiry lives on the files.
 *
 * `email` follows the User column which is also NOT NULL post-phase3_blocks.
 *
 * Onboarding state is derived from the live `_count` of active /
 * non-soft-deleted child fleet rows (vehicles / trailers / drivers). The
 * previous `onboardingStatus` enum column was dropped in migration
 * `20260519142043_drop_carrier_onboarding_status` — see
 * `packages/shared/src/schemas/carriers.ts` for the DTO shape this surfaces
 * into.
 */
export interface CarrierRow {
  id: string;
  userId: string;
  login: string;
  email: string;
  name: string | null;
  company: string | null;
  active: boolean;
  // `nip` is NOT NULL since 20260508_carrier_nip_vat_required.
  // `vatId` is nullable again since 20260515112821_carrier_vat_id_optional —
  // some carriers register without an EU VAT number.
  nip: string;
  vatId: string | null;
  contactPerson: string;
  phone: string;
  ordersEmail: string;
  accountEur: string;
  accountPln: string | null;
  paymentTerms: number;
  insuranceValue: number;
  numberOfVehicle: number | null;
  companyAddress: string;
  /** Kabotaż DE (docs/30 §3 rows 6, 12). */
  cabotageDe: boolean;
  /** CEIDG / KRS / foreign (docs/30 §3 row 5, docs/40); null = no kind chosen yet. */
  registryKind: CarrierRegistryKind | null;
  /** Foreign register country (ISO-2, ≠ PL) — non-null iff `registryKind = 'foreign'` (docs/40). */
  registryCountry: string | null;
  /** Foreign register name and number — non-null iff `registryKind = 'foreign'` (docs/40). */
  registryDetails: string | null;
  /**
   * The carrier's APPROVED, live company documents (category + expiry only) —
   * enough for `missingDocuments` and the "kabotaż file already effective"
   * check of `PATCH`. Pending / rejected files are deliberately absent: they
   * count nowhere (docs/30 §3 row 3).
   */
  approvedDocuments: CarrierApprovedDocument[];
  /**
   * Live counts of active, non-soft-deleted children. Populated by the
   * `_count.select` in `includeShape()`. The service maps these to the
   * `onboarding.{hasVehicle,hasTrailer,hasDriver,isComplete}` DTO block.
   */
  counts: {
    vehicles: number;
    trailers: number;
    drivers: number;
  };
  /**
   * Keys of the carrier's own fields holding an import placeholder («Do
   * uzupełnienia», docs/36 §2); `[]` = complete. `email` is the mark of
   * `User.email`, kept here too.
   */
  pendingFields: string[];
  /**
   * How many ACTIVE, non-soft-deleted vehicles / trailers / drivers still have
   * a non-empty `pendingFields` (docs/36 §2, §7) — from the filtered nested
   * selects of `includeShape()`, one batched query per child table.
   */
  pendingFleet: CarrierPendingFleet;
  opiekunId: string;
  opiekun: {
    id: string;
    login: string;
    name: string | null;
  };
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}

/** One approved, live company document on a {@link CarrierRow}. */
export interface CarrierApprovedDocument {
  category: CarrierAttachmentCategory;
  status: 'approved';
  expiresAt: Date | null;
  createdAt: Date;
}

/**
 * What the wniosek / reklamacja block reads about ONE trip — see
 * {@link CarriersRepository.findTripClaimData}.
 */
export interface TripClaimData {
  /** The trip's vehicle / trailer / driver (not soft-deleted) holds a mark now. */
  pendingRecords: boolean;
  /** `Delegation.carrierDocsCompleteAtDeparture` — the `w_trasie` snapshot. */
  carrierDocsCompleteAtDeparture: boolean | null;
}

/**
 * Slim per-carrier row returned by `listForOpiekunAggregate` — used by the
 * Phase 5 `/fleet/opiekun` and `/opiekun/carriers` services. Avoids the
 * expensive opiekun-join + flatten path of the main CarrierRow shape; we
 * only need identity + per-vehicle `id`/`active` for the delegation-driven
 * lifecycle classification, the three active-child counts and the readiness
 * inputs of «braki danych» (docs/36 §2: own marks, approved documents,
 * pending children). (`id` feeds the batched delegation-status lookup;
 * `createdAt` is no idle anchor since 2026-11-12 — the clock starts at the
 * first zjechał — and the old `lastDroveAt` km-recency signal is no longer
 * used.)
 */
/**
 * docs/42 stage 2 (docs/14 §27.12) — «Moja firma»: the narrow read of the
 * caller's own carrier ({@link CarriersRepository.findOwnProfile}). Only what
 * the carrier may see; the opiekun mini carries his account state so the
 * service can drop a deactivated / deleted one.
 */
export interface CarrierOwnProfileRow {
  company: string | null;
  name: string | null;
  email: string;
  nip: string;
  vatId: string | null;
  companyAddress: string;
  registryKind: CarrierRegistryKind | null;
  registryCountry: string | null;
  registryDetails: string | null;
  contactPerson: string;
  phone: string;
  ordersEmail: string;
  accountEur: string;
  accountPln: string | null;
  insuranceValue: number;
  /** Live vehicles / trailers / drivers, active or not (what «Flota» lists). */
  fleet: { vehicles: number; trailers: number; drivers: number };
  pendingFields: string[];
  /** Same as {@link CarrierRow.pendingFleet} (active, live children only). */
  pendingFleet: CarrierPendingFleet;
  opiekun: { name: string | null; email: string; active: boolean; deletedAt: Date | null } | null;
}

export interface OpiekunAggregateCarrierRow {
  id: string;
  login: string;
  name: string | null;
  company: string | null;
  nip: string;
  active: boolean;
  /** KREPTD wypisów count — schema column is `Carrier.numberOfVehicle`. */
  numberOfVehicle: number | null;
  vehicles: Array<{
    id: string;
    active: boolean;
  }>;
  counts: {
    vehicles: number;
    drivers: number;
    trailers: number;
  };
  /** Same as {@link CarrierRow.pendingFields}. */
  pendingFields: string[];
  /** Same as {@link CarrierRow.pendingFleet} (active, live children only). */
  pendingFleet: CarrierPendingFleet;
  cabotageDe: boolean;
  registryKind: CarrierRegistryKind | null;
  /** Same as {@link CarrierRow.approvedDocuments} (approved, live only). */
  approvedDocuments: CarrierApprovedDocument[];
}

/**
 * How many vehicles / drivers / trailers one archive or restore moved
 * (docs/39 §4.5–4.6), or one «Usuń trwale» deleted (§4.1) — the
 * `audit_log.metadata` counts.
 */
export interface CarrierFleetCounts {
  vehicles: number;
  drivers: number;
  trailers: number;
}

/**
 * The history of a carrier that forbids «Usuń trwale» (docs/39 §4.1) — its
 * wyjazdy, wnioski and guarantee idle episodes, soft-deleted ones included.
 */
export interface CarrierHistoryCounts {
  delegations: number;
  claims: number;
  episodes: number;
}

/** One open wyjazd that blocks the archive (docs/39 §4.2). */
export interface CarrierOpenDelegationRow {
  id: string;
  status: (typeof CARRIER_OPEN_DELEGATION_STATUSES)[number];
  plateNumber: string | null;
  sideNumber: string | null;
  departureAt: Date;
}

/** The open work of a carrier — empty lists = it may be archived. */
export interface CarrierOpenWorkRows {
  delegations: CarrierOpenDelegationRow[];
  claims: CarrierOpenClaim[];
}

/**
 * «Kto i dlaczego zarchiwizował» (docs/39 §4.11) — from the newest
 * `archiveCarrier` / `deleteCarrier` audit row of the carrier.
 */
export interface CarrierArchiveRecord {
  by: CarrierArchivedBy | null;
  reason: string | null;
}

/**
 * Lean row of the «Przewoźnik» picker (`GET /lookups/carriers`, docs/41 §4.3)
 * — identity, firma, NIP, the own marks and the COUNT of marked fleet records;
 * no child rows, documents or opiekun joins, since the picker loads every live
 * carrier of the scope at once.
 */
export interface CarrierLookupRow {
  id: string;
  login: string;
  name: string | null;
  company: string | null;
  nip: string;
  /** Same as {@link CarrierRow.pendingFields}. */
  pendingFields: string[];
  /**
   * Same as {@link CarrierRow.pendingFleet} (ACTIVE, live vehicles / trailers /
   * drivers with a non-empty `pendingFields`), from filtered `_count`s.
   */
  pendingFleet: CarrierPendingFleet;
}

/** Filters of {@link CarriersRepository.listForLookup}. */
export interface CarrierLookupFilters {
  /** Only the carriers this opiekun looks after (the caller's scope). */
  opiekunId?: string;
  /** Case-insensitive substring of login, name, company or NIP. */
  q?: string;
}

export interface CarrierListFilters {
  opiekunId?: string;
  active?: boolean;
  /** docs/39 §4.11 — `true` = only archived carriers; otherwise only live ones. */
  archived?: boolean;
  q?: string;
  /**
   * Onboarding-completeness filter — `true` keeps only carriers with at
   * least one active vehicle AND trailer AND driver; `false` keeps only
   * carriers missing at least one of the three; omitted keeps all.
   */
  onboardingComplete?: boolean;
  cursor?: string;
  limit: number;
}

interface CreateCarrierData {
  /**
   * Pre-generated carrier id — the multipart create stages the document files
   * in MinIO under `carriers/<id>/…` BEFORE the row exists (docs/30 §5).
   * Omitted → the DB default `gen_random_uuid()`.
   */
  id?: string;
  // user side
  login: string;
  email: string;
  name: string;
  passwordHash: string;
  active?: boolean;
  // carrier-extension side — required fields per phase3_blocks.
  company?: string | null;
  // `nip` is required since carrier_nip_vat_required (20260508).
  // `vatId` is optional again since carrier_vat_id_optional (20260515).
  nip: string;
  vatId?: string | null;
  contactPerson: string;
  phone: string;
  ordersEmail: string;
  accountEur: string;
  accountPln?: string | null;
  paymentTerms?: number;
  insuranceValue: number;
  numberOfVehicle?: number | null;
  companyAddress: string;
  opiekunId: string;
  cabotageDe: boolean;
  /**
   * CEIDG / KRS / foreign. `null` only from a data-fill mode create (docs/37
   * §4.4) — the carrier then shows `registry_unset` until staff pick the kind.
   */
  registryKind: CarrierRegistryKind | null;
  /** Foreign register country / name and number — set iff `registryKind = 'foreign'` (docs/40). */
  registryCountry?: string | null;
  registryDetails?: string | null;
  /**
   * «Do uzupełnienia» marks of a data-fill mode create (docs/37 §4.4) — the
   * keys whose column got a placeholder. Omitted = `{}` (DB default).
   */
  pendingFields?: string[];
}

interface UpdateCarrierData {
  email?: string;
  name?: string | null;
  company?: string | null;
  active?: boolean;
  passwordHash?: string;
  nip?: string | null;
  vatId?: string | null;
  // PATCH cannot null the post-phase3_blocks NOT NULL columns.
  contactPerson?: string;
  phone?: string;
  ordersEmail?: string;
  accountEur?: string;
  accountPln?: string | null;
  paymentTerms?: number;
  insuranceValue?: number;
  cabotageDe?: boolean;
  registryKind?: CarrierRegistryKind;
  /** `null` clears the column — leaving `foreign` (docs/40 §4). */
  registryCountry?: string | null;
  registryDetails?: string | null;
  numberOfVehicle?: number | null;
  companyAddress?: string;
  opiekunId?: string;
  /**
   * The keys still pending after this save (docs/36 §3.1 p. 11) — written in
   * the same carrier UPDATE (and so the same transaction as `User.email`, whose
   * mark lives here). Omitted = the save cleared nothing.
   */
  pendingFields?: string[];
}

/**
 * Read/write surface for `Carrier` (and the 1:1 `User` shadow). Per
 * docs/04-data-model.md a carrier is always created together with its user
 * row — both inserts share a transaction.
 */
@Injectable()
export class CarriersRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string): Promise<CarrierRow | null> {
    const row = await this.prisma.tx.carrier.findFirst({
      where: { id },
      include: this.includeShape(),
    });
    return row ? this.flatten(row) : null;
  }

  /**
   * An ARCHIVED carrier (docs/39 §4.6, §4.11): `deletedAt` set — the explicit
   * `deletedAt` filter makes the soft-delete extension leave the read alone.
   * `null` for a live or a missing carrier. Same row shape as `findById` (the
   * nested user / opiekun reads are not filtered by the extension; the
   * fleet counts are 0 — the fleet went to the archive with it).
   */
  async findArchivedById(id: string): Promise<CarrierRow | null> {
    const row = await this.prisma.tx.carrier.findFirst({
      where: { id, deletedAt: { not: null } },
      include: this.includeShape(),
    });
    return row ? this.flatten(row) : null;
  }

  async findByLogin(login: string): Promise<CarrierRow | null> {
    const row = await this.prisma.tx.carrier.findFirst({
      where: { user: { login } },
      include: this.includeShape(),
    });
    return row ? this.flatten(row) : null;
  }

  /**
   * Resolves the (single) Carrier id owned by a przewoznik User — server-side
   * IDOR-safe carrier resolution from the JWT `sub`, never from a client param.
   * Returns `null` when the user has no live Carrier row (mis-provisioned
   * przewoznik account). A focused `findFirst` on the indexed `userId`
   * (soft-delete-aware), so it resolves every carrier no matter how many
   * exist — the one lookup for «my carrier» across the api (claims,
   * delegations, fleet, drivers, trailers, vehicles, vehicle-daily-km).
   */
  async findIdByUserId(userId: string): Promise<string | null> {
    const row = await this.prisma.tx.carrier.findFirst({
      where: { userId, deletedAt: null },
      select: { id: true },
    });
    return row?.id ?? null;
  }

  /**
   * docs/42 stage 2 (docs/14 §27.12) — «Moja firma» of a LIVE carrier: a
   * narrow `select` (no credentials, no internal columns), the fleet counts
   * of the records the «Flota» tab lists, the fleet marks (`pendingFleet`, as
   * in {@link CarrierRow}) and the opiekun's name / e-mail with his account
   * state. `null` for a missing or archived carrier.
   */
  async findOwnProfile(carrierId: string): Promise<CarrierOwnProfileRow | null> {
    const row = await this.prisma.tx.carrier.findFirst({
      where: { id: carrierId, deletedAt: null },
      select: {
        company: true,
        nip: true,
        vatId: true,
        companyAddress: true,
        registryKind: true,
        registryCountry: true,
        registryDetails: true,
        contactPerson: true,
        phone: true,
        ordersEmail: true,
        accountEur: true,
        accountPln: true,
        insuranceValue: true,
        pendingFields: true,
        user: { select: { name: true, email: true } },
        // Nested read — not filtered by the soft-delete extension, so the
        // account state rides along and the service decides.
        opiekun: { select: { name: true, email: true, active: true, deletedAt: true } },
        vehicles: PENDING_CHILD_SELECT,
        trailers: PENDING_CHILD_SELECT,
        drivers: PENDING_CHILD_SELECT,
        _count: {
          select: {
            vehicles: { where: LISTED_CHILD },
            trailers: { where: LISTED_CHILD },
            drivers: { where: LISTED_CHILD },
          },
        },
      },
    });
    if (!row) return null;
    return {
      company: row.company,
      name: row.user.name,
      email: row.user.email,
      nip: row.nip ?? '',
      vatId: row.vatId,
      companyAddress: row.companyAddress ?? '',
      registryKind: row.registryKind,
      registryCountry: row.registryCountry,
      registryDetails: row.registryDetails,
      contactPerson: row.contactPerson ?? '',
      phone: row.phone ?? '',
      ordersEmail: row.ordersEmail ?? '',
      accountEur: row.accountEur ?? '',
      accountPln: row.accountPln,
      insuranceValue: decimalToNumber(row.insuranceValue) ?? 0,
      fleet: {
        vehicles: row._count.vehicles,
        trailers: row._count.trailers,
        drivers: row._count.drivers,
      },
      pendingFields: row.pendingFields ?? [],
      pendingFleet: {
        vehicles: row.vehicles.length,
        trailers: row.trailers.length,
        drivers: row.drivers.length,
      },
      opiekun: row.opiekun ?? null,
    };
  }

  /**
   * Lists the Carrier ids supervised by an opiekun (`Carrier.opiekunId ===
   * opiekunId`, live rows only), uncapped. Server-side scope resolution for the
   * opiekun km-report and the opiekun `_scopeFilters` of vehicles / drivers /
   * trailers — mirrors the `listForOpiekunAggregate({ opiekunId })` filter but
   * returns only the id set (no per-vehicle / count joins). An opiekun with no
   * supervised carriers yields an empty array, which the caller turns into an
   * empty board (NOT all vehicles).
   *
   * `includeArchived` (docs/39 §3 decision 7) — his ARCHIVED carriers too: the
   * wyjazdy of an archived carrier stay readable by its opiekun (the
   * delegation scope), while every fleet / km surface keeps the live set.
   */
  async listIdsForOpiekun(
    opiekunId: string,
    opts: { includeArchived?: boolean } = {},
  ): Promise<string[]> {
    if (opts.includeArchived) {
      const all = (await this.prisma.tx.carrier.findMany({
        where: { opiekunId },
        select: { id: true },
        [INCLUDE_SOFT_DELETED]: true,
      } as unknown as Prisma.CarrierFindManyArgs)) as Array<{ id: string }>;
      return all.map((r) => r.id);
    }
    const rows = await this.prisma.tx.carrier.findMany({
      where: { opiekunId, deletedAt: null },
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }

  /**
   * Slim row shape for the Phase 5 opiekun fleet aggregate. Includes the
   * minimal per-vehicle fields needed for the delegation-driven lifecycle
   * classification (`id`, `active`) plus the live `_count` of
   * active children for the lighter `/opiekun/carriers` surface, and the
   * readiness inputs of «braki danych» (docs/36 §2). Soft-deleted rows are
   * excluded by the Prisma soft-delete extension on the parent Carrier and by
   * explicit filters on the nested reads.
   *
   * Query budget — constant, not per carrier: Prisma resolves every nested
   * relation read below with ONE batched query over all carriers of the result
   * (`IN (…)`), so adding the pending children and the documents adds three
   * queries to the whole list, never N.
   */
  async listForOpiekunAggregate(filters: {
    opiekunId?: string;
  }): Promise<OpiekunAggregateCarrierRow[]> {
    const where: Record<string, unknown> = {};
    if (filters.opiekunId) where.opiekunId = filters.opiekunId;
    const rows = await this.prisma.tx.carrier.findMany({
      where,
      include: {
        user: {
          select: { id: true, login: true, name: true, active: true },
        },
        vehicles: {
          // Nested relation reads bypass the soft-delete extension (it only
          // injects `deletedAt: null` on the TOP-LEVEL model — here Carrier),
          // so filter explicitly. Without this, soft-deleted vehicles leak
          // into the opiekun jezdzące/stojące classification (the sibling
          // `_count.vehicles` already filters, so the two would disagree).
          // NOT scoped to `active: true` — the classifier also buckets
          // deactivated vehicles (as `wylaczone`). `pendingFields` rides along
          // so the pending vehicles need no second read (counted for the
          // ACTIVE ones only, below).
          where: { deletedAt: null },
          select: { id: true, active: true, pendingFields: true },
        },
        // docs/36 §2 — `vehicles` is taken above, so only the trailers and
        // drivers need their own filtered nested select (see `includeShape`).
        trailers: PENDING_CHILD_SELECT,
        drivers: PENDING_CHILD_SELECT,
        // docs/36 decision 12 — the approved, live company documents.
        attachments: APPROVED_DOCUMENTS_SELECT,
        _count: {
          select: {
            vehicles: { where: ACTIVE_CHILD },
            drivers: { where: ACTIVE_CHILD },
            trailers: { where: ACTIVE_CHILD },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((r) => ({
      id: r.id,
      login: r.user.login,
      name: r.user.name,
      company: r.company,
      nip: r.nip ?? '',
      active: r.user.active,
      numberOfVehicle: r.numberOfVehicle,
      vehicles: r.vehicles.map((v) => ({
        id: v.id,
        active: v.active,
      })),
      counts: {
        vehicles: r._count.vehicles,
        drivers: r._count.drivers,
        trailers: r._count.trailers,
      },
      pendingFields: r.pendingFields ?? [],
      pendingFleet: {
        vehicles: r.vehicles.filter(
          (v) => v.active && (v.pendingFields ?? []).length > 0,
        ).length,
        trailers: r.trailers.length,
        drivers: r.drivers.length,
      },
      cabotageDe: r.cabotageDe,
      registryKind: r.registryKind,
      approvedDocuments: toApprovedDocuments(r.attachments),
    }));
  }

  /**
   * The per-trip part of the wniosek / reklamacja block (docs/36 decisions
   * 10, 16) — one read of the delegation with its three records:
   *   - `pendingRecords` — the trip's vehicle, trailer or driver holds a mark
   *     NOW. Deliberately NOT scoped to `active`: the trip ran with these
   *     records, so an inactive one with marks still blocks. A soft-deleted
   *     record is ignored — nested reads bypass the soft-delete extension, so
   *     the `deletedAt` is checked here;
   *   - `carrierDocsCompleteAtDeparture` — the `w_trasie` snapshot (user
   *     decision 2026-11-18): the carrier's mandatory company documents were
   *     complete when the trip departed (`null` = no snapshot).
   * `null` for a missing / soft-deleted delegation (nothing of the trip to
   * judge). Their marks are a `DelegationRow` concern nowhere else.
   */
  async findTripClaimData(delegationId: string): Promise<TripClaimData | null> {
    const record = { select: { pendingFields: true, deletedAt: true } } as const;
    const row = await this.prisma.tx.delegation.findFirst({
      where: { id: delegationId },
      select: {
        carrierDocsCompleteAtDeparture: true,
        vehicle: record,
        trailer: record,
        driver: record,
      },
    });
    if (!row) return null;
    return {
      pendingRecords: [row.vehicle, row.trailer, row.driver].some(
        (r) => r !== null && r.deletedAt === null && (r.pendingFields ?? []).length > 0,
      ),
      // `?? null`: defensive sentinel for the soft-delete extension's widened
      // inferred type (the column exists since 20261118120000).
      carrierDocsCompleteAtDeparture: row.carrierDocsCompleteAtDeparture ?? null,
    };
  }

  async list(filters: CarrierListFilters): Promise<CarrierRow[]> {
    const andClauses: Record<string, unknown>[] = [];
    const where: Record<string, unknown> = {};
    if (filters.opiekunId) where.opiekunId = filters.opiekunId;
    if (filters.q) {
      const q = filters.q;
      where.OR = [
        { user: { login: { contains: q, mode: 'insensitive' } } },
        { user: { name: { contains: q, mode: 'insensitive' } } },
        { nip: { contains: q, mode: 'insensitive' } },
      ];
    }
    if (typeof filters.active === 'boolean') {
      where.user = {
        ...((where.user as Record<string, unknown>) ?? {}),
        active: filters.active,
      };
    }
    // Onboarding-completeness filter. The carrier has no `onboardingStatus`
    // column anymore — we instead require (or forbid) at least one matching
    // child per type via Prisma `some`/`none` relation filters.
    //   complete=true  → vehicles.some && trailers.some && drivers.some
    //   complete=false → NOT(complete=true), i.e. at least one of the three
    //                    is empty. Modelled as an OR-of-`none`s, which is the
    //                    semantic inverse of an AND-of-`some`s.
    if (typeof filters.onboardingComplete === 'boolean') {
      const activeChild = { active: true, deletedAt: null };
      if (filters.onboardingComplete) {
        andClauses.push({ vehicles: { some: activeChild } });
        andClauses.push({ trailers: { some: activeChild } });
        andClauses.push({ drivers: { some: activeChild } });
      } else {
        andClauses.push({
          OR: [
            { vehicles: { none: activeChild } },
            { trailers: { none: activeChild } },
            { drivers: { none: activeChild } },
          ],
        });
      }
    }
    if (andClauses.length > 0) {
      where.AND = andClauses;
    }
    // docs/39 §4.11 — the archive: an explicit `deletedAt` filter, which the
    // soft-delete extension then leaves alone (it injects `deletedAt: null`
    // — the live list — only when the key is absent). Newest archived first.
    if (filters.archived === true) {
      where.deletedAt = { not: null };
    }
    const orderBy:
      | Prisma.CarrierOrderByWithRelationInput
      | Prisma.CarrierOrderByWithRelationInput[] =
      filters.archived === true
        ? [{ deletedAt: 'desc' }, { createdAt: 'desc' }]
        : { createdAt: 'desc' };
    const rows = await this.prisma.tx.carrier.findMany({
      where,
      include: this.includeShape(),
      orderBy,
      take: filters.limit + 1,
      ...(filters.cursor
        ? { skip: 1, cursor: { id: filters.cursor } }
        : {}),
    });
    return rows.map((r) => this.flatten(r));
  }

  /**
   * Every LIVE carrier matching the filters, uncapped and unordered — the
   * «Przewoźnik» picker (`GET /lookups/carriers`, docs/41 §4.3). The service
   * orders by the display label (Polish collation — not expressible as a
   * Prisma `orderBy` over `company ?? name ?? login`) and applies the `q` cap
   * itself, so the cap keeps the first rows of THAT order. Uncapped is fine:
   * without `q` the picker takes the whole scope anyway (hundreds of rows).
   *
   * `deletedAt: null` is explicit (the extension then leaves the where alone):
   * archived carriers never appear (docs/39 §5).
   *
   * The fleet marks (`pendingFleet`, docs/36 §2, §7 — the picker's «Do
   * uzupełnienia» badge counts them like the carriers list) are filtered
   * relation `_count`s in the same `findMany`: Prisma resolves them as
   * subqueries of the one statement, no child row is loaded and there is no
   * N+1.
   */
  async listForLookup(filters: CarrierLookupFilters): Promise<CarrierLookupRow[]> {
    const where: Prisma.CarrierWhereInput = { deletedAt: null };
    if (filters.opiekunId !== undefined) where.opiekunId = filters.opiekunId;
    if (filters.q !== undefined) {
      const contains = { contains: filters.q, mode: 'insensitive' } as const;
      where.OR = [
        { user: { login: contains } },
        { user: { name: contains } },
        { company: contains },
        { nip: contains },
      ];
    }
    const rows = await this.prisma.tx.carrier.findMany({
      where,
      select: {
        id: true,
        company: true,
        nip: true,
        pendingFields: true,
        user: { select: { login: true, name: true } },
        _count: {
          select: {
            vehicles: PENDING_CHILD_COUNT,
            trailers: PENDING_CHILD_COUNT,
            drivers: PENDING_CHILD_COUNT,
          },
        },
      },
    });
    return rows.map((r) => ({
      id: r.id,
      login: r.user.login,
      name: r.user.name,
      company: r.company,
      // `?? ''` / `?? []`: defensive sentinels for the soft-delete
      // extension's widened inferred type (both columns are NOT NULL).
      nip: r.nip ?? '',
      pendingFields: r.pendingFields ?? [],
      pendingFleet: {
        vehicles: r._count.vehicles,
        trailers: r._count.trailers,
        drivers: r._count.drivers,
      },
    }));
  }

  /**
   * Runs `fn` in one DB transaction that every repository call inside it
   * joins (`PrismaService.inTransaction`). The multipart carrier create /
   * update (`@Audit({ manualTransaction: true })`) uses it: MinIO uploads are
   * staged first, then user + carrier + attachment rows commit together
   * (docs/30 §5).
   */
  transaction<T>(fn: () => Promise<T>): Promise<T> {
    return this.prisma.inTransaction(fn);
  }

  async create(data: CreateCarrierData): Promise<CarrierRow> {
    // Atomicity: the caller wraps this in `transaction(...)` (the multipart
    // create stages its document files in MinIO first, then writes user +
    // carrier + attachment rows in ONE transaction — docs/30 §5); `this.prisma.tx`
    // resolves to that transaction. Outside one (e.g. seed scripts) `tx` falls
    // back to the root client and the two inserts run sequentially without
    // rollback — acceptable for the non-HTTP paths.
    const tx = this.prisma.tx;
    const user = await tx.user.create({
      data: {
        login: data.login,
        email: data.email,
        name: data.name,
        role: 'przewoznik',
        passwordHash: data.passwordHash,
        active: data.active ?? true,
      },
    });
    const carrier = await tx.carrier.create({
      data: {
        ...(data.id !== undefined ? { id: data.id } : {}),
        userId: user.id,
        company: data.company ?? null,
        nip: data.nip,
        vatId: data.vatId ?? null,
        contactPerson: data.contactPerson,
        phone: data.phone,
        ordersEmail: data.ordersEmail,
        accountEur: data.accountEur,
        accountPln: data.accountPln ?? null,
        // DB default is 30 — only forward when caller specified.
        ...(data.paymentTerms !== undefined
          ? { paymentTerms: data.paymentTerms }
          : {}),
        insuranceValue: data.insuranceValue,
        numberOfVehicle: data.numberOfVehicle ?? null,
        companyAddress: data.companyAddress,
        opiekunId: data.opiekunId,
        cabotageDe: data.cabotageDe,
        registryKind: data.registryKind,
        registryCountry: data.registryCountry ?? null,
        registryDetails: data.registryDetails ?? null,
        ...(data.pendingFields !== undefined ? { pendingFields: data.pendingFields } : {}),
      },
      include: this.includeShape(),
    });
    return this.flatten(carrier);
  }

  async update(id: string, data: UpdateCarrierData): Promise<CarrierRow> {
    const userPatch: Record<string, unknown> = {};
    const carrierPatch: Record<string, unknown> = {};

    if (data.email !== undefined) userPatch.email = data.email;
    if (data.name !== undefined) userPatch.name = data.name;
    if (data.active !== undefined) userPatch.active = data.active;
    if (data.passwordHash !== undefined) userPatch.passwordHash = data.passwordHash;

    const carrierFields: (keyof UpdateCarrierData)[] = [
      'company',
      'nip',
      'vatId',
      'contactPerson',
      'phone',
      'ordersEmail',
      'accountEur',
      'accountPln',
      'paymentTerms',
      'insuranceValue',
      'cabotageDe',
      'registryKind',
      'registryCountry',
      'registryDetails',
      'numberOfVehicle',
      'companyAddress',
      'opiekunId',
      'pendingFields',
    ];
    for (const k of carrierFields) {
      if (data[k] !== undefined) {
        carrierPatch[k] = data[k];
      }
    }

    // See `create()` for the atomicity note — the multipart PATCH
    // /carriers/:id runs this inside `transaction(...)` together with the
    // document rows (other callers — deactivate / reactivate / reset-password —
    // run in the audit interceptor's ambient transaction).
    const tx = this.prisma.tx;
    const carrier = await tx.carrier.findFirst({ where: { id } });
    if (!carrier) {
      throw new Error('Carrier disappeared mid-update');
    }
    if (Object.keys(userPatch).length > 0) {
      await tx.user.update({
        where: { id: carrier.userId },
        data: userPatch,
      });
    }
    const out = await tx.carrier.update({
      where: { id },
      data: carrierPatch,
      include: this.includeShape(),
    });
    return this.flatten(out);
  }

  async setActive(id: string, active: boolean): Promise<CarrierRow> {
    return this.update(id, { active });
  }

  /**
   * The archive cascade (docs/39 §4.5; docs/04 «Cascade при удалении
   * Carrier») — THE one cascade of `POST /carriers/:id/archive` and, until
   * stage 4, `DELETE /carriers/:id`. ONE timestamp `now` on every row:
   *   - the carrier's live vehicles, drivers, trailers get ONLY `deletedAt`
   *     — their `active` is their own flag and stays, so a restore can tell a
   *     record switched off before the archive (rows deleted one by one
   *     earlier keep their own, older `deletedAt`);
   *   - the pending planista-transfer requests of its vehicles are cancelled,
   *     closed by `actorId` (docs/29 U6);
   *   - the carrier gets `deletedAt`, its User `deletedAt` + `active = false`
   *     (the login is closed).
   * Runs on `prisma.tx` — the ambient `@Audit` transaction, so the cascade,
   * the GPS release `CarriersService.archive` does right after (`VehicleGps
   * LinkService.releaseForDeletedCarrier`, docs/31 §3 п. 28 — after the
   * vehicle UPDATE, keeping the vehicle → device lock order) and the audit row
   * commit as one. `null` when the carrier is not live.
   */
  async archive(
    id: string,
    actorId: string | null,
    now: Date,
  ): Promise<CarrierFleetCounts | null> {
    const tx = this.prisma.tx;
    const carrier = await tx.carrier.findFirst({
      where: { id },
      select: { id: true, userId: true },
    });
    if (!carrier) return null;
    const vehicles = await tx.vehicle.updateMany({
      where: { carrierId: id, deletedAt: null },
      data: { deletedAt: now },
    });
    await tx.vehiclePlannerTransfer.updateMany({
      where: { status: 'pending', vehicle: { carrierId: id } },
      data: { status: 'cancelled', decidedAt: now, decidedById: actorId },
    });
    const drivers = await tx.driver.updateMany({
      where: { carrierId: id, deletedAt: null },
      data: { deletedAt: now },
    });
    const trailers = await tx.trailer.updateMany({
      where: { carrierId: id, deletedAt: null },
      data: { deletedAt: now },
    });
    await tx.carrier.update({ where: { id }, data: { deletedAt: now } });
    await tx.user.update({
      where: { id: carrier.userId },
      data: { deletedAt: now, active: false },
    });
    return {
      vehicles: vehicles.count,
      drivers: drivers.count,
      trailers: trailers.count,
    };
  }

  /**
   * «Przywróć» (docs/39 §4.6): clears `deletedAt` on the carrier, sets its
   * User `deletedAt = null, active = true`, and clears `deletedAt` ONLY on the
   * vehicles / drivers / trailers whose `deletedAt` EQUALS the carrier's —
   * the ones archived together with it. Rows deleted one by one earlier stay
   * deleted; `active` of the fleet is left as it is. The explicit `deletedAt`
   * filters make the soft-delete extension leave the reads / `updateMany`
   * alone. Runs on `prisma.tx` (the `@Audit` transaction). `null` when the
   * carrier is not archived (live or missing).
   */
  async restore(id: string): Promise<CarrierFleetCounts | null> {
    const tx = this.prisma.tx;
    const carrier = await tx.carrier.findFirst({
      where: { id, deletedAt: { not: null } },
      select: { id: true, userId: true, deletedAt: true },
    });
    if (!carrier?.deletedAt) return null;
    const at = carrier.deletedAt;
    const vehicles = await tx.vehicle.updateMany({
      where: { carrierId: id, deletedAt: at },
      data: { deletedAt: null },
    });
    const drivers = await tx.driver.updateMany({
      where: { carrierId: id, deletedAt: at },
      data: { deletedAt: null },
    });
    const trailers = await tx.trailer.updateMany({
      where: { carrierId: id, deletedAt: at },
      data: { deletedAt: null },
    });
    await tx.carrier.update({ where: { id }, data: { deletedAt: null } });
    await tx.user.update({
      where: { id: carrier.userId },
      data: { deletedAt: null, active: true },
    });
    return {
      vehicles: vehicles.count,
      drivers: drivers.count,
      trailers: trailers.count,
    };
  }

  /**
   * The open work that blocks the archive (docs/39 §3 decision 4, §4.2): the
   * carrier's LIVE wyjazdy in `zgloszony` / `gotowy` / `w_trasie` and LIVE
   * wnioski in `NA_WERYFIKACJI` / `REKLAMACJA` / `OCZEKUJE_NA_AUTORYZACJE`
   * (top-level reads — the extension drops soft-deleted rows), oldest first.
   * The vehicle read is nested (not filtered) — a deleted tractor still names
   * its trip.
   */
  async findOpenWork(id: string): Promise<CarrierOpenWorkRows> {
    const tx = this.prisma.tx;
    const [delegations, claims] = await Promise.all([
      tx.delegation.findMany({
        where: { carrierId: id, status: { in: [...CARRIER_OPEN_DELEGATION_STATUSES] } },
        select: {
          id: true,
          status: true,
          departureAt: true,
          vehicle: { select: { plateNumber: true, sideNumber: true } },
        },
        orderBy: [{ departureAt: 'asc' }, { id: 'asc' }],
      }),
      tx.claim.findMany({
        where: { carrierId: id, status: { in: [...CARRIER_OPEN_CLAIM_STATUSES] } },
        select: { id: true, nrZgl: true, status: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
    ]);
    return {
      delegations: delegations.flatMap((d) =>
        isOpenDelegationStatus(d.status)
          ? [
              {
                id: d.id,
                status: d.status,
                plateNumber: d.vehicle?.plateNumber ?? null,
                sideNumber: d.vehicle?.sideNumber ?? null,
                departureAt: d.departureAt,
              },
            ]
          : [],
      ),
      claims: claims.flatMap((c) =>
        isOpenClaimStatus(c.status) ? [{ id: c.id, nrZgl: c.nrZgl, status: c.status }] : [],
      ),
    };
  }

  /**
   * The fleet archived TOGETHER with the carrier (docs/39 §4.6, §4.11): its
   * vehicles / trailers / drivers whose `deletedAt` equals `archivedAt` — what
   * a restore brings back. Explicit `deletedAt` → the extension leaves the
   * reads alone. Vehicles and trailers by plate, drivers by surname.
   */
  async findArchivedFleet(carrierId: string, archivedAt: Date): Promise<CarrierArchivedFleet> {
    const tx = this.prisma.tx;
    const where = { carrierId, deletedAt: archivedAt };
    const [vehicles, trailers, drivers] = await Promise.all([
      tx.vehicle.findMany({
        where,
        select: { id: true, plateNumber: true, sideNumber: true, type: true, active: true },
        orderBy: [{ plateNumber: 'asc' }, { id: 'asc' }],
      }),
      tx.trailer.findMany({
        where,
        select: { id: true, plateNumber: true, active: true, trailerType: { select: { name: true } } },
        orderBy: [{ plateNumber: 'asc' }, { id: 'asc' }],
      }),
      tx.driver.findMany({
        where,
        select: { id: true, firstName: true, lastName: true, active: true },
        orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }],
      }),
    ]);
    return {
      vehicles: vehicles.map((v) => ({
        id: v.id,
        plateNumber: v.plateNumber,
        sideNumber: v.sideNumber ?? null,
        type: v.type,
        active: v.active,
      })),
      trailers: trailers.map((t) => ({
        id: t.id,
        plateNumber: t.plateNumber,
        trailerType: t.trailerType.name,
        active: t.active,
      })),
      drivers: drivers.map((d) => ({
        id: d.id,
        firstName: d.firstName,
        lastName: d.lastName,
        active: d.active,
      })),
    };
  }

  /**
   * «Kto i dlaczego» of each archived carrier (docs/39 §4.11): the newest
   * `archiveCarrier` / `deleteCarrier` audit row per carrier id — actor and
   * `metadata.reason`. ONE query for the whole page; a carrier without such a
   * row is absent from the map. The `user` read is nested — an actor deleted
   * since still names himself.
   */
  async findArchiveRecords(carrierIds: readonly string[]): Promise<Map<string, CarrierArchiveRecord>> {
    const out = new Map<string, CarrierArchiveRecord>();
    if (carrierIds.length === 0) return out;
    const rows = await this.prisma.tx.auditLog.findMany({
      where: {
        action: { in: [...CARRIER_ARCHIVING_AUDIT_ACTIONS] },
        targetType: CARRIER_AUDIT_TARGET_TYPE,
        targetKey: { in: [...new Set(carrierIds)] },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: {
        targetKey: true,
        metadata: true,
        user: { select: { id: true, login: true, name: true } },
      },
    });
    for (const row of rows) {
      if (row.targetKey === null || out.has(row.targetKey)) continue;
      out.set(row.targetKey, { by: row.user ?? null, reason: reasonOf(row.metadata) });
    }
    return out;
  }

  /**
   * True when `login` belongs to an ARCHIVED carrier (docs/39 §4.9) — the
   * `users_login_key` counts soft-deleted users, so the archive keeps the
   * login taken. The nested `user` filter is not touched by the extension.
   */
  async isLoginOfArchivedCarrier(login: string): Promise<boolean> {
    const row = await this.prisma.tx.carrier.findFirst({
      where: { deletedAt: { not: null }, user: { login } },
      select: { id: true },
    });
    return row !== null;
  }

  // ── «Usuń trwale» (docs/39 §3 decision 5, §4.1) ──────────

  /**
   * Step 1 of «Usuń trwale»: row locks held to the end of the ambient `@Audit`
   * transaction — every vehicle of the carrier (soft-deleted ones too), then
   * the carrier row; the archive cascade takes them in the same order. The
   * vehicle locks keep the GPS registry's vehicle → device order (a concurrent
   * mount waits, so the release that follows sees every mounted device). The
   * carrier lock (`FOR UPDATE` conflicts with the `FOR KEY SHARE` of an FK
   * check) makes a wyjazd / wniosek / episode / fleet row inserted
   * concurrently wait for this transaction, so the history counted after it is
   * final. Raw SQL — no soft-delete filter applies. `false` when there is no
   * carrier row at all (live or archived).
   */
  async lockForHardDelete(id: string): Promise<boolean> {
    const tx = this.prisma.tx;
    await tx.$queryRaw`
      SELECT "id" FROM "vehicles" WHERE "carrierId" = ${id}::uuid ORDER BY "id" FOR UPDATE`;
    const carrier = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "carriers" WHERE "id" = ${id}::uuid FOR UPDATE`;
    return carrier.length > 0;
  }

  /**
   * The HISTORY of a carrier (docs/39 §4.1) — what forbids «Usuń trwale»: its
   * wyjazdy, wnioski and guarantee idle episodes. Counted with the
   * `[INCLUDE_SOFT_DELETED]` escape hatch: a soft-deleted wyjazd / wniosek is
   * history too, and Postgres still counts it for the RESTRICT FK (the flag
   * is a no-op on the non-soft `guaranteeIdleEpisode`). A fleet record can
   * never change carrier, so `carrierId` reaches every wyjazd / episode of
   * the fleet as well. The fleet itself, its files, daily km, planista
   * transfers and assignments are NOT history — `purge` deletes them.
   */
  async countHistory(id: string): Promise<CarrierHistoryCounts> {
    const tx = this.prisma.tx;
    const [delegations, claims, episodes] = await Promise.all([
      tx.delegation.count({
        where: { carrierId: id },
        [INCLUDE_SOFT_DELETED]: true,
      } as unknown as Prisma.DelegationCountArgs),
      tx.claim.count({
        where: { carrierId: id },
        [INCLUDE_SOFT_DELETED]: true,
      } as unknown as Prisma.ClaimCountArgs),
      tx.guaranteeIdleEpisode.count({
        where: { carrierId: id },
        [INCLUDE_SOFT_DELETED]: true,
      } as unknown as Prisma.GuaranteeIdleEpisodeCountArgs),
    ]);
    return { delegations, claims, episodes };
  }

  /**
   * MinIO keys of every file «Usuń trwale» removes (docs/39 §4.1): the
   * attachment rows of the carrier, of its vehicles, drivers and trailers —
   * soft-deleted rows and the rows of soft-deleted records included (the
   * top-level flag opts out of the extension; it never touches the nested
   * relation filters). Read BEFORE `purge` — the rows go by cascade. Distinct
   * (one object, one delete), sorted.
   */
  async listStorageKeys(id: string): Promise<string[]> {
    const tx = this.prisma.tx;
    const args = (where: Record<string, unknown>) => ({
      where,
      select: { storageKey: true },
      [INCLUDE_SOFT_DELETED]: true,
    });
    const groups = (await Promise.all([
      tx.carrierAttachment.findMany(
        args({ carrierId: id }) as unknown as Prisma.CarrierAttachmentFindManyArgs,
      ),
      tx.vehicleAttachment.findMany(
        args({ vehicle: { carrierId: id } }) as unknown as Prisma.VehicleAttachmentFindManyArgs,
      ),
      tx.driverAttachment.findMany(
        args({ driver: { carrierId: id } }) as unknown as Prisma.DriverAttachmentFindManyArgs,
      ),
      tx.trailerAttachment.findMany(
        args({ trailer: { carrierId: id } }) as unknown as Prisma.TrailerAttachmentFindManyArgs,
      ),
    ])) as Array<Array<{ storageKey: string }>>;
    return [...new Set(groups.flat().map((r) => r.storageKey))].sort();
  }

  /**
   * «Usuń trwale» (docs/39 §4.1) — PHYSICALLY removes the carrier, its whole
   * fleet and its User on `prisma.tx` (the `@Audit` transaction), soft-deleted
   * rows included. The FKs stay `RESTRICT` (docs/12): the deletes are
   * explicit, in an order the FKs accept:
   *   1. the planista assignment journal of its vehicles — it would go by the
   *      vehicle cascade, but `vehicle_planner_assignments.transferId /
   *      endTransferId` RESTRICT the transfers of step 2;
   *   2. the planista transfers of its vehicles, every status
   *      (`vehicle_planner_transfers.vehicleId` RESTRICT, no cascade);
   *   3. the vehicles — attachments and daily km by `ON DELETE CASCADE`;
   *   4. the drivers, 5. the trailers — attachments by cascade;
   *   6. the carrier — `carrier_attachments` by cascade;
   *   7. its User — refresh tokens, push subscriptions, team memberships by
   *      cascade; every `…ById` / `audit_log.userId` pointing at it becomes
   *      NULL (`SET NULL`; the append-only trigger of audit_log allows exactly
   *      that, migration 20260914120000). The login is free again.
   * The soft-delete models delete physically only through the
   * `[INCLUDE_SOFT_DELETED]` escape hatch (else they would survive as
   * soft-deleted ghosts). Preconditions, the caller's: no history
   * (`countHistory` — else the RESTRICT FKs of wyjazdy / wnioski / episodes
   * raise P2003) and no GPS device mounted in the fleet
   * (`gps_devices.vehicleId` RESTRICT — `VehicleGpsLinkService.
   * releaseForDeletedCarrier` first). Answers the deleted fleet counts; `null`
   * when there is no carrier row.
   */
  async purge(id: string): Promise<CarrierFleetCounts | null> {
    const tx = this.prisma.tx;
    const carrier = (await tx.carrier.findFirst({
      where: { id },
      select: { userId: true },
      [INCLUDE_SOFT_DELETED]: true,
    } as unknown as Prisma.CarrierFindFirstArgs)) as { userId: string } | null;
    if (!carrier) return null;
    const ofFleet = { vehicle: { carrierId: id } };
    await tx.vehiclePlannerAssignment.deleteMany({ where: ofFleet });
    await tx.vehiclePlannerTransfer.deleteMany({ where: ofFleet });
    const vehicles = await tx.vehicle.deleteMany({
      where: { carrierId: id },
      [INCLUDE_SOFT_DELETED]: true,
    } as unknown as Prisma.VehicleDeleteManyArgs);
    const drivers = await tx.driver.deleteMany({
      where: { carrierId: id },
      [INCLUDE_SOFT_DELETED]: true,
    } as unknown as Prisma.DriverDeleteManyArgs);
    const trailers = await tx.trailer.deleteMany({
      where: { carrierId: id },
      [INCLUDE_SOFT_DELETED]: true,
    } as unknown as Prisma.TrailerDeleteManyArgs);
    await tx.carrier.deleteMany({
      where: { id },
      [INCLUDE_SOFT_DELETED]: true,
    } as unknown as Prisma.CarrierDeleteManyArgs);
    await tx.user.deleteMany({
      where: { id: carrier.userId },
      [INCLUDE_SOFT_DELETED]: true,
    } as unknown as Prisma.UserDeleteManyArgs);
    return { vehicles: vehicles.count, drivers: drivers.count, trailers: trailers.count };
  }

  // ── helpers ──────────────────────────────────────────────

  private includeShape() {
    // Counts are filtered to active + non-soft-deleted children only — this
    // mirrors the semantic of the dropped `onboardingStatus` enum (which
    // tracked "is the carrier currently usable"). `_count` with per-relation
    // filters requires Prisma ≥ 4.3 — we're on 5.20.x, so this is supported
    // natively in one query (no N+1 separate counts).
    return {
      user: {
        select: {
          id: true,
          login: true,
          email: true,
          name: true,
          active: true,
        },
      },
      opiekun: {
        select: { id: true, login: true, name: true },
      },
      _count: {
        select: {
          vehicles: { where: ACTIVE_CHILD },
          trailers: { where: ACTIVE_CHILD },
          drivers: { where: ACTIVE_CHILD },
        },
      },
      // docs/36 §2, §7 — the active, live children still holding placeholders.
      // `_count.<relation>` already carries the active count and Prisma allows
      // one filtered `_count` per relation, so these are filtered nested
      // selects of the id only; Prisma batches each into ONE query over every
      // carrier of the result (`IN (…)`), no N+1.
      vehicles: PENDING_CHILD_SELECT,
      trailers: PENDING_CHILD_SELECT,
      drivers: PENDING_CHILD_SELECT,
      // Approved, live company documents — `missingDocuments` + the PATCH
      // kabotaż rule (`APPROVED_DOCUMENTS_SELECT`).
      attachments: APPROVED_DOCUMENTS_SELECT,
    } as const;
  }

  private flatten(row: {
    id: string;
    userId: string;
    company: string | null;
    // `nip` is NOT NULL since carrier_nip_vat_required (20260508). The wider
    // type surfaced by the soft-delete extension is normalised below to the
    // non-null shape the rest of the service expects.
    // `vatId` is nullable again since carrier_vat_id_optional (20260515) —
    // we surface null straight through.
    nip: string | null;
    vatId: string | null;
    // Prisma's inferred type from `findFirst({include: ...})` post the soft-
    // delete extension surfaces scalar columns as `string | null`, even
    // though the schema marks them NOT NULL. We accept the wider shape
    // and fall back defensively — never observed in practice since the
    // phase3_blocks migration enforces non-null at the column level.
    contactPerson: string | null;
    phone: string | null;
    ordersEmail: string | null;
    accountEur: string | null;
    accountPln: string | null;
    paymentTerms: number | null;
    insuranceValue: { toNumber(): number } | number | null;
    numberOfVehicle: number | null;
    companyAddress: string | null;
    cabotageDe: boolean;
    registryKind: CarrierRegistryKind | null;
    // Optional so a narrower row / test double reads as «no foreign register».
    registryCountry?: string | null;
    registryDetails?: string | null;
    attachments?: Array<{
      category: CarrierAttachmentCategory;
      status: string;
      expiresAt: Date | null;
      createdAt: Date;
    }>;
    opiekunId: string | null;
    createdAt: Date;
    updatedAt: Date;
    deletedAt: Date | null;
    user: {
      id: string;
      login: string;
      email: string | null;
      name: string | null;
      active: boolean;
    };
    opiekun: { id: string; login: string; name: string | null } | null;
    _count: {
      vehicles: number;
      trailers: number;
      drivers: number;
    };
    // Optional: a row without them (a test double, a narrower include) reads
    // as «nothing pending».
    pendingFields?: string[] | null;
    vehicles?: Array<{ id: string }>;
    trailers?: Array<{ id: string }>;
    drivers?: Array<{ id: string }>;
  }): CarrierRow {
    return {
      id: row.id,
      userId: row.userId,
      login: row.user.login,
      email: row.user.email ?? '',
      name: row.user.name,
      company: row.company,
      active: row.user.active,
      nip: row.nip ?? '',
      vatId: row.vatId,
      contactPerson: row.contactPerson ?? '',
      phone: row.phone ?? '',
      ordersEmail: row.ordersEmail ?? '',
      accountEur: row.accountEur ?? '',
      accountPln: row.accountPln,
      paymentTerms: row.paymentTerms ?? 30,
      // NOT NULL Decimal(12,2) — surface as `number`. Fallback `?? 0` mirrors
      // the same defensive pattern used for NOT NULL Decimal columns in
      // claims.repository.ts; in practice the column never observes null.
      insuranceValue: decimalToNumber(row.insuranceValue) ?? 0,
      numberOfVehicle: row.numberOfVehicle,
      companyAddress: row.companyAddress ?? '',
      cabotageDe: row.cabotageDe,
      registryKind: row.registryKind,
      registryCountry: row.registryCountry ?? null,
      registryDetails: row.registryDetails ?? null,
      approvedDocuments: toApprovedDocuments(row.attachments),
      counts: {
        vehicles: row._count.vehicles,
        trailers: row._count.trailers,
        drivers: row._count.drivers,
      },
      pendingFields: row.pendingFields ?? [],
      pendingFleet: {
        vehicles: row.vehicles?.length ?? 0,
        trailers: row.trailers?.length ?? 0,
        drivers: row.drivers?.length ?? 0,
      },
      opiekunId: row.opiekunId ?? '',
      opiekun:
        row.opiekun ?? { id: row.opiekunId ?? '', login: '', name: null },
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      deletedAt: row.deletedAt,
    };
  }
}

/**
 * Maps the `APPROVED_DOCUMENTS_SELECT` rows. The include already narrows to
 * approved; the filter re-asserts it so the literal `status: 'approved'` type
 * holds. `undefined` (a test double, a narrower include) reads as none.
 */
function toApprovedDocuments(
  attachments:
    | ReadonlyArray<{
        category: CarrierAttachmentCategory;
        status: string;
        expiresAt: Date | null;
        createdAt: Date;
      }>
    | undefined,
): CarrierApprovedDocument[] {
  return (attachments ?? [])
    .filter((a) => a.status === 'approved')
    .map((a) => ({
      category: a.category,
      status: 'approved' as const,
      expiresAt: a.expiresAt,
      createdAt: a.createdAt,
    }));
}

const OPEN_DELEGATION_STATUS_SET: ReadonlySet<string> = new Set(CARRIER_OPEN_DELEGATION_STATUSES);
const OPEN_CLAIM_STATUS_SET: ReadonlySet<string> = new Set(CARRIER_OPEN_CLAIM_STATUSES);

/** Narrows a Prisma status to the open subset (the `where` already filters — this types it). */
function isOpenDelegationStatus(
  status: string,
): status is (typeof CARRIER_OPEN_DELEGATION_STATUSES)[number] {
  return OPEN_DELEGATION_STATUS_SET.has(status);
}

/** See {@link isOpenDelegationStatus}. */
function isOpenClaimStatus(status: string): status is (typeof CARRIER_OPEN_CLAIM_STATUSES)[number] {
  return OPEN_CLAIM_STATUS_SET.has(status);
}

/** `metadata.reason` of an audit row when it is a non-empty string, else `null`. */
function reasonOf(metadata: Prisma.JsonValue | null): string | null {
  if (metadata === null || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
  const reason = (metadata as Record<string, unknown>).reason;
  return typeof reason === 'string' && reason.length > 0 ? reason : null;
}

function decimalToNumber(
  v: { toNumber(): number } | number | null | undefined,
): number | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return v;
  if (typeof (v as { toNumber?: () => number }).toNumber === 'function') {
    return (v as { toNumber(): number }).toNumber();
  }
  return null;
}
