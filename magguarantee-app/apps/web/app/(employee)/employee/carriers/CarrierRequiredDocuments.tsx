'use client';

// «Dokumenty wymagane» of <CarrierFormDialog> (docs/14 §19.2, §19.3) — right
// after «Finanse». Three slots:
//   - Ubezpieczenie/OCP — <FileWithExpiry> (`insurance` + `insuranceExpiresAt`);
//   - Rejestr firmy — CEIDG / KRS / Zagraniczny radio cards (the native radio
//     recipe of `BulkLimitsDialog`), then a <RevealInset> with the registry
//     file (no date); for «Zagraniczny» first «Kraj rejestru» and «Nazwa i
//     numer rejestru» (§19.18.2 — required always, in the data-fill mode too);
//   - Kabotaż DE — checkbox → <RevealInset> with <FileWithExpiry>
//     (`cabotageDeInsurance` + `cabotageDeExpiresAt`).
// Create: everything mandatory, nothing pre-selected. Edit: «Brakujące
// dokumenty» first, «Aktualne» (approved files) above each upload, and a file
// is required only when a related field changes (`useCarrierFormDocuments`).
// The scalar parts are RHF fields; the files are the hook's state.
//
// Create in «Tryb uzupełniania danych» (`fillMode`, docs/14 §19.12.3, D12):
// no `*` on the files nor on «Rejestr firmy», NO preview badge (company files
// get no mark — their gaps show as «Brak dokumentów»), and one hint line first
// in the section. A picked OCP / kabotaż file still needs its date.

import { AlertTriangle, FileText } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useMemo } from 'react';
import { Controller, type UseFormReturn } from 'react-hook-form';
import {
  CARRIER_REGISTRY_DETAILS_MAX,
  CARRIER_REGISTRY_KINDS,
  daysToExpiry,
  type CarrierAttachmentCategory,
  type CarrierAttachmentDto,
  type CarrierDto,
  type CarrierRegistryKind,
} from '@magguarantee/shared';

import { AlertCountdownBadge } from '@/components/alerts/AlertCountdownBadge';
import { MissingDocumentsNotice } from '@/components/carriers/MissingDocumentsNotice';
import { RegistryCountrySelect } from '@/components/carriers/RegistryCountrySelect';
import { FileWithExpiry } from '@/components/forms/FileWithExpiry';
import { hasNewFile } from '@/components/forms/fileWithExpiryState';
import { FormField, FormLabel, FormMessage, FormSection } from '@/components/forms/Form';
import { RevealInset } from '@/components/forms/RevealInset';
import { Checkbox } from '@/components/ui/Checkbox';
import type { FileUploadLabels } from '@/components/ui/FileUpload';
import { Input } from '@/components/ui/Input';
import type { CarrierFormValues } from '@/lib/carriers/carrierForm';
import {
  carrierSlotRule,
  currentFilesOf,
  pendingCountOf,
  registryFileLabelKey,
  registryKindLabelKey,
} from '@/lib/carriers/carrierFormDocuments';
import { formatWallClockDate } from '@/lib/format/numbers';
import type { CarrierFormDocuments } from '@/lib/hooks/useCarrierFormDocuments';
import { cn } from '@/lib/utils';

interface Props {
  form: UseFormReturn<CarrierFormValues>;
  carrier: CarrierDto | null;
  documents: CarrierFormDocuments;
  fileLabels: FileUploadLabels;
  /** Create while the data-fill mode is on (§19.12.3). */
  fillMode?: boolean;
}

