// `/employee/document-verification` — «Weryfikacja dokumentów» (docs/14 §19.4,
// docs/30 §3 row 11): the queue of files carriers uploaded, waiting for a
// decision, across ALL carriers. Thin server shell: gates the route by its nav
// entry's permission, then renders the client view (same directory).
//
// `carrier_documents.verify` — pracownik + admin by role, never granted per
// user (not in `GRANTABLE_EXTRA`), so the edge twin
// `PATH_PERMISSIONS['/employee/document-verification']` in `lib/roles.ts` can
// exist (docs/25 R3) and bounces the opiekun before he gets here. This check is
// the server layer and also stops a pracownik whose right was revoked per user
// (docs/25 B6). Denied → the role's landing (C.1), like `/employee/claims`.

import { requirePermission } from '@/lib/auth/server';

import DocumentVerificationView from './DocumentVerificationView';

export const dynamic = 'force-dynamic';

export default async function EmployeeDocumentVerificationPage() {
  await requirePermission('carrier_documents.verify', { onDenied: 'landing' });
  return <DocumentVerificationView />;
}
