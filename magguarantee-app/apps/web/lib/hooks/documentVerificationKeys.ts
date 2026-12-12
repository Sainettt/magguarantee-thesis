// Query keys of the document verification queue (docs/14 §19.4, docs/13
// «Document verification»). Kept in their own dependency-free module so the
// «Dokumenty» tab mutations (`useCarrierDocuments`, `useCarriers`,
// `invalidateDocumentViews`) can refresh the queue and the nav pill without an
// import cycle with `useDocumentVerification`.
//
//   ['document-verification']            — the namespace (invalidate = both)
//   ['document-verification', 'queue']   — GET /document-verification (no filters)
//   ['document-verification', 'count']   — GET /document-verification/count (nav pill)

export const DOCUMENT_VERIFICATION_KEY = ['document-verification'] as const;

export const DOCUMENT_VERIFICATION_QUEUE_KEY = [
  ...DOCUMENT_VERIFICATION_KEY,
  'queue',
] as const;

export const DOCUMENT_VERIFICATION_COUNT_KEY = [
  ...DOCUMENT_VERIFICATION_KEY,
  'count',
] as const;

/** `mutationKey` of approve AND reject — `useMutationState` reads the rows in flight. */
export const DOCUMENT_VERIFICATION_DECIDE_KEY = [
  ...DOCUMENT_VERIFICATION_KEY,
  'decide',
] as const;
