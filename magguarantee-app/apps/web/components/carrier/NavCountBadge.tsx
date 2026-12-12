// The count on a carrier section (docs/14 §12.3.1 recipe): a tiny filled pill —
// `bg-danger` / `bg-warning`, white bold 11 px, 18 px high. Shared by the
// desktop strip (<CarrierTabs>, after the label) and the phone bar
// (<CarrierBottomNav>, at the icon's top-right corner and in «Więcej»).
//
// `aria-hidden`: the count is announced as words in the host's accessible
// name («Porozumienie, {count} pilnych»), never as a bare number or a colour.

import { cn } from '@/lib/utils';

import type { CarrierNavBadge } from './carrierTabsConfig';

export function NavCountBadge({
  badge,
  className,
}: {
  badge: CarrierNavBadge;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        'inline-flex items-center justify-center min-w-[18px] h-[18px] px-1',
        'rounded-full text-[11px] font-bold text-white',
        badge.tone === 'danger' ? 'bg-danger' : 'bg-warning',
        className,
      )}
    >
      {badge.count}
    </span>
  );
}
