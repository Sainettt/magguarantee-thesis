// docs/31 §3 п. 27 / docs/14 §20.10 (2026-11-04) — `/employee/settings`, the
// admin «Ustawienia» (the system-wide Kontrola thresholds). The `(admin)`
// route-group layout gates the segment; this page re-checks its own permission
// — `limits.manage`, the right of «Limity» next to which it sits in the nav —
// (docs/25 §3 B4, UWAGI #17) and is otherwise a thin shell around the client
// view. The edge twin is `PATH_PERMISSIONS['/employee/settings']`.

import { requirePermission } from '@/lib/auth/server';

import SettingsView from './SettingsView';

export const dynamic = 'force-dynamic';

export default async function SettingsPage() {
  await requirePermission('limits.manage', { onDenied: 'forbidden' });
  return <SettingsView />;
}
