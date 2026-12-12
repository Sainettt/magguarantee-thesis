'use client';

// docs/14 §7.9.23 A — «Zdejmij planistę», the trigger of <UnassignPlannerDialog>.
// Ghost-danger, not `destructive`: a rare action that must not outshout the
// frequent «Poproś o zmianę planisty» next to it; the guard against a slip is
// the dialog with a required reason, not the button's loudness.
//
// The caller renders it only when the api allowed the removal to the viewer
// (`canShowUnassign`) and owns the dialog — the trigger can vanish (the
// planista is gone after a success) while the dialog finishes its flow.
// `type="button"`: in the vehicle form it sits inside the <form>.

import { UserMinus } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/Button';
import { cn } from '@/lib/utils';

export interface UnassignPlannerButtonProps {
  onClick: () => void;
  /**
   * Accessible name with context (`transfers.unassign.buttonAria` — planista +
   * vehicle) where the visible text alone is ambiguous: the journal has many
   * nodes (§7.9.23 E).
   */
  ariaLabel?: string;
  className?: string;
}

export default function UnassignPlannerButton({
  onClick,
  ariaLabel,
  className,
}: UnassignPlannerButtonProps) {
  const t = useTranslations('transfers.unassign');
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-label={ariaLabel}
      className={cn(
        'min-h-[44px] gap-1.5 text-danger hover:bg-danger/10 hover:text-danger sm:min-h-0',
        className,
      )}
      onClick={onClick}
    >
      <UserMinus size={14} aria-hidden="true" />
      {t('button')}
    </Button>
  );
}

export { UnassignPlannerButton };
