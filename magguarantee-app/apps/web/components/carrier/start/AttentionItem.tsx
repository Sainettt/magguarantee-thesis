'use client';

// One row of «Wymaga uwagi» (docs/14 §27.5.1): the icon in the item's tone, the
// text, an optional meta line, and the action on the right — an `outline sm`
// link (`buttonClassName`), full width and 44 px tall on a phone. The tone is
// carried by the icon only: the row is never tinted (§12.0 «silence is good»).
// The action is described by the row text (`aria-describedby`), so three
// «Zobacz» in a row are not three identical links to a screen reader.

import type { LucideIcon } from 'lucide-react';
import Link from 'next/link';
import { useId } from 'react';

import { buttonClassName } from '@/components/ui/Button';
import type { StartAttentionTone } from '@/lib/carrier/startAttention';
import { cn } from '@/lib/utils';

const TONE_CLASS: Record<StartAttentionTone, string> = {
  danger: 'text-danger',
  warning: 'text-warning-dark dark:text-warning',
  muted: 'text-text-sub',
};

export interface AttentionItemProps {
  icon: LucideIcon;
  tone: StartAttentionTone;
  text: string;
  meta?: string;
  /** `null` — text only. */
  action: { label: string; href: string } | null;
}

export function AttentionItem({ icon: Icon, tone, text, meta, action }: AttentionItemProps) {
  const textId = useId();
  return (
    <li className="flex flex-col gap-2 border-b border-border py-3 last:border-0 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 items-start gap-2">
        <Icon size={16} aria-hidden className={cn('mt-0.5 shrink-0', TONE_CLASS[tone])} />
        <div className="min-w-0">
          <p id={textId} className="text-sm font-medium text-text">
            {text}
          </p>
          {meta ? <p className="text-xs tabular-nums text-text-sub">{meta}</p> : null}
        </div>
      </div>
      {action ? (
        <Link
          href={action.href}
          aria-describedby={textId}
          className={buttonClassName({
            variant: 'outline',
            size: 'sm',
            className: 'w-full shrink-0 whitespace-nowrap min-h-11 sm:w-auto sm:min-h-0',
          })}
        >
          {action.label}
        </Link>
      ) : null}
    </li>
  );
}

/** «+ {count} więcej» — the fourth row of a kind, to its full list (§27.5.1). */
export function AttentionMoreRow({ label, href }: { label: string; href: string }) {
  return (
    <li className="border-b border-border py-1 last:border-0">
      <Link
        href={href}
        className="inline-flex min-h-11 items-center rounded-sm text-sm font-medium text-brand hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
      >
        {label}
      </Link>
    </li>
  );
}
