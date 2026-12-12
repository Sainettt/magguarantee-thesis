'use client';

// Admin «Ustawienia» (docs/14 §20.10, docs/31 §3 п. 27; 2026-11-04) — client
// view of `/employee/settings`; the route's `page.tsx` gates it with
// `requirePermission('limits.manage')`.
//
// Two sections, each its own card, form and request:
//   - «Kontrola floty i przebiegu» — the four system-wide thresholds of the
//     opiekun «Kontrola» and the km boards (`GET` / `PUT /settings/kontrola`);
//   - «Tryb uzupełniania danych» (docs/37, docs/14 §20.10.1) — the temporary
//     switch that lets the four create forms save without complete data
//     (`DataFillModeSettingsSection`, `GET` / `PUT /settings/data-fill-mode`).
// The screen is named broadly on purpose: later system parameters become
// further sections here.
//
//   load   → four field skeletons; read error → <ErrorState> (retry)
//   form   → RHF + the shared `UpdateKontrolaSettingsSchema` (numeric strings
//            accepted, integers within `KONTROLA_RANGES`); «Domyślnie: {value}»
//            under each field comes from the api `defaults`, not from the web
//   footer → audit note + «Ostatnia zmiana: {date} · {name}» (when the api has
//            one); «Anuluj» resets to the saved values; «Zapisz» is disabled
//            until the form is dirty
//   save   → toast «Zapisano ustawienia»; an error is a destructive alert above
//            the form and the typed values stay

