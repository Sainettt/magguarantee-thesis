'use client';

// «Tryb uzupełniania danych» — the second section of the admin «Ustawienia»
// (docs/14 §20.10.1, docs/37 §4.1–4.2). Own form, own «Zapisz» / «Anuluj», own
// request (`GET` / `PUT /settings/data-fill-mode`): its loading, error and
// save never touch the Kontrola section above it.
//
//   status   → the SAVED state: «Aktywny do {date}» / «Aktywny — bez daty
//              końcowej» (warning, D2), «Wyłączony», «Wygasł {date}» (muted,
//              D3 — the form then opens off with an empty date)
//   form     → checkbox (D1 — no Switch: the change applies on «Zapisz»), the
//              date in a <RevealInset> while ticked (`min` = today in Warsaw,
//              optional, a past day is `.untilPast` on blur / submit — and the
//              same text for the api's 422 `DATA_FILL_MODE_UNTIL_IN_PAST`),
//              the always-visible note that switching off keeps the marks
//   footer   → audit note + «Ostatnia zmiana» (the DTO carries it) · «Anuluj»
//              / «Zapisz», both off while the form is clean
//   save     → toast «Zapisano ustawienia»; the mode is re-read by this tab
//              (`useUpdateDataFillModeSettings`) and by every other one (live
//              topic `settings`); any other error → an inline alert, values kept
//
// `id="data-fill-mode"` sits on the host card (`SettingsView`) — the target of
// the banner's «Ustawienia» link (§19.12.2).

import { zodResolver } from '@hookform/resolvers/zod';
import { AlertTriangle, Info } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { businessTodayIso, type DataFillModeSettingsDto } from '@magguarantee/shared';

import {
  FormDescription,
  FormItem,
  FormLabel,
  FormMessage,
  FormSection,
} from '@/components/forms/Form';
import { RevealInset } from '@/components/forms/RevealInset';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox';
import { ErrorState } from '@/components/ui/ErrorState';
import { Input } from '@/components/ui/Input';
import { Skeleton } from '@/components/ui/Skeleton';
import { isDataFillModeUntilInPast } from '@/lib/api/problemCode';
import { formatDateTime, formatWallClockDate } from '@/lib/format/numbers';
import {
  useDataFillModeSettings,
  useUpdateDataFillModeSettings,
} from '@/lib/hooks/useSettings';
import { SUPPRESS_GLOBAL_ERROR } from '@/lib/query/globalErrors';
import { queryErrorProps } from '@/lib/query/queryErrorProps';
import {
  dataFillModeFormSchema,
  dataFillModeFormValues,
  dataFillModePayload,
  dataFillModeSettingsStatus,
  type DataFillModeFormValues,
} from '@/lib/settings/dataFillModeSettings';

export function DataFillModeSettingsSection() {
  const t = useTranslations('settings.dataFillMode');
  const settingsQ = useDataFillModeSettings();

  if (settingsQ.isLoading) {
    return (
      <FormSection title={t('title')}>
        <div className="space-y-3" aria-hidden>
          <Skeleton className="h-6 w-48" />
          <Skeleton className="h-5 w-72" />
          <Skeleton className="h-4 w-full" />
        </div>
      </FormSection>
    );
  }
  if (settingsQ.isError && !settingsQ.data) {
    return (
      <FormSection title={t('title')}>
        <ErrorState {...queryErrorProps(settingsQ)} />
      </FormSection>
    );
  }
  if (!settingsQ.data) return null;
  return <DataFillModeForm settings={settingsQ.data} />;
}

