'use client';

// The ONE upload footer of every document type Sheet (docs/14 B.5b, docs/30
// §3 decision B) — company and fleet, for everybody holding
// `carrier_documents.add`:
//
//   hint (`sheet.uploadHint` / `sheet.uploadHintAddOnly`)
//   [entity picker]            ← fleet types only: the carrier's ACTIVE
//                                vehicles / trailers / drivers (overview `fleet`);
//                                a <SearchSelect> since docs/41 stage 5a —
//                                shared by the staff carrier card and the
//                                carrier's own «Dokumenty» tab
//   <FileWithExpiry>            ← the type's expiry rule (CEIDG / KRS, umowa
//                                GPS / porozumienie since 2026-11-12, certyfikat
//                                XL since 2026-11-23: file only)
//                     [Prześlij]
//
// Company → `POST /carriers/:id/attachments`; fleet →
// `POST /carriers/:id/{vehicles|trailers|drivers}/:entityId/attachments`. The
// SERVER decides the status — the toast follows the response (`pending` for a
// carrier, `approved` for staff). Success resets file + date and keeps the
// picked entity (several files of one tractor in a row); an error keeps
// everything. The Sheet unmounts its content on close and the parent keys this
// footer by type, so switching type or closing resets all three fields.

import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import type { CarrierDocFleetRefs, DocumentStatus } from '@magguarantee/shared';

import { FormField } from '@/components/forms/Form';
import { FileWithExpiry } from '@/components/forms/FileWithExpiry';
import {
  pickNewFiles,
  slotExpiryIssue,
  slotExpiryPart,
} from '@/components/forms/fileWithExpiryState';
import { Button } from '@/components/ui/Button';
import type { FileUploadItem, FileUploadLabels } from '@/components/ui/FileUpload';
import { SearchSelect } from '@/components/ui/SearchSelect';
import { SheetFooter } from '@/components/ui/Sheet';
import { VehicleLabel } from '@/components/vehicles/VehicleLabel';
import {
  documentExpiryProblem,
  isRegistryKindMismatch,
} from '@/lib/documents/documentProblems';
import { useUploadCarrierFleetAttachment } from '@/lib/hooks/useCarrierDocuments';
import {
  CARRIER_DOCUMENTS_OVERVIEW_KEY,
  useUploadCarrierAttachment,
} from '@/lib/hooks/useCarriers';

import { uploadToastKey, type CarrierDocumentsUi } from './carrierDocumentsAccess';
import { fleetEntityOptions, type DocumentType } from './carrierDocumentsModel';

/** PDF only for the trailer XL certificate (as in the trailer form). */
const PDF_ACCEPT = ['application/pdf'] as const;

const ENTITY_LABEL_KEY = {
  vehicle: 'columns.entityVehicle',
  trailer: 'columns.entityTrailer',
  driver: 'columns.entityDriver',
} as const;
const PICK_KEY = {
  vehicle: 'upload.pickVehicle',
  trailer: 'upload.pickTrailer',
  driver: 'upload.pickDriver',
} as const;
const NONE_KEY = {
  vehicle: 'upload.noVehicles',
  trailer: 'upload.noTrailers',
  driver: 'upload.noDrivers',
} as const;

interface Props {
  type: DocumentType;
  title: string;
  carrierId: string;
  fleet: CarrierDocFleetRefs;
  ui: CarrierDocumentsUi;
  fileLabels: FileUploadLabels;
}

