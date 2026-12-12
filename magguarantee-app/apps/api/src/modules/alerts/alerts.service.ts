import { ForbiddenException, Injectable } from '@nestjs/common';

import {
  AlertDocTypeSchema,
  DOCUMENT_ALERT_SEVERITY_ORDER,
  DOCUMENT_ALERT_THRESHOLDS,
  classifyDocumentAlert,
  daysToExpiry,
  effectiveDocument,
  isDatedDocumentCategory,
  startOfBusinessTodayUtc,
  type AlertCategory,
  type AlertDocType,
  type AlertGroup,
  type AlertItem,
  type AlertSeverity,
  type AlertTotals,
  type AlertsResponse,
  type DocumentKind,
} from '@magguarantee/shared';

import type { AuthUser } from '../auth/decorators/current-user.decorator';
import {
  AlertsRepository,
  type AlertFileRow,
  type AlertScope,
  type AlertSourceRow,
} from './alerts.repository';

/**
 * File-backed sources — one per attachment table. The docType of an alert is
 * `<kind>.<category>` (`AlertDocTypeSchema`), so a new dated category needs no
 * change here: only the rule table (`DOCUMENT_EXPIRY_RULE`) and the enum. A
 * category whose rule is `none` never alerts (SQL `category IN (…)` and the
 * `isDatedDocumentCategory` filter below) — since 2026-11-12 that covers both
 * vehicle documents (umowa GPS, porozumienie).
 */
interface FileSource {
  kind: DocumentKind;
  fetch: (
    repo: AlertsRepository,
    cutoff: Date,
    scope: AlertScope,
  ) => Promise<AlertFileRow[]>;
}

const FILE_SOURCES: readonly FileSource[] = [
  { kind: 'carrier', fetch: (repo, c, s) => repo.carrierFiles(c, s) },
  { kind: 'vehicle', fetch: (repo, c, s) => repo.vehicleFiles(c, s) },
  { kind: 'trailer', fetch: (repo, c, s) => repo.trailerFiles(c, s) },
  { kind: 'driver', fetch: (repo, c, s) => repo.driverFiles(c, s) },
];

/** Entity-field sources — the two dates that still live on the entity. */
interface FieldSource {
  docType: AlertDocType;
  kind: Extract<AlertCategory, 'vehicle' | 'driver'>;
  fetch: (
    repo: AlertsRepository,
    cutoff: Date,
    scope: AlertScope,
  ) => Promise<AlertSourceRow[]>;
}

const FIELD_SOURCES: readonly FieldSource[] = [
  {
    docType: 'vehicle_fuel_card',
    kind: 'vehicle',
    fetch: (repo, c, s) => repo.vehicleFuelCard(c, s),
  },
  {
    docType: 'driver_license',
    kind: 'driver',
    fetch: (repo, c, s) => repo.driverLicense(c, s),
  },
];

/** One expiring document before classification. */
interface AlertCandidate {
  docType: AlertDocType;
  kind: AlertCategory;
  entityId: string;
  entityLabel: string;
  /** Vehicle side number (docs/32); `null` for non-vehicle entities. */
  entitySideNumber: string | null;
  expiry: Date;
  carrierId: string;
  carrierName: string | null;
  attachmentId: string | null;
}

/** Category display order for the grouped response. */
const CATEGORY_ORDER: readonly AlertCategory[] = [
  'carrier',
  'vehicle',
  'trailer',
  'driver',
];

/**
 * Document-expiry alerts, computed LIVE per request against today
 * (Europe/Warsaw) — no persisted state here. The same thresholds
 * (`DOCUMENT_ALERT_THRESHOLDS`) drive the daily `document-expiry-alert` email
 * digest to carriers and opiekunowie (docs/16, docs/30 §3 rows 7, 9), which
 * keeps its own dedup columns on the attachment rows.
 *
 * Sources (docs/30 §3 rows 1, 3, 4, 12): the EFFECTIVE file — approved, live,
 * latest `expiresAt` — of every dated category (rule ≠ `none`) of the
 * attachment tables (carrier kabotaż DE only while `Carrier.cabotageDe`; no
 * vehicle document since 2026-11-12), plus `Vehicle.fuelCardExpiry` and
 * `Driver.licenseExpiry`. Pending / rejected / deleted files never alert.
 *
 * Role gating (mirrors the controller's `@RequirePermission('panel.opiekun')`,
 * held by admin + opiekun):
 *   - admin   → every active entity's documents (no scope);
 *   - opiekun → only carriers they supervise (`Carrier.opiekunId === user.sub`);
 *   - anyone else → 403.
 */
@Injectable()
export class AlertsService {
  constructor(private readonly repo: AlertsRepository) {}

  async list(user: AuthUser, now: Date = new Date()): Promise<AlertsResponse> {
    const scope = this._scopeFor(user);

    // Outer window: today (Warsaw, UTC-midnight anchor) + N days. Documents
    // due on/before this — or already expired — are candidates.
    const cutoff = new Date(
      startOfBusinessTodayUtc(now).getTime() +
        DOCUMENT_ALERT_THRESHOLDS.upcoming * MS_PER_DAY,
    );

    const [fromFiles, fromFields] = await Promise.all([
      Promise.all(
        FILE_SOURCES.map(async (s) =>
          this._fileCandidates(s.kind, await s.fetch(this.repo, cutoff, scope), cutoff),
        ),
      ),
      Promise.all(
        FIELD_SOURCES.map(async (s) =>
          (await s.fetch(this.repo, cutoff, scope)).map((row) =>
            fieldCandidate(s, row),
          ),
        ),
      ),
    ]);
    const items = [...fromFiles.flat(), ...fromFields.flat()]
      .map((c) => this._toItem(c, now))
      .filter((it): it is AlertItem => it !== null);

    return {
      meta: {
        warnDays: DOCUMENT_ALERT_THRESHOLDS.upcoming,
        totals: this._totals(items),
      },
      groups: this._group(items),
    };
  }

