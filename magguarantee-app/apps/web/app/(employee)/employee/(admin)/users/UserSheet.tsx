'use client';

// Phase 4.4 — create / edit drawer for admin user management.
//
// Mirrors the shape of CarrierSheet / DriverSheet (RHF + zodResolver +
// onSubmit handler that picks the create vs update slice). Create allows an
// optional `password`; edit drops password + login (immutable). The temporary
// password (when the API returns one) is surfaced in a long-lived toast so
// the admin can copy it before it disappears.
//
// Leaders (docs/28): the «Lider» checkbox under the role select, shown for a
// role that may carry the flag — see lib/users/liderFlag.ts. Two invariants live
// here, in the event handlers:
//   - any change of the `role` select resets the flag to
//     `false` (also between two leader roles) — on the select's onChange, NOT
//     in an effect on `watch`, which would also fire on `form.reset` and wipe
//     the value loaded from the user. Since docs/41 stage 5a the selects are
//     `<SearchSelect>`s (docs/14 §26) through `Controller`s: `onChange` fires
//     on a PICK only (SS2), never on a key of the closed field;
//   - on edit the flag is sent only when it differs from `user.lider`.
//
// «Przełożony (lider)» (docs/29 R8/U9/U10, docs/14 §17.7) replaces the free
// «E-mail lidera (CC)» field: a select of active planista leaders, shown only
// when the role is `planista`, reset when it stops being planista, sent on PATCH
// only when changed. A stale
// stored link (the target lost the flag / is inactive — U10) stays an option,
// marked, with a warning — see lib/users/liderSelect.ts.
//
// Per-user permissions (docs/25 §3 B6, docs/14 A.1–A.15): edit mode ends with
// <UserPermissionsBlock>. The form keeps the FULL `extraPermissions` /
// `deniedPermissions` lists; the PATCH carries the part the final `(role,
// lider)` admits, and each list only when it differs from the stored one. The
// four B6 refusals (422) are shown under their group / the role field, never
// as a toast.
//
// Carrier rows (A.8): the role is bound to the Carrier row — the access
// fields render as a read-only <dl> under one <LockNotice>, and the PATCH
// never carries `role` / `lider` / `liderId` (the form used to coerce
// `przewoznik` to `pracownik` and send it; the api
// now answers that with 422 USER_CARRIER_ROLE_LOCKED).

import { zodResolver } from '@hookform/resolvers/zod';
import { AlertTriangle } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useMemo } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { toast } from 'sonner';
import {
  CreateUserSchema,
  LIDER_ROLES,
  RoleSchema,
  UpdateUserSchema,
  isLiderRole,
  isPlaceholderEmail,
  refineLiderPair,
  type CreateUserDto,
  type Role,
  type UpdateUserDto,
  type UserDtoFull,
} from '@magguarantee/shared';

import { PendingDataBadge } from '@/components/fleet/PendingDataBadge';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox';
import { Input } from '@/components/ui/Input';
import { LockNotice } from '@/components/ui/LockNotice';
import { SearchSelect, type SearchSelectOption } from '@/components/ui/SearchSelect';
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/Sheet';
import { FormField, FormMessage } from '@/components/forms/Form';
import { ApiResponseError } from '@/lib/api/client';
import { permissionLabelKey } from '@/lib/auth/permissionGroups';
import type { Permission } from '@/lib/auth/permissions';
import { joinDescribedBy } from '@/lib/forms/describedBy';
import { onInvalidToast } from '@/lib/forms/onInvalidToast';
import { emailFormSeed } from '@/lib/format/email';
import { usePlannerLiders } from '@/lib/hooks/useLookups';
import { useReseedOnOpen } from '@/lib/hooks/useReseedOnOpen';
import { useCreateUser, useUpdateUser } from '@/lib/hooks/useUsers';
import { personOption } from '@/lib/search/options/personOption';
import { isCarrierAccount, omitCarrierLockedFields } from '@/lib/users/carrierAccount';
import { liderErrorKind } from '@/lib/users/liderErrors';
import { liderCreateValue, liderPatchValue } from '@/lib/users/liderFlag';
import {
  permissionErrorField,
  permissionErrorMessageKey,
  permissionOverrideError,
  type PermissionOverrideError,
} from '@/lib/users/permissionErrors';
import {
  droppedOnRoleChange,
  overridesPatch,
  type OverridesState,
} from '@/lib/users/permissionOverrides';
import { liderIdCreateValue, liderIdPatchValue, liderSelectModel } from '@/lib/users/liderSelect';

