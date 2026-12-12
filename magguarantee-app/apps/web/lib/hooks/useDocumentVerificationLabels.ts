'use client';

// Localised labels of one queue item (docs/14 §19.4 C.5–C.7), shared by
// <DocumentVerificationView> (cells, aria-labels, approve toast) and
// <RejectDocumentDialog> (description, reject toast). The keys come from the
// pure model (`lib/documents/verificationQueue.ts`); the type labels are the
// stage-6 dictionary `opieka.documents.category.*` / `type.*`.

import { useTranslations } from 'next-intl';
import { useMemo } from 'react';
import type { DocumentVerificationItem } from '@magguarantee/shared';

import {
  carrierCell,
  composeDocumentLabel,
  documentTypeLabelKey,
  entityLine,
} from '@/lib/documents/verificationQueue';

export interface DocumentVerificationLabels {
  /** «Umowa GPS» — line 1 of «Dokument». */
  type: (item: DocumentVerificationItem) => string;
  /** «Ciągnik WX 11113 · 117» / «Dokument firmowy» — line 2 of «Dokument». */
  entity: (item: DocumentVerificationItem) => string;
  /** «Umowa GPS (Ciągnik WX 11113 · 117)» — the `{document}` of aria-labels, toasts, dialog. */
  document: (item: DocumentVerificationItem) => string;
  /** `name ?? login` — the `{carrier}`. */
  carrier: (item: DocumentVerificationItem) => string;
}

export function useDocumentVerificationLabels(): DocumentVerificationLabels {
  const t = useTranslations();
  return useMemo(() => {
    const type = (item: DocumentVerificationItem) => t(documentTypeLabelKey(item));
    const entity = (item: DocumentVerificationItem) => {
      const line = entityLine(item);
      return t(line.key, line.values);
    };
    return {
      type,
      entity,
      document: (item) => composeDocumentLabel(item, type(item), entity(item)),
      carrier: (item) => carrierCell(item.carrier).primary,
    };
  }, [t]);
}