export function DocumentUploadFooter({ type, title, carrierId, fleet, ui, fileLabels }: Props) {
  const t = useTranslations('opieka.documents');
  const tCommon = useTranslations('common');
  const tExpiry = useTranslations('fileUpload.expiry');
  const tSearch = useTranslations('searchSelect');
  const qc = useQueryClient();

  const [files, setFiles] = useState<FileUploadItem[]>([]);
  const [expiresAt, setExpiresAt] = useState('');
  const [entityId, setEntityId] = useState('');
  const [expiryError, setExpiryError] = useState<string | undefined>(undefined);

  const isFleet = type.ref.entityKind !== 'company';
  // Memoized: the picker caches the search texts by the array's identity.
  const options = useMemo(
    () =>
      fleetEntityOptions(fleet, type.entityKind, (v) => (
        <VehicleLabel layout="inline" plateNumber={v.plateNumber} sideNumber={v.sideNumber} />
      )),
    [fleet, type.entityKind],
  );
  // A picked entity that left the active fleet (deactivated meanwhile) no longer counts.
  const pickedEntity = options.some((o) => o.value === entityId) ? entityId : '';

  const onSuccess = (created: { status: DocumentStatus }) => {
    toast.success(t(uploadToastKey(created.status)));
    setFiles([]);
    setExpiresAt('');
    setExpiryError(undefined);
  };
  const onError = (err: unknown) => {
    if (isRegistryKindMismatch(err)) {
      // The card was of a kind the carrier no longer has — refresh the catalog.
      toast.error(t('registryMismatchToast'));
      void qc.invalidateQueries({ queryKey: [...CARRIER_DOCUMENTS_OVERVIEW_KEY, carrierId] });
      return;
    }
    const expiry = documentExpiryProblem(err);
    if (expiry) {
      setExpiryError(
        expiry.code === 'DOCUMENT_EXPIRY_REQUIRED' ? tExpiry('required') : tExpiry('pickFileFirst'),
      );
      return;
    }
    toast.error(tCommon('errorGeneric'));
  };

  const companyM = useUploadCarrierAttachment({ onSuccess, onError });
  const fleetM = useUploadCarrierFleetAttachment({ onSuccess, onError });
  const pending = companyM.isPending || fleetM.isPending;

  const file = pickNewFiles(files)[0] ?? null;
  const dateMissing = slotExpiryIssue({ rule: type.rule, files, expiresAt }) !== null;
  const canSubmit = file !== null && (!isFleet || pickedEntity !== '') && !dateMissing && !pending;

  const onUpload = () => {
    if (!file || !canSubmit) return;
    const date = slotExpiryPart({ rule: type.rule, files, expiresAt }) ?? null;
    const ref = type.ref;
    switch (ref.entityKind) {
      case 'company':
        companyM.mutate({ carrierId, category: ref.category, file, expiresAt: date });
        return;
      case 'vehicle':
        // No date: umowa GPS / porozumienie have none (rule `none`, 2026-11-12).
        fleetM.mutate({
          carrierId,
          target: { kind: 'vehicle', entityId: pickedEntity, category: ref.category },
          file,
        });
        return;
      case 'trailer':
        // No date: certyfikat XL has none (rule `none`, 2026-11-23).
        fleetM.mutate({
          carrierId,
          target: { kind: 'trailer', entityId: pickedEntity, category: ref.category },
          file,
        });
        return;
      case 'driver':
        fleetM.mutate({
          carrierId,
          target: { kind: 'driver', entityId: pickedEntity, category: ref.category },
          file,
          expiresAt: date,
        });
        return;
    }
  };

  const selectId = `doc-upload-entity-${type.key.replace(':', '-')}`;

  return (
    <SheetFooter className="flex-col items-stretch gap-3">
      <p className="text-xs text-text-sub">{t(ui.uploadHintKey)}</p>
      {type.ref.entityKind !== 'company' && (
        <FormField
          label={t(ENTITY_LABEL_KEY[type.ref.entityKind])}
          required
          htmlFor={selectId}
        >
          {/* No entity — the trigger itself says so and stays disabled (§26.3). */}
          <SearchSelect
            id={selectId}
            value={pickedEntity}
            disabled={options.length === 0 || pending}
            onChange={setEntityId}
            options={options}
            placeholder={t(
              options.length === 0
                ? NONE_KEY[type.ref.entityKind]
                : PICK_KEY[type.ref.entityKind],
            )}
            searchPlaceholder={
              type.ref.entityKind === 'driver' ? undefined : tSearch('vehicleSearch')
            }
            emptyText={t(NONE_KEY[type.ref.entityKind])}
          />
        </FormField>
      )}
      <FileWithExpiry
        id={`doc-upload-${type.key.replace(':', '-')}`}
        fileLabel={title}
        fileRequired
        rule={type.rule}
        files={files}
        onFilesChange={(items) => {
          setFiles(items);
          setExpiryError(undefined);
        }}
        fileLabels={fileLabels}
        accept={type.ref.entityKind === 'trailer' ? PDF_ACCEPT : undefined}
        expiresAt={expiresAt}
        onExpiresAtChange={(v) => {
          setExpiresAt(v);
          setExpiryError(undefined);
        }}
        expiryError={expiryError}
        disabled={pending}
      />
      <Button
        type="button"
        size="sm"
        className="self-end max-sm:w-full"
        disabled={!canSubmit}
        onClick={onUpload}
      >
        {pending ? tCommon('saving') : t('uploadButton')}
      </Button>
    </SheetFooter>
  );
}