import { UserPermissionsBlock, type PermissionGroupField } from './UserPermissionsBlock';

// Roles the UI offers in the dropdown — przewoznik is excluded because
// carrier users are provisioned via POST /carriers (the API would reject it
// anyway, but the dropdown shouldn't even tempt the admin).
const SELECTABLE_ROLES = [
  'admin',
  'pracownik',
  'opiekun',
  'planista',
  'dyspozytor',
  'eksport',
  'weryfikator',
] as const;

// Form-state shape carries every possible field; we slice into the right
// CreateUserDto / UpdateUserDto in onSubmit. `password` and `login` only
// appear on create.
interface UserFormValues {
  login: string;
  name: string;
  email: string;
  /**
   * One of `SELECTABLE_ROLES` — or `przewoznik` on a carrier row, which keeps
   * its stored role (A.8): the select is not rendered there and the PATCH
   * never carries it.
   */
  role: Role;
  password?: string;
  /**
   * The planista's leader (docs/29 U9) — `''` = none («brak», an admin
   * decides his transfers). Not the `lider` flag below: that says whether
   * THIS user is a leader, `liderId` says WHOSE planista he is.
   */
  liderId: string;
  active: boolean;
  /** Leader flag over `role` (docs/28). */
  lider: boolean;
  // ── Per-user permissions (docs/25 §3 B6) — edit only ───
  /** FULL lists, incl. entries the current role does not admit (A.7). */
  extraPermissions: Permission[];
  deniedPermissions: Permission[];
}

const EMPTY_DEFAULTS: UserFormValues = {
  login: '',
  name: '',
  email: '',
  role: 'pracownik',
  password: '',
  liderId: '',
  active: true,
  lider: false,
  extraPermissions: [],
  deniedPermissions: [],
};

/**
 * Edit-form resolver. `role` accepts every role: a carrier row keeps
 * `przewoznik` in the form (A.8), and `onSubmit` never sends it.
 */
const EditFormSchema = UpdateUserSchema.extend({
  role: RoleSchema.optional(),
}).passthrough();

/**
 * Create-form resolver: `.passthrough()` for the extra form-only fields (see
 * the resolver comment below) plus the same `(role, lider)` check the api
 * runs on `POST /users`. `CreateUserSchema` itself stays a plain object —
 * that is what keeps `.passthrough()` available.
 */
const CreateFormSchema = CreateUserSchema.passthrough().superRefine(refineLiderPair);

interface Props {
  open: boolean;
  user: UserDtoFull | null;
  onClose: () => void;
}

