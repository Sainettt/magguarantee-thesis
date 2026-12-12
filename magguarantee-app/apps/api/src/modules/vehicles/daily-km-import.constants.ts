import { memoryStorage } from 'multer';

import { FRAME_IMPORT_MAX_BYTES, type AuditTargetType } from '@magguarantee/shared';

/**
 * The ONE audit row of an import (docs/34 decision 22). targetKey = the report
 * day `YYYY-MM-DD` — also how the next preview finds «already imported».
 */
export const DAILY_KM_IMPORT_AUDIT = {
  action: 'vehicle.importDailyKm',
  targetType: 'VehicleDailyKm' satisfies AuditTargetType,
} as const;

/**
 * Prefix of the per-day Postgres advisory lock (`pg_advisory_xact_lock(
 * hashtext(prefix || date))`): two imports of the same day run one after the
 * other, the second re-reads what the first wrote.
 */
export const DAILY_KM_IMPORT_LOCK_PREFIX = 'magguarantee:daily-km-import:';

/**
 * Timeout of the import's audited interactive transaction (Prisma default:
 * 5 s). The transaction is opened by the global `AuditInterceptor` BEFORE the
 * route's `FileInterceptor` reads the multipart body, so it spans the upload
 * (≤ 2 MB), the parse, a possible wait on the day lock and ~10 statements
 * (all batched — ~200 rows are a handful of milliseconds of SQL).
 */
export const DAILY_KM_IMPORT_TX_TIMEOUT_MS = 30_000;

/**
 * Multer options of both import routes, modelled on
 * `SINGLE_FILE_MULTIPART_OPTIONS`: bytes in memory (the file is parsed, never
 * stored — decision 12), one file of at most FRAME_IMPORT_MAX_BYTES (more →
 * 413), a few small text parts (`overwriteVehicleIds` — up to
 * FRAME_IMPORT_MAX_OVERWRITES uuids as JSON ≈ 80 KB).
 */
export const FRAME_IMPORT_MULTIPART_OPTIONS = {
  storage: memoryStorage(),
  limits: { fileSize: FRAME_IMPORT_MAX_BYTES, files: 1, fields: 4, fieldSize: 128 * 1024 },
};

/** Longest uploaded file name kept in the audit metadata. */
export const DAILY_KM_IMPORT_FILE_NAME_MAX = 200;