export function CarrierRequiredDocuments({
  form,
  carrier,
  documents,
  fileLabels,
  fillMode = false,
}: Props) {
  const t = useTranslations('carriers');
  const tFill = useTranslations('dataFillMode.form');
  const locale = useLocale();
  const tExpiry = useTranslations('fileUpload.expiry');
  const isEdit = carrier !== null;
  const { files, required, fileErrors, dateErrors, registryKind, cabotageDe } = documents;
  const errs = form.formState.errors;

  const insuranceDate = form.watch('insuranceExpiresAt') ?? '';
  const cabotageDate = form.watch('cabotageDeExpiresAt') ?? '';

  const setDate = (field: 'insuranceExpiresAt' | 'cabotageDeExpiresAt', value: string) => {
    form.setValue(field, value, {
      shouldDirty: true,
      shouldValidate: form.formState.isSubmitted,
    });
    documents.clearDateError(field === 'insuranceExpiresAt' ? 'insurance' : 'cabotage');
  };

  // A resolver error on a date counts only once its file is picked — before
  // that the date is disabled and the FILE carries the error.
  const insuranceExpiryError =
    dateErrors.insurance ??
    (hasNewFile(files.insurance) && errs.insuranceExpiresAt ? tExpiry('required') : undefined);
  const cabotageExpiryError =
    dateErrors.cabotage ??
    (hasNewFile(files.cabotage) && errs.cabotageDeExpiresAt ? tExpiry('required') : undefined);

  const kindLabel = (kind: CarrierRegistryKind) => t(`documents.${registryKindLabelKey(kind)}`);
  const fileLabel = (kind: CarrierRegistryKind) => t(`documents.${registryFileLabelKey(kind)}`);

  const registryRequiredError = errs.registryKind ? t('documents.registryRequired') : undefined;
  const sameKindAsStored = isEdit && registryKind !== '' && registryKind === carrier.registryKind;

  // §19.18.2 — «Zagraniczny»: the error TYPE picks the text (the resolver's
  // `custom` / `too_big`, a 422's `server`); a refused country is always «Wybierz».
  const countryError = errs.registryCountry ? t('documents.registryCountryRequired') : undefined;
  const detailsError = errs.registryDetails
    ? errs.registryDetails.type === 'too_big'
      ? t('documents.registryDetailsTooLong')
      : t('documents.registryDetailsRequired')
    : undefined;
  // «Po zapisaniu zostaną usunięte dotychczasowe pliki: Wydruk z CEIDG i …»
  const warningFiles = new Intl.ListFormat(locale, { type: 'conjunction' }).format(
    documents.registryWarningKinds.map(fileLabel),
  );

  return (
    <FormSection title={t('sections.requiredDocuments')}>
      <div className="space-y-5">
        {isEdit && <MissingDocumentsNotice items={carrier.missingDocuments} />}
        {fillMode && <p className="text-xs text-text-sub">{tFill('carrierDocsHint')}</p>}

        {/* ── Ubezpieczenie/OCP ── */}
        <div className="space-y-2">
          {isEdit && documents.docs && (
            <CurrentFiles docs={documents.docs} category="insurance" dated />
          )}
          <FileWithExpiry
            id="carrier-insurance"
            fileLabel={t('documents.insurance')}
            fileRequired={required.insurance}
            rule={carrierSlotRule('insurance')}
            files={files.insurance}
            onFilesChange={(items) => documents.setSlotFiles('insurance', items)}
            fileLabels={fileLabels}
            fileInvalid={Boolean(fileErrors.insurance)}
            fileError={fileErrors.insurance}
            expiresAt={insuranceDate}
            onExpiresAtChange={(v) => setDate('insuranceExpiresAt', v)}
            expiryError={insuranceExpiryError}
          />
        </div>

        {/* ── Rejestr firmy (CEIDG / KRS / Zagraniczny) ── */}
        <div className="space-y-2">
          <FormLabel id="carrier-registry-label" required={!isEdit && !fillMode}>
            {t('documents.registry')}
          </FormLabel>
          <div
            role="radiogroup"
            aria-labelledby="carrier-registry-label"
            aria-describedby="carrier-registry-hint"
            aria-invalid={registryRequiredError ? true : undefined}
            className="grid gap-2 sm:grid-cols-3"
          >
            {CARRIER_REGISTRY_KINDS.map((kind) => (
              <label
                key={kind}
                className={cn(
                  'relative flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm max-sm:min-h-11',
                  'focus-within:ring-[3px] focus-within:ring-brand/25',
                  registryKind === kind
                    ? 'border-brand/60 bg-brand-50/40 font-semibold text-text dark:bg-brand/10'
                    : 'border-border text-text-sub hover:bg-input',
                  registryRequiredError && registryKind !== kind && 'border-danger',
                )}
              >
                <input
                  type="radio"
                  value={kind}
                  className="sr-only"
                  {...form.register('registryKind', {
                    // A staged file belongs to the kind it was picked for.
                    onChange: () => documents.setSlotFiles('registry', []),
                  })}
                />
                {kindLabel(kind)}
              </label>
            ))}
          </div>
          <p id="carrier-registry-hint" className="text-xs text-text-sub">
            {t('documents.registryHint')}
          </p>
          {registryRequiredError && <FormMessage>{registryRequiredError}</FormMessage>}

          {registryKind !== '' && (
            <RevealInset className={registryKind === 'foreign' ? 'space-y-4' : undefined}>
              {registryKind === 'foreign' && (
                <>
                  <FormField
                    label={t('documents.registryCountry')}
                    required
                    error={countryError}
                    errorId="carrier-registryCountry-error"
                    htmlFor="carrier-registryCountry"
                  >
                    {/* docs/41 stage 5a — a <SearchSelect> through a Controller. */}
                    <Controller
                      control={form.control}
                      name="registryCountry"
                      render={({ field }) => (
                        <RegistryCountrySelect
                          ref={field.ref}
                          id="carrier-registryCountry"
                          className="w-full sm:max-w-xs"
                          value={field.value ?? ''}
                          onChange={field.onChange}
                          onBlur={field.onBlur}
                          // A saved code outside the list stays an option (§19.18.3).
                          savedCode={carrier?.registryCountry ?? null}
                          invalid={Boolean(countryError)}
                          describedBy={countryError ? 'carrier-registryCountry-error' : undefined}
                        />
                      )}
                    />
                  </FormField>
                  <FormField
                    label={t('documents.registryDetails')}
                    required
                    error={detailsError}
                    htmlFor="carrier-registryDetails"
                    description={
                      <span id="carrier-registryDetails-hint">
                        {t('documents.registryDetailsHint')}
                      </span>
                    }
                  >
                    <Input
                      id="carrier-registryDetails"
                      maxLength={CARRIER_REGISTRY_DETAILS_MAX}
                      autoComplete="off"
                      placeholder={t('documents.registryDetailsPlaceholder')}
                      aria-invalid={detailsError ? true : undefined}
                      aria-describedby={detailsError ? undefined : 'carrier-registryDetails-hint'}
                      {...form.register('registryDetails')}
                    />
                  </FormField>
                </>
              )}
              {sameKindAsStored && documents.docs && (
                <CurrentFiles docs={documents.docs} category={registryKind} dated={false} />
              )}
              <FileWithExpiry
                id="carrier-registry"
                fileLabel={fileLabel(registryKind)}
                fileRequired={required.registry}
                rule={carrierSlotRule('registry', registryKind)}
                files={files.registry}
                onFilesChange={(items) => documents.setSlotFiles('registry', items)}
                fileLabels={fileLabels}
                fileInvalid={Boolean(fileErrors.registry)}
                fileError={fileErrors.registry}
                expiresAt=""
                onExpiresAtChange={() => undefined}
              />
              {documents.registryWarningKinds.length > 0 && (
                <p className="flex items-center gap-1.5 text-xs text-warning-dark dark:text-warning">
                  <AlertTriangle size={14} aria-hidden className="shrink-0" />
                  {t('documents.registryChangeWarning', { from: warningFiles })}
                </p>
              )}
              {documents.registryWarningForeignData && (
                <p className="flex items-center gap-1.5 text-xs text-warning-dark dark:text-warning">
                  <AlertTriangle size={14} aria-hidden className="shrink-0" />
                  {t('documents.registryChangeWarningForeignData')}
                </p>
              )}
            </RevealInset>
          )}
        </div>

        {/* ── Kabotaż DE ── */}
        <div>
          <label className="flex items-start gap-2 text-sm text-text">
            <Checkbox className="mt-0.5" {...form.register('cabotageDe')} />
            <span>
              {t('fields.cabotageDe')}
              <span className="block text-xs text-text-sub">{t('fields.cabotageDeHint')}</span>
            </span>
          </label>
          {cabotageDe && (
            <RevealInset>
              {isEdit && documents.docs && (
                <CurrentFiles docs={documents.docs} category="cabotage_de_insurance" dated />
              )}
              <FileWithExpiry
                id="carrier-cabotage"
                fileLabel={t('documents.cabotageInsurance')}
                fileRequired={required.cabotage}
                rule={carrierSlotRule('cabotage')}
                files={files.cabotage}
                onFilesChange={(items) => documents.setSlotFiles('cabotage', items)}
                fileLabels={fileLabels}
                fileInvalid={Boolean(fileErrors.cabotage)}
                fileError={fileErrors.cabotage}
                expiresAt={cabotageDate}
                onExpiresAtChange={(v) => setDate('cabotageDeExpiresAt', v)}
                expiryError={cabotageExpiryError}
              />
            </RevealInset>
          )}
        </div>
      </div>
    </FormSection>
  );
}

