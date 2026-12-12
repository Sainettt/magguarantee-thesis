import { BadRequestException } from '@nestjs/common';

/**
 * Coercion of the carrier form's `multipart/form-data` text fields into the
 * typed shape `CreateCarrierSchema` / `UpdateCarrierSchema` expect (docs/30
 * §5). Mirrors `vehicles/multipart-coerce.ts`.
 *
 * ── Encoding contract for web (mirror exactly) ───────────
 *  - booleans → the literal strings `'true'` / `'false'` (`active`, `cabotageDe`)
 *  - numbers  → numeric strings (`paymentTerms`, `insuranceValue`,
 *               `numberOfVehicle`)
 *  - strings  → as-is (`registryKind` = `'ceidg'` / `'krs'` / `'foreign'`,
 *               `registryCountry` = `'DE'`, `registryDetails` as typed, dates
 *               `YYYY-MM-DD`, everything else)
 *  - omitted  → omit the part entirely (an empty part is treated as omitted)
 *
 * The same routes still accept a plain JSON body (no files): typed values pass
 * through unchanged, and an explicit JSON `null` is KEPT (a PATCH may clear a
 * nullable column, e.g. `numberOfVehicle: null`) — multipart has no null.
 */

const BOOLEAN_FIELDS: readonly string[] = ['active', 'cabotageDe'];

const NUMBER_FIELDS: readonly string[] = [
  'paymentTerms',
  'insuranceValue',
  'numberOfVehicle',
];

/**
 * Normalises a raw carrier body (multipart text parts or JSON) for Zod.
 * Throws 400 on a malformed boolean / number — a client encoding error.
 */
export function coerceCarrierMultipartBody(
  raw: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined || value === '') continue;
    if (value === null) {
      out[key] = null;
    } else if (BOOLEAN_FIELDS.includes(key)) {
      out[key] = parseBoolean(key, value);
    } else if (NUMBER_FIELDS.includes(key)) {
      out[key] = parseNumber(key, value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

function parseBoolean(field: string, value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new BadRequestException(
    `Pole '${field}' musi być wartością logiczną ('true' lub 'false')`,
  );
}

function parseNumber(field: string, value: unknown): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  throw new BadRequestException(`Pole '${field}' musi być liczbą`);
}
