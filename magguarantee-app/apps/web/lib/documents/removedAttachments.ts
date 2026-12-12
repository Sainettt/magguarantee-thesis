// `removeAttachmentIds` of `PATCH /vehicles|trailers|drivers/:id` — the stored
// files the form's slots no longer hold (docs/14 §13.2.6, docs/13).
//
// Since the customer decision of 2026-11-04 removing a stored fleet file needs
// `carrier_documents.delete` — a role right of admin and (again, since the
// 2026-11-12 decision) opiekun, scoped by the api to his own carriers; never
// granted per user, revocable per user. The api answers 403
// `ATTACHMENT_REMOVE_FORBIDDEN` to any non-empty list from a caller without it. The forms already keep stored files for such a viewer
// (`<FileUpload keepExisting>`: no «×», a new pick is added next to them), and
// this is the safety net on top: without the right the list is ALWAYS empty,
// so the field is never sent at all.

import type { FileUploadItem } from '@/components/ui/FileUpload';

/**
 * The ids of `original` (the entity's stored attachments) that none of the
 * `slots` holds any more as an `existing` item — or `[]` for a viewer without
 * `carrier_documents.delete` (`canRemoveExisting`).
 */
export function collectRemovedIds(
  original: readonly { id: string }[],
  slots: readonly (readonly FileUploadItem[])[],
  canRemoveExisting: boolean,
): string[] {
  if (!canRemoveExisting) return [];
  const stillPresent = new Set<string>();
  for (const items of slots) {
    for (const item of items) {
      if (item.kind === 'existing') stillPresent.add(item.id);
    }
  }
  return original.map((a) => a.id).filter((id) => !stillPresent.has(id));
}
