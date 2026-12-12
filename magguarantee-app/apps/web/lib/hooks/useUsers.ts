'use client';

// TanStack Query hooks for /users. List queries key by filters; mutations
// invalidate the entire `['users']` namespace so list + detail re-fetch.
// Phase 4.4 — admin user management page.
//
// 2026-11-12 (company-wide teams) — a user write also re-reads the teams and
// the people pickers (`invalidateAfterUserChange`): leaving the planista role
// drops his team membership server-side, and (de)activation flips a member's
// `active` in both rosters and his presence in the lookups. Other tabs get this
// from the live `user` topic; the tab that saved skips its own echo.

import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseMutationOptions,
} from '@tanstack/react-query';
import type {
  CreateUserDto,
  ResetPasswordModeDto,
  UpdateUserDto,
  UserDtoFull,
  UserFilters,
  UserWithTemporaryPasswordDto,
} from '@magguarantee/shared';

import {
  createUser,
  deactivateUser,
  deleteUser,
  getUser,
  listUsers,
  reactivateUser,
  resetUserPassword,
  updateUser,
} from '@/lib/api/users';
import { CARRIERS_KEY } from '@/lib/hooks/useCarriers';
import { LOOKUPS_KEY } from '@/lib/hooks/useLookups';
import { OPIEKUN_KEY } from '@/lib/hooks/useOpiekunFleet';
import { TEAMS_KEY } from '@/lib/hooks/useTeams';

export const USERS_KEY = ['users'] as const;

/**
 * What a user write can change besides the users list: the team rosters
 * (`['teams']`) and every people / team picker (`['lookups']`) — the same
 * reads the live `user` topic triggers in other tabs (`lib/live/topics.ts`).
 */
export function invalidateAfterUserChange(qc: QueryClient): Promise<unknown> {
  return Promise.all([
    qc.invalidateQueries({ queryKey: USERS_KEY }),
    qc.invalidateQueries({ queryKey: TEAMS_KEY }),
    qc.invalidateQueries({ queryKey: LOOKUPS_KEY }),
  ]);
}

export function useUsers(filters: UserFilters = { limit: 50 }) {
  return useQuery({
    queryKey: [...USERS_KEY, 'list', filters],
    queryFn: () => listUsers(filters),
  });
}

export function useUser(id: string | null | undefined) {
  return useQuery({
    queryKey: [...USERS_KEY, 'detail', id],
    queryFn: () => getUser(id as string),
    enabled: Boolean(id),
  });
}

export function useCreateUser(
  opts?: UseMutationOptions<
    UserWithTemporaryPasswordDto,
    Error,
    CreateUserDto
  >,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: createUser,
    ...opts,
    onSuccess: (...args) => {
      invalidateAfterUserChange(qc);
      opts?.onSuccess?.(...args);
    },
  });
}

export function useUpdateUser(
  opts?: UseMutationOptions<
    UserDtoFull,
    Error,
    { id: string; body: UpdateUserDto }
  >,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }) => updateUser(id, body),
    ...opts,
    onSuccess: (...args) => {
      invalidateAfterUserChange(qc);
      // docs/36 — a real e-mail on a carrier's account clears the carrier's
      // `email` mark («Do uzupełnienia» in the carriers list, «Braki danych»
      // in «Opieka»). The api publishes only `user` for this route.
      if (args[1].body.email !== undefined) {
        void qc.invalidateQueries({ queryKey: CARRIERS_KEY });
        void qc.invalidateQueries({ queryKey: OPIEKUN_KEY });
      }
      opts?.onSuccess?.(...args);
    },
  });
}

export function useDeactivateUser(
  opts?: UseMutationOptions<UserDtoFull, Error, string>,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: deactivateUser,
    ...opts,
    onSuccess: (...args) => {
      invalidateAfterUserChange(qc);
      opts?.onSuccess?.(...args);
    },
  });
}

export function useReactivateUser(
  opts?: UseMutationOptions<UserDtoFull, Error, string>,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: reactivateUser,
    ...opts,
    onSuccess: (...args) => {
      invalidateAfterUserChange(qc);
      opts?.onSuccess?.(...args);
    },
  });
}

export function useResetUserPassword(
  opts?: UseMutationOptions<
    UserWithTemporaryPasswordDto,
    Error,
    { id: string; body: ResetPasswordModeDto }
  >,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }) => resetUserPassword(id, body),
    ...opts,
    onSuccess: (...args) => {
      qc.invalidateQueries({ queryKey: USERS_KEY });
      opts?.onSuccess?.(...args);
    },
  });
}

export function useDeleteUser() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: deleteUser,
    onSuccess: () => invalidateAfterUserChange(qc),
  });
}