// ─── «Aktualne» — the approved files of a slot (edit) ─────

function CurrentFiles({
  docs,
  category,
  dated,
}: {
  docs: readonly CarrierAttachmentDto[];
  category: CarrierAttachmentCategory;
  dated: boolean;
}) {
  const t = useTranslations('carriers.documents');
  const current = useMemo(() => currentFilesOf(docs, category), [docs, category]);
  const pending = useMemo(() => pendingCountOf(docs, category), [docs, category]);

  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-start gap-x-2 gap-y-1 text-xs text-text-sub">
        <span className="font-semibold">{t('current')}</span>
        <ul className="min-w-0 space-y-1">
          {current.length === 0 && <li>{t('noCurrent')}</li>}
          {current.map((file) => (
            <li key={file.id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <FileText size={14} aria-hidden className="shrink-0" />
              <span className="max-w-[24ch] truncate font-medium text-text" title={file.fileName}>
                {file.fileName}
              </span>
              {dated && file.expiresAt && (
                <span>{t('currentValidUntil', { date: formatWallClockDate(file.expiresAt) })}</span>
              )}
              {dated && file.expiresAt && file.expirySeverity && (
                <AlertCountdownBadge
                  severity={file.expirySeverity}
                  daysToExpiry={daysToExpiry(new Date(`${file.expiresAt}T00:00:00.000Z`))}
                />
              )}
            </li>
          ))}
          {pending > 0 && <li>{t('pendingMore', { count: pending })}</li>}
        </ul>
      </div>
      <p className="text-xs text-text-sub">{t('addHint')}</p>
    </div>
  );
}
