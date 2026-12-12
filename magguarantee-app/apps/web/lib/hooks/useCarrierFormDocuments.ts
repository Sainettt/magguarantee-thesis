'use client';

// State of the «Dokumenty wymagane» section of <CarrierFormDialog> (docs/14
// §19.2, §19.18): the three file slots (OCP, CEIDG / KRS / foreign register,
// kabotaż DE), their errors,
// and the edit-mode «Aktualne» data. The scalar parts (`registryKind`,
// `cabotageDe`, the two dates) live in the RHF form; files cannot (they are
// not JSON — `useFormDraft` would choke), so they live here, like the file
// buckets of the fleet forms. The rules themselves are pure:
// `lib/carriers/carrierFormDocuments.ts`.
//
// `fillMode` (create while «Tryb uzupełniania danych» is on, docs/14
// §19.12.3, D12): no slot is required; a picked file still needs its date. The
// flag is read LIVE — the mode turning off mid-form makes the slots required
// again on the next check.

import { useTranslations } from 'next-intl';
import { useCallback, useMemo, useState } from 'react';
import type { UseFormReturn } from 'react-hook-form';
import type {
  CarrierAttachmentDto,
  CarrierDto,
  CarrierRegistryKind,
} from '@magguarantee/shared';

import type { FileUploadItem } from '@/components/ui/FileUpload';
import {
  hasNewFile,
  pickNewFiles,
  slotExpiryIssue,
  slotExpiryPart,
} from '@/components/forms/fileWithExpiryState';
import type { CarrierFormFiles } from '@/lib/api/carriers';
import type { CarrierFormValues } from '@/lib/carriers/carrierForm';
import { registryDetailsFormIssues } from '@/lib/carriers/carrierForm';
import {
  carrierSlotRule,
  hasApprovedFileOf,
  missingCarrierDocSlots,
  registryChangeWarningKinds,
  registryForeignDataWarning,
  registryKindChanged,
  requiredCarrierDocSlots,
  slotOfExpiryField,
  slotsOfMissingCategories,
  type CarrierDocSlot,
  type CarrierDocsBefore,
  type CarrierDocsState,
} from '@/lib/carriers/carrierFormDocuments';
import {
  carrierDocumentRequiredProblem,
  documentExpiryProblem,
  isRegistryKindMismatch,
  problemDetail,
  registryDetailsProblem,
} from '@/lib/documents/documentProblems';
import { useCan } from '@/lib/hooks/useCan';
import { useCarrierAttachments } from '@/lib/hooks/useCarriers';

type DatedSlot = 'insurance' | 'cabotage';

const DATE_FIELD: Record<DatedSlot, 'insuranceExpiresAt' | 'cabotageDeExpiresAt'> = {
  insurance: 'insuranceExpiresAt',
  cabotage: 'cabotageDeExpiresAt',
};

const EMPTY_FILES: Record<CarrierDocSlot, FileUploadItem[]> = {
  insurance: [],
  registry: [],
  cabotage: [],
};

export interface CarrierFormDocuments {
  isEdit: boolean;
  /** Company files of the carrier (edit, with `carrier_documents.read`); `null` = unknown. */
  docs: CarrierAttachmentDto[] | null;
  before: CarrierDocsBefore | null;
  registryKind: CarrierRegistryKind | '';
  cabotageDe: boolean;
  files: Record<CarrierDocSlot, FileUploadItem[]>;
  setSlotFiles: (slot: CarrierDocSlot, items: FileUploadItem[]) => void;
  /** The `*` of each file slot right now. */
  required: Record<CarrierDocSlot, boolean>;
  fileErrors: Partial<Record<CarrierDocSlot, string>>;
  dateErrors: Partial<Record<DatedSlot, string>>;
  clearDateError: (slot: DatedSlot) => void;
  /** Cross-field line for the footer («Zmieniono rejestr — dołącz odpis z KRS.»). */
  summary: string | null;
  /** The other kinds whose files the save removes — the soft warning (§19.18.2 D5); `[]` = none. */
  registryWarningKinds: CarrierRegistryKind[];
  /** Leaving «Zagraniczny» clears the register country and line — the second warning line. */
  registryWarningForeignData: boolean;
  /** Clears files and errors (dialog open, «Wyczyść», successful create). */
  reset: () => void;
  /**
   * Drops the «file missing» errors and the footer line, files kept — the
   * data-fill mode came on while the form was open (§19.12.5).
   */
  clearFileErrors: () => void;
  /** Submit-time check of the slots; shows the errors, `true` when all is fine. */
  validate: () => boolean;
  /** The file parts + their date parts for the request. */
  payload: () => { files: CarrierFormFiles; dates: Partial<Record<(typeof DATE_FIELD)[DatedSlot], string>> };
  /** Puts a document 422 of the api onto the slots; `true` when it was one. */
  applyServerError: (err: unknown) => boolean;
}

