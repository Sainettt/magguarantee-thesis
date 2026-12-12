// The read models every document mutation of a carrier's fleet touches
// (docs/30 §3 rows 1, 4): the «Dokumenty» tab aggregate
// (`GET /carriers/:id/documents/overview`, which also carries the carrier's
// ACTIVE fleet for the upload footer), «Alerty» (`GET /alerts`, effective
// approved files of active entities) and the verification queue + its nav pill
// (`GET /document-verification[/count]` — a deleted vehicle / trailer / driver
// takes its pending files out of the queue). A vehicle / trailer / driver
// create, edit, (de)activation or delete changes them, so their mutations call
// this next to their own list invalidations. Every carrier's overview is
// invalidated (the mutation does not know which carrier's tab is cached).

import type { QueryClient } from '@tanstack/react-query';

import { DOCUMENT_VERIFICATION_KEY } from '@/lib/hooks/documentVerificationKeys';
import { ALERTS_KEY } from '@/lib/hooks/useAlerts';
import { CARRIER_DOCUMENTS_OVERVIEW_KEY } from '@/lib/hooks/useCarriers';

export function invalidateDocumentViews(qc: QueryClient): void {
  void qc.invalidateQueries({ queryKey: CARRIER_DOCUMENTS_OVERVIEW_KEY });
  void qc.invalidateQueries({ queryKey: ALERTS_KEY });
  void qc.invalidateQueries({ queryKey: DOCUMENT_VERIFICATION_KEY });
}