function DataFillModeForm({ settings }: { settings: DataFillModeSettingsDto }) {
  const t = useTranslations('settings');
  const tMode = useTranslations('settings.dataFillMode');
  const [saveError, setSaveError] = useState(false);
  const today = businessTodayIso();

  const form = useForm<DataFillModeFormValues>({
    resolver: zodResolver(dataFillModeFormSchema(today)),
    defaultValues: dataFillModeFormValues(settings, today),
    mode: 'onBlur',
    reValidateMode: 'onChange',
  });
  const { formState } = form;
  const enabled = form.watch('enabled');

  // Another tab / admin saved (live topic `settings` re-read the DTO): a CLEAN
  // form follows the new stored state; one being edited keeps what is typed.
  const { reset, getFieldState } = form;
  useEffect(() => {
    if (getFieldState('enabled').isDirty || getFieldState('until').isDirty) return;
    reset(dataFillModeFormValues(settings, businessTodayIso()));
  }, [settings, reset, getFieldState]);

  const saveM = useUpdateDataFillModeSettings({ meta: SUPPRESS_GLOBAL_ERROR });

  const onSubmit = form.handleSubmit((values) => {
    const body = dataFillModePayload(values);
    if (!body) return;
    setSaveError(false);
    saveM.mutate(body, {
      onSuccess: (saved) => {
        form.reset(dataFillModeFormValues(saved, businessTodayIso()));
        toast.success(t('saved'));
      },
      onError: (err) => {
        // The api's clock says the day is gone — the same text as ours.
        if (isDataFillModeUntilInPast(err)) {
          form.setError('until', { type: 'server', message: 'untilPast' }, { shouldFocus: true });
          return;
        }
        setSaveError(true);
      },
    });
  });

  const status = dataFillModeSettingsStatus(settings, today);
  const lastChange = settings.lastChange;
  const lastChangeName = lastChange?.by
    ? (lastChange.by.name?.trim() || lastChange.by.login)
    : '—';
  const untilError = formState.errors.until ? tMode('untilPast') : undefined;

  return (
    <form onSubmit={onSubmit} noValidate>
      {saveError ? (
        <div
          role="alert"
          className="mb-4 flex items-start gap-3 rounded-lg border border-danger/40 bg-danger-bg p-4 dark:bg-danger/10"
        >
          <AlertTriangle size={18} aria-hidden className="mt-0.5 shrink-0 text-danger" />
          <p className="text-sm font-medium text-danger-dark dark:text-danger">{t('error')}</p>
        </div>
      ) : null}

      <FormSection title={tMode('title')}>
        <div className="space-y-1">
          <div>
            {status.kind === 'activeUntil' ? (
              <Badge variant="warning">
                {tMode('status.activeUntil', { date: formatWallClockDate(status.until) })}
              </Badge>
            ) : status.kind === 'active' ? (
              <Badge variant="warning">{tMode('status.active')}</Badge>
            ) : status.kind === 'expired' ? (
              <Badge variant="muted">
                {tMode('status.expired', { date: formatWallClockDate(status.until) })}
              </Badge>
            ) : (
              <Badge variant="muted">{tMode('status.off')}</Badge>
            )}
          </div>
          {status.kind === 'expired' ? (
            <p className="text-xs text-text-sub">
              {tMode('expiredNote', { date: formatWallClockDate(status.until) })}
            </p>
          ) : null}
        </div>

        <FormDescription>{tMode('description')}</FormDescription>

        <div>
          <label className="flex items-start gap-2 text-sm text-text">
            <Checkbox
              id="data-fill-mode-enabled"
              className="mt-0.5"
              {...form.register('enabled', {
                // Off hides the date and clears it — the PUT sends `null`.
                onChange: (e: { target: { checked: boolean } }) => {
                  if (!e.target.checked) {
                    form.setValue('until', '', { shouldDirty: true });
                    form.clearErrors('until');
                  }
                },
              })}
            />
            <span>{tMode('enable')}</span>
          </label>
          {enabled ? (
            <RevealInset>
              <FormItem>
                <FormLabel htmlFor="data-fill-mode-until">{tMode('until')}</FormLabel>
                <Input
                  id="data-fill-mode-until"
                  type="date"
                  min={today}
                  className="h-10 sm:max-w-[12rem]"
                  aria-invalid={untilError ? true : undefined}
                  aria-describedby={
                    untilError
                      ? 'data-fill-mode-until-error data-fill-mode-until-hint'
                      : 'data-fill-mode-until-hint'
                  }
                  {...form.register('until')}
                />
                {untilError ? (
                  <FormMessage id="data-fill-mode-until-error">{untilError}</FormMessage>
                ) : null}
                <FormDescription id="data-fill-mode-until-hint">{tMode('untilHint')}</FormDescription>
              </FormItem>
            </RevealInset>
          ) : null}
        </div>

        <p className="flex items-start gap-1.5 text-xs text-text-sub">
          <Info size={14} aria-hidden className="mt-0.5 shrink-0" />
          {tMode('offNote')}
        </p>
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
          <Button type="submit" size="sm" disabled={!formState.isDirty || saveM.isPending}>
            {t('save')}
          </Button>
        </div>
      </div>
    </form>
  );
}