export function useCarrierFormDocuments({
  form,
  carrier,
  open,
  fillMode = false,
}: {
  form: UseFormReturn<CarrierFormValues>;
  carrier: CarrierDto | null;
  open: boolean;
  /** Create in the data-fill mode — no file is required (§19.12.3). */
  fillMode?: boolean;
}): CarrierFormDocuments {
  const t = useTranslations('carriers.documents');
  const tExpiry = useTranslations('fileUpload.expiry');
  const isEdit = carrier !== null;

  // «Aktualne» and the kabotaż rule read the company files (any status). Only
  // with the right to read them — a revoked `.read` just hides «Aktualne».
  const canReadDocs = useCan('carrier_documents.read');
  const docsQ = useCarrierAttachments(open && isEdit && canReadDocs ? carrier.id : null);
  const docs = isEdit && canReadDocs ? (docsQ.data ?? null) : null;

  const [files, setFiles] = useState(EMPTY_FILES);
  const [fileErrors, setFileErrors] = useState<Partial<Record<CarrierDocSlot, string>>>({});
  const [dateErrors, setDateErrors] = useState<Partial<Record<DatedSlot, string>>>({});
  const [summary, setSummary] = useState<string | null>(null);

  const registryKind = form.watch('registryKind') ?? '';
  const cabotageDe = form.watch('cabotageDe') === true;

  const before = useMemo<CarrierDocsBefore | null>(
    () =>
      carrier
        ? {
            registryKind: carrier.registryKind,
            cabotageDe: carrier.cabotageDe,
            hasApprovedCabotage: docs ? hasApprovedFileOf(docs, 'cabotage_de_insurance') : null,
          }
        : null,
    [carrier, docs],
  );

  const state: CarrierDocsState = {
    registryKind,
    cabotageDe,
    newFile: {
      insurance: hasNewFile(files.insurance),
      registry: hasNewFile(files.registry),
      cabotage: hasNewFile(files.cabotage),
    },
  };
  const required = requiredCarrierDocSlots(state, before, fillMode);
  const registryWarningKinds = registryChangeWarningKinds(state, before, docs);
  const registryWarningForeignData = registryForeignDataWarning(state, before);

  // `{kind}` of the registry texts is the kind CODE — an ICU `select` picks
  // the phrase (§19.18.7 D6); the slot exists only once a kind is chosen.
  const requiredMessage = useCallback(
    (slot: CarrierDocSlot) =>
      slot === 'insurance'
        ? t('required.insurance')
        : slot === 'cabotage'
          ? t('required.cabotage')
          : t('required.registry', { kind: form.getValues('registryKind') || 'other' }),
    [t, form],
  );

  const setSlotFiles = useCallback((slot: CarrierDocSlot, items: FileUploadItem[]) => {
    setFiles((prev) => ({ ...prev, [slot]: items }));
    setFileErrors((prev) => ({ ...prev, [slot]: undefined }));
    if (slot !== 'registry') setDateErrors((prev) => ({ ...prev, [slot]: undefined }));
    setSummary(null);
  }, []);

  const clearDateError = useCallback((slot: DatedSlot) => {
    setDateErrors((prev) => ({ ...prev, [slot]: undefined }));
  }, []);

  const reset = useCallback(() => {
    setFiles(EMPTY_FILES);
    setFileErrors({});
    setDateErrors({});
    setSummary(null);
  }, []);

  const clearFileErrors = useCallback(() => {
    setFileErrors({});
    setSummary(null);
  }, []);

  const dateOf = useCallback(
    (slot: DatedSlot) => form.getValues(DATE_FIELD[slot]) ?? '',
    [form],
  );

  const validate = useCallback((): boolean => {
    const values = form.getValues();
    const live: CarrierDocsState = {
      registryKind: values.registryKind ?? '',
      cabotageDe: values.cabotageDe === true,
      newFile: {
        insurance: hasNewFile(files.insurance),
        registry: hasNewFile(files.registry),
        cabotage: hasNewFile(files.cabotage),
      },
    };
    const missing = missingCarrierDocSlots(live, before, fillMode);
    const nextFileErrors: Partial<Record<CarrierDocSlot, string>> = {};
    for (const slot of missing) nextFileErrors[slot] = requiredMessage(slot);

    const nextDateErrors: Partial<Record<DatedSlot, string>> = {};
    for (const slot of ['insurance', 'cabotage'] as const) {
      if (slot === 'cabotage' && !live.cabotageDe) continue;
      const issue = slotExpiryIssue({
        rule: carrierSlotRule(slot),
        files: files[slot],
        expiresAt: dateOf(slot),
      });
      if (issue) nextDateErrors[slot] = tExpiry('required');
    }

    setFileErrors(nextFileErrors);
    setDateErrors(nextDateErrors);
    setSummary(
      before && missing.includes('registry') && registryKindChanged(live, before)
        ? t('registryChangedNeedsFile', { kind: live.registryKind || 'other' })
        : null,
    );
    return missing.length === 0 && Object.keys(nextDateErrors).length === 0;
  }, [form, files, before, fillMode, requiredMessage, dateOf, tExpiry, t]);

  const payload = useCallback(() => {
    const values = form.getValues();
    const out: CarrierFormFiles = {};
    const dates: Partial<Record<(typeof DATE_FIELD)[DatedSlot], string>> = {};
    const insurance = pickNewFiles(files.insurance)[0];
    if (insurance) {
      out.insurance = insurance;
      const date = slotExpiryPart({ rule: carrierSlotRule('insurance'), files: files.insurance, expiresAt: dateOf('insurance') });
      if (date) dates.insuranceExpiresAt = date;
    }
    const registry = (values.registryKind ?? '') !== '' ? pickNewFiles(files.registry)[0] : undefined;
    if (registry) out.registry = registry;
    // An unticked «Kabotaż DE» hides its slot — a file staged there is not sent.
    const cabotage = values.cabotageDe === true ? pickNewFiles(files.cabotage)[0] : undefined;
    if (cabotage) {
      out.cabotageDeInsurance = cabotage;
      const date = slotExpiryPart({ rule: carrierSlotRule('cabotage'), files: files.cabotage, expiresAt: dateOf('cabotage') });
      if (date) dates.cabotageDeExpiresAt = date;
    }
    return { files: out, dates };
  }, [form, files, dateOf]);

  const applyServerError = useCallback(
    (err: unknown): boolean => {
      const missingCategories = carrierDocumentRequiredProblem(err);
      if (missingCategories) {
        const slots = slotsOfMissingCategories(missingCategories);
        const next: Partial<Record<CarrierDocSlot, string>> = {};
        for (const slot of slots) next[slot] = requiredMessage(slot);
        setFileErrors(next);
        setSummary(slots.map(requiredMessage).join(' · ') || null);
        return true;
      }
      const expiry = documentExpiryProblem(err);
      if (expiry) {
        const slot = slotOfExpiryField(expiry.field);
        const message =
          expiry.code === 'DOCUMENT_EXPIRY_REQUIRED' ? tExpiry('required') : tExpiry('pickFileFirst');
        if (slot) setDateErrors({ [slot]: message });
        setSummary(message);
        return true;
      }
      if (isRegistryKindMismatch(err)) {
        const message = t('registryKindMismatch');
        setFileErrors({ registry: message });
        setSummary(message);
        return true;
      }
      // §19.18.2 — the foreign register. REQUIRED lands on the fields that are
      // empty here (focus on the first); both filled here → the api's detail
      // verbatim in the footer. NOT_ALLOWED is a desync, never the user's
      // input (D7) — the footer line.
      const details = registryDetailsProblem(err);
      if (details === 'required') {
        const issues = registryDetailsFormIssues(form.getValues());
        const empty = (['registryCountry', 'registryDetails'] as const).filter(
          (field) => issues[field] === 'required',
        );
        empty.forEach((field, i) =>
          form.setError(field, { type: 'server' }, { shouldFocus: i === 0 }),
        );
        setSummary(empty.length === 0 ? (problemDetail(err) ?? t('registryDetailsRequired')) : null);
        return true;
      }
      if (details === 'notAllowed') {
        setSummary(t('registryDetailsNotAllowed'));
        return true;
      }
      return false;
    },
    [requiredMessage, tExpiry, t, form],
  );

  return {
    isEdit,
    docs,
    before,
    registryKind,
    cabotageDe,
    files,
    setSlotFiles,
    required,
    fileErrors,
    dateErrors,
    clearDateError,
    summary,
    registryWarningKinds,
    registryWarningForeignData,
    reset,
    clearFileErrors,
    validate,
    payload,
    applyServerError,
  };
}