  // ── internals ────────────────────────────────────────────

  private _scopeFor(user: AuthUser): AlertScope {
    // scope: admin → every entity, opiekun → own carriers (Carrier.opiekunId),
    // anyone else 403 (docs/25 §0).
    if (user.role === 'admin') return {};
    if (user.role === 'opiekun') return { opiekunId: user.sub };
    throw new ForbiddenException(
      'Brak uprawnień do alertów o dokumentach',
    );
  }

  /**
   * The effective file per (entity, category) — `effectiveDocument` (the
   * approved, live file with the latest date) — kept only when ITS date is
   * within the window: an expired OCP next to a newer valid one is silent.
   * Rows of a category without a date rule (`none` — CEIDG / KRS, umowa GPS,
   * porozumienie) are dropped first, whatever their `expiresAt` holds: the
   * repository filters them in SQL too; this keeps the rule even for a stale
   * date on an old row.
   */
  private _fileCandidates(
    kind: DocumentKind,
    rows: AlertFileRow[],
    cutoff: Date,
  ): AlertCandidate[] {
    const groups = new Map<string, AlertFileRow[]>();
    for (const row of rows) {
      if (!isDatedDocumentCategory(kind, row.category)) continue;
      const key = `${row.entityId}:${row.category}`;
      const group = groups.get(key);
      if (group) group.push(row);
      else groups.set(key, [row]);
    }
    const out: AlertCandidate[] = [];
    for (const group of groups.values()) {
      const eff = effectiveDocument(group);
      if (!eff || eff.expiresAt.getTime() > cutoff.getTime()) continue;
      const docType = AlertDocTypeSchema.safeParse(`${kind}.${eff.category}`);
      // A category without an alert docType has no date rule — never here.
      if (!docType.success) continue;
      out.push({
        docType: docType.data,
        kind,
        entityId: eff.entityId,
        entityLabel: eff.entityLabel,
        entitySideNumber: eff.entitySideNumber,
        expiry: eff.expiresAt,
        carrierId: eff.carrierId,
        carrierName: eff.carrierName,
        attachmentId: eff.attachmentId,
      });
    }
    return out;
  }

  /**
   * Maps a candidate into an alert item, or `null` when the document is
   * outside the surfaced window (shouldn't happen given the cutoff filters,
   * but the classifier is the single authority on "is this an alert").
   */
  private _toItem(c: AlertCandidate, now: Date): AlertItem | null {
    const days = daysToExpiry(c.expiry, now);
    const severity = classifyDocumentAlert(days);
    if (!severity) return null;
    return {
      id: `${c.docType}:${c.entityId}`,
      docType: c.docType,
      category: c.kind,
      severity,
      daysToExpiry: days,
      expiryDate: isoDate(c.expiry),
      entityLabel: c.entityLabel,
      entitySideNumber: c.entitySideNumber,
      entityKind: c.kind,
      entityId: c.entityId,
      carrierId: c.carrierId,
      carrierName: c.carrierName,
      attachmentId: c.attachmentId,
    };
  }

  private _group(items: AlertItem[]): AlertGroup[] {
    return CATEGORY_ORDER.map((category) => {
      const groupItems = items
        .filter((it) => it.category === category)
        .sort(compareItems);
      return { category, total: groupItems.length, items: groupItems };
    }).filter((g) => g.total > 0);
  }

  private _totals(items: AlertItem[]): AlertTotals {
    const totals: AlertTotals = {
      expired: 0,
      critical: 0,
      warning: 0,
      upcoming: 0,
      total: items.length,
    };
    for (const it of items) totals[it.severity] += 1;
    return totals;
  }
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function fieldCandidate(s: FieldSource, row: AlertSourceRow): AlertCandidate {
  return {
    docType: s.docType,
    kind: s.kind,
    entityId: row.entityId,
    entityLabel: row.entityLabel,
    entitySideNumber: row.entitySideNumber,
    expiry: row.expiry,
    carrierId: row.carrierId,
    carrierName: row.carrierName,
    attachmentId: null,
  };
}

/** Sort key: most-urgent severity first, then soonest expiry, then label. */
function compareItems(a: AlertItem, b: AlertItem): number {
  const sev =
    DOCUMENT_ALERT_SEVERITY_ORDER[a.severity as AlertSeverity] -
    DOCUMENT_ALERT_SEVERITY_ORDER[b.severity as AlertSeverity];
  if (sev !== 0) return sev;
  if (a.daysToExpiry !== b.daysToExpiry) return a.daysToExpiry - b.daysToExpiry;
  return a.entityLabel.localeCompare(b.entityLabel);
}

/** Date-only ISO (`YYYY-MM-DD`) from a `@db.Date` UTC-midnight value. */
function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}
