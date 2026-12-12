'use client';

// The team name chip of docs/14 §7.9.1 (single `name` since 2026-10-29) —
// `inline-flex rounded-md bg-input px-1.5 py-0.5 font-semibold text-text`,
// `text-xs` at `sm` / `text-sm` at `md`, dimmed when the team is inactive.
// Lifted out of <TeamMembers> (its identity line renders it) so the
// dispatcher's «Zespół» column (§7.9.21, T3) shows the very same chip without
// a second copy of the classes. The inactive BADGE is the host's: the chip
// alone never carries the state (opacity is not a signal on its own).

import { useTranslations } from 'next-intl';

import { cn } from '@/lib/utils';

interface Props {
  name: string;
  /** `md` (default) — modals / panels; `sm` — inline previews and table cells. */
  size?: 'sm' | 'md';
  /** Dims the chip (`opacity-70`) — pair it with the «Nieaktywny» badge. */
  inactive?: boolean;
  className?: string;
}

export function TeamNameChip({ name, size = 'md', inactive = false, className }: Props) {
  const t = useTranslations('team');
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-md bg-input px-1.5 py-0.5 font-semibold text-text',
        size === 'sm' ? 'text-xs' : 'text-sm',
        inactive && 'opacity-70',
        className,
      )}
      aria-label={t('nameAria', { name })}
    >
      {name}
    </span>
  );
}
