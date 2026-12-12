'use client';

// <ImportUnmatchedList> — «Nie znaleziono (n)» and «Pominięto (n)» under the
// rows of the import preview (docs/14 §23.6 state 3.7). Each is a collapsed
// disclosure (a `<button aria-expanded>` + a region, the Radix Collapsible
// semantics without the dependency); a list at 0 is not rendered.
//
//   • «Nie znaleziono» — the file number · km · why (`notFound` / `ambiguous` /
//     `deleted`), then how to fix it (`notFoundHint`);
//   • «Pominięto» — the tractor · file number · km · why (`inactive` /
//     `duplicate`).
//
// The «Nie znaleziono» / «Pominięto» summary tiles call `show(list)` through
// the ref: that list opens, scrolls into view and takes the focus.

import { ChevronRight } from 'lucide-react';
import { useTranslations } from 'next-intl';
import {
  forwardRef,
  useId,
  useImperativeHandle,
  useRef,
  useState,
  type ForwardedRef,
  type ReactNode,
  type RefObject,
} from 'react';
import { flushSync } from 'react-dom';
import type { FrameImportSkipped, FrameImportUnmatched } from '@magguarantee/shared';

import { VehicleLabel } from '@/components/vehicles/VehicleLabel';
import { formatKm } from '@/lib/format/numbers';
import type { FrameImportListTile } from '@/lib/km/frameImport';
import { cn } from '@/lib/utils';

interface ImportUnmatchedListProps {
  unmatched: readonly FrameImportUnmatched[];
  skipped: readonly FrameImportSkipped[];
}

export interface ImportUnmatchedListHandle {
  /** Open the list, scroll it into view, focus its toggle. */
  show: (list: FrameImportListTile) => void;
}

export const ImportUnmatchedList = forwardRef<ImportUnmatchedListHandle, ImportUnmatchedListProps>(
  ImportUnmatchedListBody,
);

function ImportUnmatchedListBody(
  { unmatched, skipped }: ImportUnmatchedListProps,
  ref: ForwardedRef<ImportUnmatchedListHandle>,
) {
  const t = useTranslations('weryfikator.km.import');
  const [open, setOpen] = useState<Record<FrameImportListTile, boolean>>({
    notFound: false,
    skipped: false,
  });
  const toggles: Record<FrameImportListTile, RefObject<HTMLButtonElement | null>> = {
    notFound: useRef<HTMLButtonElement>(null),
    skipped: useRef<HTMLButtonElement>(null),
  };

  useImperativeHandle(ref, () => ({
    show: (list) => {
      // Render the opened list BEFORE scrolling — otherwise the scroll target
      // is measured on the collapsed content and stops short at its old end.
      flushSync(() => setOpen((o) => ({ ...o, [list]: true })));
      const button = toggles[list].current;
      if (!button) return;
      button.focus({ preventScroll: true });
      // An instant jump: the list sits under ~200 rows, a smooth scroll over
      // that distance is slow and does not run at all in some embedded views.
      button.scrollIntoView({ block: 'start' });
    },
  }));

  if (unmatched.length === 0 && skipped.length === 0) return null;

  const kmText = (km: number | null) =>
    km == null ? '—' : t('kmValue', { km: formatKm(km) });
  const disclosure = (list: FrameImportListTile) => ({
    open: open[list],
    onToggle: () => setOpen((o) => ({ ...o, [list]: !o[list] })),
    buttonRef: toggles[list],
  });

  return (
    <div className="space-y-3">
      {unmatched.length > 0 ? (
        <Disclosure title={t('notFoundTitle', { n: unmatched.length })} {...disclosure('notFound')}>
          <ul className="mt-2 space-y-1 text-sm">
            {unmatched.map((row, i) => (
              <li key={`${row.number}:${i}`} className="text-text">
                <span className="font-mono">{row.number}</span>
                <Dot />
                <span className="whitespace-nowrap font-mono tabular-nums">
                  {kmText(row.km)}
                </span>
                <Dot />
                <span className="text-text-sub">{t(`reason.${row.reason}`)}</span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-text-sub">{t('notFoundHint')}</p>
        </Disclosure>
      ) : null}

      {skipped.length > 0 ? (
        <Disclosure title={t('skippedTitle', { n: skipped.length })} {...disclosure('skipped')}>
          <ul className="mt-2 space-y-1 text-sm">
            {skipped.map((row, i) => (
              <li key={`${row.vehicle.id}:${row.number}:${i}`} className="text-text">
                <VehicleLabel
                  layout="inline"
                  plateNumber={row.vehicle.plateNumber}
                  sideNumber={row.vehicle.sideNumber}
                />
                <Dot />
                <span className="font-mono">{row.number}</span>
                <Dot />
                <span className="whitespace-nowrap font-mono tabular-nums">
                  {kmText(row.km)}
                </span>
                <Dot />
                <span className="text-text-sub">{t(`reason.${row.reason}`)}</span>
              </li>
            ))}
          </ul>
        </Disclosure>
      ) : null}
    </div>
  );
}

function Dot() {
  return (
    <span aria-hidden="true" className="text-text-sub">
      {' · '}
    </span>
  );
}

function Disclosure({
  title,
  open,
  onToggle,
  buttonRef,
  children,
}: {
  title: string;
  open: boolean;
  onToggle: () => void;
  buttonRef: RefObject<HTMLButtonElement | null>;
  children: ReactNode;
}) {
  const regionId = useId();
  return (
    <div>
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-controls={regionId}
        onClick={onToggle}
        className={cn(
          'flex scroll-mt-2 items-center gap-2 rounded-md text-sm font-semibold text-text pointer-coarse:min-h-[44px]',
          'focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-brand/40',
        )}
      >
        <ChevronRight
          size={16}
          aria-hidden="true"
          className={cn('shrink-0 text-text-sub transition-transform', open && 'rotate-90')}
        />
        {title}
      </button>
      <div id={regionId} hidden={!open}>
        {children}
      </div>
    </div>
  );
}