export function UserSheet({ open, user, onClose }: Props) {
  const t = useTranslations('users');
  const tCommon = useTranslations('common');
  const tRoles = useTranslations('roles');
  const tPerm = useTranslations('permissions');
  const locale = useLocale();
  const isEdit = user !== null;
  const isCarrierRow = isEdit && isCarrierAccount(user);

  // Create schema includes login + optional password; update drops both and
  // requires nothing (PATCH). Both are .strict() — we slice the form values
  // before calling mutate so the API never sees the password on edit etc.
  const form = useForm<UserFormValues>({
    resolver: zodResolver(
      // RHF needs a single resolver — we map the slice ourselves in onSubmit,
      // so just use CreateUserSchema.passthrough() to cover all fields the
      // form carries (Zod will yell about login on edit otherwise).
      isEdit ? EditFormSchema : CreateFormSchema,
    ) as never,
    defaultValues: EMPTY_DEFAULTS,
  });

  // Seed on open / another user only — a live refetch of the same user must
  // not wipe what is being typed (docs/35 п. 30).
  useReseedOnOpen(open, [user?.id ?? null], () => {
    if (isEdit && user) {
      form.reset({
        login: user.login,
        name: user.name ?? '',
        // docs/36 §3.1 p. 10 — an imported carrier's placeholder address
        // (`…@myfloat.invalid`) opens blank; blank is not sent (the cleaner
        // below drops `''`), so the stored placeholder stays until a real one.
        email: emailFormSeed(user.email),
        // The stored role as is — a carrier keeps `przewoznik` (A.8).
        role: user.role,
        password: '',
        liderId: user.liderId ?? '',
        active: user.active,
        lider: user.lider,
        // `?? []`: an api that predates B6 does not send the lists.
        extraPermissions: [...(user.extraPermissions ?? [])],
        deniedPermissions: [...(user.deniedPermissions ?? [])],
      });
    } else {
      form.reset(EMPTY_DEFAULTS);
    }
  });

  // «Planista, Dyspozytor, …» for the leader-rule error — built from
  // LIDER_ROLES so the message cannot drift from the rule.
  const liderRoles = LIDER_ROLES.map((r) => tRoles(r)).join(', ');

  const apiErrorMessage = (err: unknown): string => {
    switch (liderErrorKind(err)) {
      case 'requiresLiderRole':
        return t('errors.liderRequiresLiderRole', { roles: liderRoles });
      case 'liderIdInvalid':
        return t('errors.liderIdInvalid');
      default:
        return formatApiError(err, tCommon('errorGeneric'));
    }
  };

  // `{list}` of a B6 refusal: the labels of the refused ids (A.9, A.13).
  const listFormat = useMemo(
    () => new Intl.ListFormat(locale, { type: 'conjunction' }),
    [locale],
  );
  const permissionErrorMessage = (error: PermissionOverrideError): string =>
    t(permissionErrorMessageKey(error), {
      role: tRoles(form.getValues('role')),
      list: listFormat.format(error.permissions.map((p) => tPerm(permissionLabelKey(p)))),
    });

  /**
   * 422 USER_LIDER_ID_INVALID goes under its field (§17.7), the B6 refusals
   * under their permission group / the role (A.9); the rest toast.
   */
  const onMutationError = (err: unknown): void => {
    const permissionError = permissionOverrideError(err);
    if (permissionError) {
      form.setError(permissionErrorField(permissionError.kind), {
        message: permissionErrorMessage(permissionError),
      });
      return;
    }
    if (liderErrorKind(err) === 'liderIdInvalid') {
      form.setError('liderId', { message: t('errors.liderIdInvalid') });
      return;
    }
    toast.error(apiErrorMessage(err));
  };

  const createM = useCreateUser({
    onSuccess: (created) => {
      // Phase 2 dev-only — the API returns the temp password in the body.
      // Long-lived toast (30s) so the admin can copy it.
      if (created.temporaryPassword) {
        toast.success(
          t('tempPasswordToast', { password: created.temporaryPassword }),
          { duration: 30_000 },
        );
      } else {
        toast.success(tCommon('saved'));
      }
      onClose();
    },
    onError: onMutationError,
  });

  const updateM = useUpdateUser({
    onSuccess: () => {
      toast.success(tCommon('saved'));
      onClose();
    },
    onError: onMutationError,
  });

  const onSubmit = form.handleSubmit(
    (values) => {
      // Clean empty strings → undefined so optional fields (password) don't
      // trip Zod with "" against passwordRegex. `liderId` is re-added below
      // by its own rule (its `''` means «none», which PATCH must send as null).
      const cleaned: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(values)) {
        if (k === 'liderId') continue;
        // Edit-only and sent by their own rule below (only when changed);
        // `POST /users` is `.strict()` and would 400 on them.
        if (k === 'extraPermissions' || k === 'deniedPermissions') continue;
        if (v === '' || v === undefined || v === null) continue;
        cleaned[k] = v;
      }

      const isPlanista = values.role === 'planista';

      if (isEdit && user) {
        // Update slice — drop login + password (immutable through PATCH).
        // `lider` is re-added below only when it actually changes.
        const { login: _l, password: _p, lider: _li, ...rest } = cleaned;
        void _l;
        void _p;
        void _li;
        const lider = liderPatchValue(values.role, values.lider, user.lider);
        if (lider !== undefined) rest.lider = lider;
        // Like the flag: only a change, and never next to a non-planista
        // role (the api clears the link itself there).
        const liderId = liderIdPatchValue({
          formValue: values.liderId,
          storedValue: user.liderId,
          isPlanista,
        });
        if (liderId !== undefined) rest.liderId = liderId;
        // Per-user permissions (A.7): the part of the form's lists that the
        // FINAL `(role, lider)` admits — `lider` as the api merges it — and
        // each list only when it differs from the stored one.
        const { kept } = droppedOnRoleChange(
          values.role,
          lider ?? user.lider,
          {
            extra: values.extraPermissions ?? [],
            denied: values.deniedPermissions ?? [],
          },
        );
        Object.assign(
          rest,
          overridesPatch(kept, {
            extraPermissions: user.extraPermissions ?? [],
            deniedPermissions: user.deniedPermissions ?? [],
          }),
        );
        // A carrier row never sends its access fields (A.8, 422
        // USER_CARRIER_ROLE_LOCKED otherwise).
        const body = isCarrierRow ? omitCarrierLockedFields(rest) : rest;
        updateM.mutate({ id: user.id, body: body as UpdateUserDto });
      } else {
        const createBody = { ...cleaned };
        createBody.lider = liderCreateValue(values.role, values.lider);
        const liderId = liderIdCreateValue({
          formValue: values.liderId,
          isPlanista,
        });
        if (liderId !== undefined) createBody.liderId = liderId;
        createM.mutate(createBody as CreateUserDto);
      }
    },
    onInvalidToast(form.setFocus, tCommon('validationFailedToast')),
  );

  const submitting = createM.isPending || updateM.isPending;
  const errs = form.formState.errors as Record<
    string,
    { message?: string } | undefined
  >;
  const errMsg = (key: string): string | undefined => errs[key]?.message;

  const watchedRole = form.watch('role');
  // docs/14 §19.10.1 — the user DTO carries no `pendingFields`, but a stored
  // placeholder address IS the carrier's `email` mark (only the import writes
  // one, and a placeholder never clears it): «Do uzupełnienia» while blank.
  const emailPending =
    isEdit && isPlaceholderEmail(user?.email) && form.watch('email').trim() === '';

  // The only issue Zod can raise on `lider` is the pair refine, whose built-in
  // message is Polish-only — show the localised text instead.
  const liderError = errMsg('lider')
    ? t('errors.liderRequiresLiderRole', { roles: liderRoles })
    : undefined;

  // ── «Przełożony (lider)» (§17.7) ─────────────────────────────────────
  const showLiderId = watchedRole === 'planista';
  const lidersQ = usePlannerLiders({ enabled: open && showLiderId });
  const liderModel = useMemo(
    () =>
      liderSelectModel({
        liders: lidersQ.data ?? [],
        selfId: user?.id,
        stored: user?.liderUser ?? null,
      }),
    [lidersQ.data, user],
  );
  // ── «Uprawnienia indywidualne» (A.1–A.15) ────────────────────────────
  // Computed for the role and leader flag the api will END with (`lider` as
  // merged by `liderPatchValue`).
  const watchedLider = form.watch('lider');
  const watchedExtra = form.watch('extraPermissions');
  const watchedDenied = form.watch('deniedPermissions');
  const overridesBlockLider =
    isEdit && user
      ? (liderPatchValue(watchedRole, watchedLider, user.lider) ?? user.lider)
      : watchedLider;
  const onOverridesChange = (next: OverridesState, group: PermissionGroupField) => {
    form.setValue('extraPermissions', next.extra, { shouldDirty: true });
    form.setValue('deniedPermissions', next.denied, { shouldDirty: true });
    form.clearErrors(group === 'extra' ? 'extraPermissions' : 'deniedPermissions');
  };

  // docs/41 stage 5a — the pickers' rows, memoized (the picker caches the
  // search texts by the array's identity).
  const roleOptions = useMemo<SearchSelectOption[]>(
    () => SELECTABLE_ROLES.map((r) => ({ value: r, label: tRoles(r) })),
    [tRoles],
  );
  // «Przełożony»: «— brak (decyduje administrator) —» is the PINNED empty row
  // (an optional field, SS3); a stale stored leader keeps its suffixed label
  // (§17.7) — the picker finds it by the name, the login below it.
  const liderOptions = useMemo<SearchSelectOption[]>(
    () => [
      { value: '', label: t('fields.liderIdNone'), pinned: true },
      ...liderModel.options.map((o) => ({
        ...personOption({ id: o.id, login: o.login, name: o.name === o.login ? null : o.name }),
        label:
          o.stale === 'inactive'
            ? t('fields.liderIdStaleInactive', { name: o.name })
            : o.stale === 'notLider'
              ? t('fields.liderIdStaleNotLider', { name: o.name })
              : o.name,
      })),
    ],
    [liderModel, t],
  );

  const watchedLiderId = form.watch('liderId');
  const selectedLider = liderModel.options.find((o) => o.id === watchedLiderId);
  const selectedIsStale = Boolean(selectedLider?.stale);
  const noLiderOptions = lidersQ.isSuccess && liderModel.options.length === 0;
  const liderIdError = errMsg('liderId');

  // A role change that ends the planista role drops the link (like the flag,
  // docs/28 §9.2 #13) — in the change handler, not an effect on `watch`
  // (which would also fire on `form.reset` and wipe the loaded value).
  const clearLiderIdUnlessPlanista = (nextRole: Role) => {
    if (nextRole !== 'planista') form.setValue('liderId', '');
  };

  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent>
        <form onSubmit={onSubmit} className="flex min-h-0 flex-1 flex-col">
          <SheetHeader>
            <SheetTitle>
              {isEdit ? t('editUser') : t('newUser')}
            </SheetTitle>
            <SheetDescription>
              {isEdit && user ? user.login : null}
            </SheetDescription>
          </SheetHeader>

          <SheetBody>
            <div className="space-y-4">
              <FormField
                label={t('fields.login')}
                required={!isEdit}
                error={errMsg('login')}
                htmlFor="user-login"
              >
                <Input
                  id="user-login"
                  disabled={isEdit}
                  autoComplete="off"
                  {...form.register('login')}
                />
              </FormField>

              <FormField
                label={t('fields.name')}
                required
                error={errMsg('name')}
                htmlFor="user-name"
              >
                <Input id="user-name" {...form.register('name')} />
              </FormField>

              <FormField
                label={t('fields.email')}
                required
                error={errMsg('email')}
                htmlFor="user-email"
                labelAdornment={
                  emailPending ? (
                    <PendingDataBadge id="user-email-pending" className="ml-1.5 align-middle" />
                  ) : undefined
                }
              >
                <Input
                  id="user-email"
                  type="email"
                  autoComplete="off"
                  aria-describedby={emailPending ? 'user-email-pending' : undefined}
                  {...form.register('email')}
                />
              </FormField>

              {isCarrierRow && user ? (
                // A.8 — one block-level lock (§6.5.13 tier B) instead of the
                // role / lider / supervisor fields: a static value, no
                // disabled selects.
                <div className="space-y-2">
                  <LockNotice id="user-carrier-locked">
                    {t('fields.carrierLocked')}
                  </LockNotice>
                  <dl
                    aria-describedby="user-carrier-locked"
                    className="grid grid-cols-2 gap-x-4 gap-y-1"
                  >
                    <div>
                      <dt className="text-[11px] uppercase tracking-wider text-text-sub">
                        {t('fields.role')}
                      </dt>
                      <dd className="text-sm font-semibold text-text">
                        {tRoles('przewoznik')}
                      </dd>
                    </div>
                  </dl>
                </div>
              ) : (
                <FormField
                  label={t('fields.role')}
                  required
                  error={errMsg('role')}
                  errorId="user-role-error"
                  htmlFor="user-role"
                >
                  <Controller
                    control={form.control}
                    name="role"
                    render={({ field }) => (
                      <SearchSelect
                        ref={field.ref}
                        id="user-role"
                        value={field.value}
                        onChange={(next) => {
                          field.onChange(next);
                          // Any role change drops the leader flag (see header), and
                          // the planista's leader when he stops being a planista.
                          form.setValue('lider', false);
                          clearLiderIdUnlessPlanista(next as Role);
                        }}
                        onBlur={field.onBlur}
                        options={roleOptions}
                        invalid={Boolean(errMsg('role'))}
                        describedBy={errMsg('role') ? 'user-role-error' : undefined}
                      />
                    )}
                  />
                </FormField>
              )}

              {!isCarrierRow && isLiderRole(watchedRole) && (
                // A single <label> wraps the checkbox (FormField's own label
                // would name it twice); the hint is linked by id.
                <div className="flex flex-col gap-1.5">
                  <label className="flex items-center gap-2 text-sm font-medium text-text">
                    <Checkbox
                      id="user-lider"
                      aria-describedby="user-lider-hint"
                      aria-invalid={liderError ? true : undefined}
                      {...form.register('lider')}
                    />
                    {t('fields.lider')}
                  </label>
                  <p id="user-lider-hint" className="text-xs text-text-sub">
                    {t('fields.liderHint')}
                  </p>
                  <FormMessage>{liderError}</FormMessage>
                </div>
              )}

              {!isCarrierRow && showLiderId && (
                // §17.7 — right after the «Lider» flag block (where the old
                // e-mail field was).
                <FormField
                  label={t('fields.liderId')}
                  description={
                    noLiderOptions
                      ? t('fields.liderIdNoOptions')
                      : t('fields.liderIdHint')
                  }
                  error={liderIdError}
                  errorId="user-liderId-error"
                  htmlFor="user-liderId"
                >
                  <Controller
                    control={form.control}
                    name="liderId"
                    render={({ field }) => (
                      <SearchSelect
                        ref={field.ref}
                        id="user-liderId"
                        value={field.value ?? ''}
                        disabled={noLiderOptions}
                        onChange={field.onChange}
                        onBlur={field.onBlur}
                        options={liderOptions}
                        loading={lidersQ.isLoading}
                        error={lidersQ.isError && lidersQ.data === undefined}
                        onRetry={() => void lidersQ.refetch()}
                        invalid={Boolean(liderIdError)}
                        describedBy={joinDescribedBy(
                          liderIdError ? 'user-liderId-error' : undefined,
                          selectedIsStale ? 'user-liderId-stale' : undefined,
                        )}
                      />
                    )}
                  />
                  {selectedIsStale && (
                    <p
                      id="user-liderId-stale"
                      className="flex items-center gap-1.5 text-xs text-warning-dark dark:text-warning"
                    >
                      <AlertTriangle size={14} aria-hidden />
                      {t('fields.liderIdStaleHint')}
                    </p>
                  )}
                </FormField>
              )}

              {!isEdit && (
                <FormField
                  label={t('fields.password')}
                  description={t('fields.passwordHint')}
                  error={errMsg('password')}
                  htmlFor="user-password"
                >
                  <Input
                    id="user-password"
                    type="text"
                    autoComplete="new-password"
                    {...form.register('password')}
                  />
                </FormField>
              )}

              <label className="flex items-center gap-2 text-sm text-text">
                <Checkbox {...form.register('active')} />
                {t('fields.active')}
              </label>

              {isEdit && user && (
                <UserPermissionsBlock
                  key={user.id}
                  role={watchedRole}
                  lider={overridesBlockLider}
                  value={{ extra: watchedExtra ?? [], denied: watchedDenied ?? [] }}
                  onChange={onOverridesChange}
                  initiallyExpanded={(user.deniedPermissions ?? []).length > 0}
                  extraError={errMsg('extraPermissions')}
                  deniedError={errMsg('deniedPermissions')}
                />
              )}
            </div>
          </SheetBody>

          <SheetFooter>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onClose}
              disabled={submitting}
            >
              {tCommon('cancel')}
            </Button>
            <Button type="submit" size="sm" disabled={submitting}>
              {submitting ? tCommon('saving') : tCommon('save')}
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}

/**
 * Surface RFC 7807 4xx detail / message from the API (`Login lub email są
 * już zajęte` etc.). 5xx falls through to the generic fallback.
 */
function formatApiError(err: unknown, fallback: string): string {
  if (
    err instanceof ApiResponseError &&
    err.status >= 400 &&
    err.status < 500
  ) {
    return err.message || fallback;
  }
  return fallback;
}
