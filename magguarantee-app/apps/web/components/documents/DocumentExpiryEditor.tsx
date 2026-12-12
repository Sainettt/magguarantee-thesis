'use client';

// The inline expiry edit of one Sheet row (docs/14 B.5a, admin only):
//   [ 2026-12-31 📅 ] [✓] [✕]
// Enter saves, Esc cancels WITHOUT closing the Sheet (the key event stops
// here — the Sheet listens on `document`). Rule `required` → an empty value
// cannot be saved; `optional` («Inne») may be cleared. A past date is allowed
// and only gets the soft hint. While saving: a spinner on ✓, the field
// disabled. The parent owns the draft and the mutation (one row at a time).

import { AlertTriangle, Check, Loader2, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { DocumentExpiryRule } from '@magguarantee/shared';

import { isPastExpiry } from '@/components/forms/fileWithExpiryState';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';

interface Props {
  fileName: string;
  rule: DocumentExpiryRule;
  value: string;
  onChange: (value: string) => void;
  onSave: () => void;
  onCancel: () => void;
  saving: boolean;
}

export function DocumentExpiryEditor({
  fileName,
  rule,
  value,
  onChange,
  onSave,
  onCancel,
  saving,
}: Props) {
  const t = useTranslations('opieka.documents');
  const tCommon = useTranslations('common');
  const tExpiry = useTranslations('fileUpload.expiry');
  const canSave = !saving && (rule !== 'required' || value !== '');

  return (
    <span className="block">
      <span className="inline-flex items-center gap-1">
        <Input
          type="date"
          className="h-9 w-[10.5rem]"
          aria-label={t('expiry.inputAria', { fileName })}
          value={value}
          autoFocus
          disabled={saving}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              onCancel();
            } else if (e.key === 'Enter') {
              e.preventDefault();
              if (canSave) onSave();
            }
          }}
        />
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-8 w-8 p-0 max-sm:min-h-11 max-sm:min-w-11"
          aria-label={t('expiry.save')}
          disabled={!canSave}
          onClick={onSave}
        >
          {saving ? (
            <Loader2 size={14} className="animate-spin" aria-hidden />
          ) : (
            <Check size={14} aria-hidden />
          )}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-8 w-8 p-0 max-sm:min-h-11 max-sm:min-w-11"
          aria-label={tCommon('cancel')}
          disabled={saving}
          onClick={onCancel}
        >
          <X size={14} aria-hidden />
        </Button>
      </span>
      {value !== '' && isPastExpiry(value) && (
        <span className="mt-1 flex items-center gap-1.5 whitespace-normal text-xs text-warning-dark dark:text-warning">
          <AlertTriangle size={14} aria-hidden className="shrink-0" />
          {tExpiry('pastHint')}
        </span>
      )}
    </span>
  );
}
