'use client';

// <DataFillModeBanner> — «Tryb uzupełniania danych» is on (docs/14 §19.12.2,
// docs/37 decision 4). The first thing in <main> of <EmployeeShell>, in the
// content column (D5 — a full-width strip under the header would push the
// sticky sidebar's bottom off screen). Not sticky.
//
// Who: `useDataFillMode().active` — only a creator (`carriers.write` or
// `fleet.write`: admin, opiekun) ever asks; everybody else reads «off».
// Surface: the <MissingDocumentsNotice> recipe, `role="note"` — a state, not
// an event: no focus taken, nothing announced on mount.
//
// «Ustawienia» (only with `limits.manage`) → the section on the settings page.
// «×» hides it for THIS session (D4): the `until` it was hidden for goes to
// `sessionStorage`; another date shows it again; a real «off» drops the token
// so switching the mode on again shows it. The create forms keep their own
// notice, which cannot be hidden.

import { PencilLine, X } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useEffect, useId, useState } from 'react';

import { formatWallClockDate } from '@/lib/format/numbers';
import { useCan } from '@/lib/hooks/useCan';
import { useDataFillMode } from '@/lib/hooks/useDataFillMode';
import {
  DATA_FILL_MODE_BANNER_STORAGE_KEY,
  bannerDismissToken,
  isBannerDismissed,
} from '@/lib/settings/dataFillMode';

/** `sessionStorage` may be off (privacy modes) — then the «×» lasts until a reload. */
function readToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage.getItem(DATA_FILL_MODE_BANNER_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeToken(token: string | null): void {
  try {
    if (token === null) window.sessionStorage.removeItem(DATA_FILL_MODE_BANNER_STORAGE_KEY);
    else window.sessionStorage.setItem(DATA_FILL_MODE_BANNER_STORAGE_KEY, token);
  } catch {
    /* storage unavailable — the in-memory state below still hides it */
  }
}

export function DataFillModeBanner() {
  const t = useTranslations('dataFillMode.banner');
  const titleId = useId();
  const mode = useDataFillMode();
  const canManage = useCan('limits.manage');
  // Read once on the client; the banner itself never renders on the server
  // (no answer there), so this state never meets a hydration diff.
  const [dismissed, setDismissed] = useState<string | null>(readToken);

  // A real «off» (the api answered) forgets the «×» — not «not known yet».
  const offKnown = mode.known && !mode.active;
  useEffect(() => {
    if (!offKnown) return;
    writeToken(null);
    setDismissed(null);
  }, [offKnown]);

  if (!mode.active || isBannerDismissed(dismissed, mode.until)) return null;

  const dismiss = () => {
    const token = bannerDismissToken(mode.until);
    writeToken(token);
    setDismissed(token);
  };

  return (
    <div className="px-4 pt-6 sm:px-6 lg:px-10 xl:px-12">
      <div
        role="note"
        aria-labelledby={titleId}
        className="flex items-start gap-3 rounded-lg border border-warning/30 bg-warning-bg px-4 py-3 dark:bg-warning/10"
      >
        <PencilLine
          size={16}
          aria-hidden
          className="mt-0.5 shrink-0 text-warning-dark dark:text-warning"
        />
        {/* Text and «Ustawienia» wrap: below `sm` the link drops under the text. */}
        <div className="flex min-w-0 flex-1 flex-wrap items-start gap-x-4 gap-y-2">
          <div className="min-w-0 flex-1 basis-64">
            <p id={titleId} className="text-sm font-semibold text-warning-dark dark:text-warning">
              {mode.until
                ? t('titleUntil', { date: formatWallClockDate(mode.until) })
                : t('title')}
            </p>
            <p className="mt-0.5 text-sm text-text">{t('body')}</p>
          </div>
          {canManage ? (
            <Link
              href="/employee/settings#data-fill-mode"
              className="shrink-0 rounded-sm text-sm font-medium text-text underline underline-offset-2 hover:text-brand focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-brand/25"
            >
              {t('settingsLink')}
            </Link>
          ) : null}
        </div>
        <button
          type="button"
          aria-label={t('dismiss')}
          title={t('dismiss')}
          onClick={dismiss}
          className="-my-1 ml-auto inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-text-sub hover:bg-warning/10 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-brand/25 max-sm:h-11 max-sm:w-11"
        >
          <X size={16} aria-hidden />
        </button>
      </div>
    </div>
  );
}