import { zodResolver } from '@hookform/resolvers/zod';
import { AlertTriangle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useId, useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import {
  UpdateKontrolaSettingsSchema,
  type KontrolaSettingsDto,
} from '@magguarantee/shared';

import {
  FormDescription,
  FormGrid,
  FormItem,
  FormLabel,
  FormMessage,
  FormSection,
} from '@/components/forms/Form';
import { Button } from '@/components/ui/Button';
import { ErrorState } from '@/components/ui/ErrorState';
import { Input } from '@/components/ui/Input';
import { Skeleton } from '@/components/ui/Skeleton';
import { formatDateTime } from '@/lib/format/numbers';
import {
  useKontrolaSettings,
  useUpdateKontrolaSettings,
} from '@/lib/hooks/useSettings';
import { queryErrorProps } from '@/lib/query/queryErrorProps';
import { SUPPRESS_GLOBAL_ERROR } from '@/lib/query/globalErrors';
import {
  KONTROLA_SETTINGS_FIELDS,
  KONTROLA_SETTINGS_UNIT,
  settingsErrorKind,
  settingsFormValues,
  settingsPayload,
  settingsRange,
  type KontrolaSettingsField,
  type KontrolaSettingsFormValues,
} from '@/lib/settings/kontrolaSettings';

import { DataFillModeSettingsSection } from './DataFillModeSettingsSection';

export default function SettingsView() {
  const t = useTranslations('settings');
  const settingsQ = useKontrolaSettings();

  return (
    <section className="px-4 sm:px-6 lg:px-10 xl:px-12 py-8">
      <div className="mb-6 flex flex-col gap-1">
        <h1 className="text-2xl font-extrabold tracking-tight text-text">
          {t('title')}
        </h1>
        <p className="text-sm text-text-sub">{t('subtitle')}</p>
      </div>

      <div className="max-w-3xl rounded-xl border border-border bg-card p-5 shadow-card">
        {settingsQ.isLoading ? (
          <SettingsSkeleton title={t('kontrola.title')} />
        ) : settingsQ.isError && !settingsQ.data ? (
          <ErrorState {...queryErrorProps(settingsQ)} />
        ) : settingsQ.data ? (
          <KontrolaSettingsForm settings={settingsQ.data} />
        ) : null}
      </div>

      {/* docs/14 §20.10.1 — «Tryb uzupełniania danych»: its own card, form and
          request; the target of the staff banner's «Ustawienia» link. */}
      <div
        id="data-fill-mode"
        className="mt-6 max-w-3xl scroll-mt-20 rounded-xl border border-border bg-card p-5 shadow-card"
      >
        <DataFillModeSettingsSection />
      </div>
    </section>
  );
}

function SettingsSkeleton({ title }: { title: string }) {
  return (
    <FormSection title={title}>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2" aria-hidden>
        {KONTROLA_SETTINGS_FIELDS.map((field) => (
          <div key={field} className="flex flex-col gap-1.5">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-3 w-48" />
          </div>
        ))}
      </div>
    </FormSection>
  );
}

function KontrolaSettingsForm({ settings }: { settings: KontrolaSettingsDto }) {
  const t = useTranslations('settings');
  const baseId = useId();
  const [saveError, setSaveError] = useState(false);

  const form = useForm<KontrolaSettingsFormValues>({
    resolver: zodResolver(UpdateKontrolaSettingsSchema),
    defaultValues: settingsFormValues(settings.values),
    mode: 'onBlur',
    reValidateMode: 'onChange',
  });
  const { formState } = form;

  const saveM = useUpdateKontrolaSettings({ meta: SUPPRESS_GLOBAL_ERROR });

  const onSubmit = form.handleSubmit((values) => {
    // The resolver already validated; re-parse for the typed (numeric) body.
    const body = settingsPayload(values);
    if (!body) return;
    setSaveError(false);
    saveM.mutate(body, {
      onSuccess: (saved) => {
        form.reset(settingsFormValues(saved.values));
        toast.success(t('saved'));
      },
      onError: () => setSaveError(true),
    });
  });

  const lastChange = settings.lastChange;
  const lastChangeName = lastChange?.by
    ? (lastChange.by.name?.trim() || lastChange.by.login)
    : '—';

  const fieldError = (field: KontrolaSettingsField): string | undefined => {
    const err = formState.errors[field];
    if (!err) return undefined;
    if (settingsErrorKind(err.type) === 'range') {
      return t('kontrola.range', settingsRange(field));
    }
    return t('kontrola.integer');
  };

  return (
    <form onSubmit={onSubmit} noValidate>
      {saveError ? (
        <div
          role="alert"
          className="mb-4 flex items-start gap-3 rounded-lg border border-danger/40 bg-danger-bg p-4 dark:bg-danger/10"
        >
          <AlertTriangle size={18} aria-hidden className="mt-0.5 shrink-0 text-danger" />
          <p className="text-sm font-medium text-danger-dark dark:text-danger">
            {t('error')}
          </p>
        </div>
      ) : null}

      <FormSection title={t('kontrola.title')}>
        <FormGrid cols={2}>
          {KONTROLA_SETTINGS_FIELDS.map((field) => {
            const inputId = `${baseId}-${field}`;
            const hintId = `${inputId}-hint`;
            const defaultId = `${inputId}-default`;
            const errorId = `${inputId}-error`;
            const errorText = fieldError(field);
            const unit = t(`kontrola.unit.${KONTROLA_SETTINGS_UNIT[field]}`);
            return (
              <FormItem key={field}>
                <FormLabel htmlFor={inputId} required>
                  {t(`kontrola.${field}`)}
                </FormLabel>
                <div className="relative">
                  <Input
                    id={inputId}
                    inputMode="numeric"
                    autoComplete="off"
                    aria-required="true"
                    aria-invalid={errorText ? true : undefined}
                    aria-describedby={
                      errorText ? `${errorId} ${hintId} ${defaultId}` : `${hintId} ${defaultId}`
                    }
                    className="pr-14 tabular-nums"
                    {...form.register(field)}
                  />
                  <span
                    aria-hidden
                    className="pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 text-sm text-text-sub"
                  >
                    {unit}
                  </span>
                </div>
                {errorText ? <FormMessage id={errorId}>{errorText}</FormMessage> : null}
                <FormDescription id={hintId}>
                  {t(`kontrola.${field}Hint`)}
                </FormDescription>
                <p id={defaultId} className="text-xs tabular-nums text-text-sub">
                  {t('kontrola.default', { value: settings.defaults[field] })}
                </p>
              </FormItem>
            );
          })}
        </FormGrid>
      </FormSection>

      <div className="mt-6 flex flex-col gap-4 border-t border-border pt-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-0.5 text-xs text-text-sub">
          <p>{t('kontrola.auditNote')}</p>
          {lastChange ? (
            <p className="tabular-nums">
              {t('kontrola.lastChange', {
                date: formatDateTime(lastChange.at),
                name: lastChangeName,
              })}
            </p>
          ) : null}
        </div>
        <div className="flex shrink-0 gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={!formState.isDirty || saveM.isPending}
            onClick={() => {
              setSaveError(false);
              form.reset();
            }}
          >
            {t('cancel')}
          </Button>
          <Button
            type="submit"
            size="sm"
            disabled={!formState.isDirty || saveM.isPending}
          >
            {t('save')}
          </Button>
        </div>
      </div>
    </form>
  );
}
