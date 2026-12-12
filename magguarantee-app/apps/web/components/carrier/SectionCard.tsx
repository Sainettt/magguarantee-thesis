'use client';

// One block of the carrier portal's dashboards (docs/14 §27.5, §27.13, docs/42
// stage 5): the «Start» blocks and «Twój opiekun» — a `Card` (`rounded-lg
// border bg-card p-5`) named by its `h2` (`text-base font-semibold`), an
// optional count right after the title. The section is a landmark labelled by
// that heading; `busy` marks it while its data loads.

import { useId, type ReactNode } from 'react';

import { cn } from '@/lib/utils';

export interface SectionCardProps {
  title: string;
  /** A count after the title (e.g. the «Wymaga uwagi» badge). */
  badge?: ReactNode;
  /** The block's data is loading (`aria-busy`). */
  busy?: boolean;
  /** Placement in the parent grid. */
  className?: string;
  children: ReactNode;
}

export function SectionCard({ title, badge, busy = false, className, children }: SectionCardProps) {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      aria-busy={busy || undefined}
      className={cn('rounded-lg border border-border bg-card p-5', className)}
    >
      <div className="flex items-center gap-2">
        <h2 id={headingId} className="text-base font-semibold text-text">
          {title}
        </h2>
        {badge}
      </div>
      <div className="mt-3">{children}</div>
    </section>
  );
}
