'use client';

// «Nadaj dostęp» — the one-step grant for an employee refused at sign-in
// because their stanowisko has no mapped role (docs/24 §10).
//
// The admin picks a role; `POST /sso/access-grants` looks the person up in
// MAGSpace and creates, reactivates or updates a MAGSpace-managed account with
// that role as its hand-granted override. The reconcile then keeps the role but
// still revokes access the day the person leaves.
//
// No role is preselected on purpose: `pracownik`, `weryfikator` and `eksport`
// gate wniosek verification and money, so the choice must never be one
// careless click on a default.
//
// The «Lider» checkbox (docs/28 §2) is how a DAF / opiekun / eksport leader is
// granted — no stanowisko maps to one. It is usable only for a role in
// `LIDER_ROLES` and starts unticked for every person and every role choice.

import {
  AssignableRole,
  LIDER_ROLES,
  isLiderRole,
  type SsoAccessDenialDto,
  type SsoAccessGrantOutcome,
} from '@magguarantee/shared';
import { Info } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';

import { FormField } from '@/components/forms/Form';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/Dialog';
import { SearchSelect, type SearchSelectOption } from '@/components/ui/SearchSelect';
import { ApiResponseError } from '@/lib/api/client';
import { useGrantSsoAccess } from '@/lib/hooks/useSso';
import { SUPPRESS_GLOBAL_ERROR } from '@/lib/query/globalErrors';
import { roleLabelKey } from '@/lib/roles';
import { liderErrorKind } from '@/lib/users/liderErrors';

/** Static keys rather than a template string, so next-intl can type-check them. */
const OUTCOME_TOAST = {
  created: 'createdToast',
  reactivated: 'reactivatedToast',
  updated: 'updatedToast',
} as const satisfies Record<SsoAccessGrantOutcome, string>;

interface GrantAccessDialogProps {
  /** Refused sign-in the admin picked, or null when no grant is in progress. */
  target: SsoAccessDenialDto | null;
  /** Clears `target` — called on cancel AND after a successful grant. */
  onClose: () => void;
}

export function GrantAccessDialog({ target, onClose }: GrantAccessDialogProps) {
  const t = useTranslations('sso.denials');
  const tSso = useTranslations('sso');
  const tAll = useTranslations();
  const tCommon = useTranslations('common');
  const tRoles = useTranslations('roles');
  const [role, setRole] = useState<AssignableRole | ''>('');
  const [lider, setLider] = useState(false);
  const grantM = useGrantSsoAccess({ meta: SUPPRESS_GLOBAL_ERROR });

  // A fresh choice for every person — the role (and leader flag) picked for
  // the previous row must not carry over to the next one.
  useEffect(() => {
    if (target) {
      setRole('');
      setLider(false);
    }
  }, [target]);

  const liderAllowed = role !== '' && isLiderRole(role);
  // docs/41 stage 5a — no role is preselected: «Wybierz rolę» is the empty
  // trigger, not a row (SS3). Memoized: the picker caches by identity.
  const roleOptions = useMemo<SearchSelectOption[]>(
    () => AssignableRole.options.map((r) => ({ value: r, label: tRoles(r) })),
    [tRoles],
  );
  const liderRoles = LIDER_ROLES.map((r) => tRoles(r)).join(', ');

  const onConfirm = async () => {
    if (!target || role === '') return;
    try {
      const res = await grantM.mutateAsync({
        email: target.email,
        role,
        lider: liderAllowed && lider,
      });
      toast.success(
        t(OUTCOME_TOAST[res.outcome], {
          login: res.user.login,
          role: tAll(roleLabelKey(res.user.role, res.user.lider)),
        }),
      );
      onClose();
    } catch (err) {
      toast.error(
        liderErrorKind(err) === 'requiresLiderRole'
          ? tSso('errors.liderRequiresLiderRole', { roles: liderRoles })
          : grantErrorMessage(err, t('errorToast')),
      );
    }
  };

  return (
    <Dialog open={target !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('grantTitle')}</DialogTitle>
          <DialogDescription>
            {target
              ? t('grantDescription', {
                  email: target.email,
                  stanowisko: target.stanowiskoCode ?? t('noStanowisko'),
                })
              : null}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <FormField label={t('grantRole')} required htmlFor="grant-role">
            <SearchSelect
              id="grant-role"
              value={role}
              disabled={grantM.isPending}
              onChange={(next) => {
                setRole(next as AssignableRole);
                // Every role choice starts without the leader flag.
                setLider(false);
              }}
              options={roleOptions}
              placeholder={t('grantRolePlaceholder')}
            />
          </FormField>

          {/* One <label> wrapping the checkbox (not FormField, whose own
              label would name the input twice); the hint is linked by id. */}
          <div className="flex flex-col gap-1.5">
            <label className="flex items-center gap-2 text-sm font-medium text-text">
              <Checkbox
                id="grant-lider"
                aria-describedby="grant-lider-hint"
                checked={liderAllowed && lider}
                disabled={!liderAllowed || grantM.isPending}
                onChange={(e) => setLider(e.target.checked)}
              />
              {tSso('lider')}
            </label>
            <p id="grant-lider-hint" className="text-xs text-text-sub">
              {liderAllowed
                ? tSso('liderHint')
                : tSso('liderUnavailableHint', { roles: liderRoles })}
            </p>
          </div>

          <div className="flex items-start gap-2 rounded-[10px] border border-border bg-info-soft px-3.5 py-3 text-[13px] text-text">
            <Info size={16} className="mt-0.5 shrink-0 text-text-sub" aria-hidden />
            <span>{t('grantNote')}</span>
          </div>
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={grantM.isPending}
          >
            {tCommon('cancel')}
          </Button>
          <Button
            type="button"
            onClick={() => void onConfirm()}
            disabled={role === '' || grantM.isPending}
          >
            {grantM.isPending ? tCommon('saving') : t('grantAction')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The api words every refusal for a human — MAGSpace down (503), not an
 * employee / terminated (422), account held locally or deleted (409) — so its
 * `detail` goes straight into the toast. A bare 500 has no detail worth showing.
 */
function grantErrorMessage(err: unknown, fallback: string): string {
  if (
    err instanceof ApiResponseError &&
    (err.status < 500 || err.status === 503)
  ) {
    return err.message || fallback;
  }
  return fallback;
}
