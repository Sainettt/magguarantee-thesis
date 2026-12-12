// docs/14 §19.5 — kabotaż left the vehicle (2026-10-29, docs/30 §3 row 6): it
// is a carrier flag + company document now. The vehicle surfaces must not
// keep a `cabotage*` field, bucket, multipart part or label (the acceptance
// check «grep cabotage in apps/web — only the carrier's»). Comments are
// stripped before the check, so a removal note may stay.

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const WEB_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

const VEHICLE_SOURCES = [
  'app/(employee)/employee/vehicles/VehicleFormDialog.tsx',
  'components/vehicles/VehicleDetailModal.tsx',
  'components/fleet/FleetVehicleDetailModal.tsx',
  'lib/api/vehicles.ts',
  'lib/hooks/useVehicles.ts',
];

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

type Messages = { [key: string]: string | Messages };

function keysOf(node: Messages, prefix = ''): string[] {
  return Object.entries(node).flatMap(([k, v]) =>
    typeof v === 'string' ? [`${prefix}${k}`] : keysOf(v, `${prefix}${k}.`),
  );
}

describe('vehicle kabotaż removal (§19.5)', () => {
  it.each(VEHICLE_SOURCES)('%s has no cabotage code', (file) => {
    const code = stripComments(readFileSync(resolve(WEB_ROOT, file), 'utf8'));
    expect(code).not.toMatch(/cabotage/i);
  });

  it.each(['pl', 'en'] as const)('%s has no vehicle / file-upload kabotaż keys', (locale) => {
    const messages = JSON.parse(
      readFileSync(resolve(WEB_ROOT, `messages/${locale}.json`), 'utf8'),
    ) as Messages;
    const vehicleKeys = keysOf(messages.vehicles as Messages);
    const uploadKeys = keysOf(messages.fileUpload as Messages);
    expect(vehicleKeys.filter((k) => /cabotage/i.test(k))).toEqual([]);
    expect(uploadKeys.filter((k) => /cabotage/i.test(k))).toEqual([]);
  });
});
