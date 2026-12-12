'use client';

// TanStack Query hooks for /vehicles.

import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationOptions,
} from '@tanstack/react-query';
import type {
  CreateVehicleDto,
  UpdateVehicleDto,
  VehicleAttachmentDto,
  VehicleDto,
  VehicleFilters,
} from '@magguarantee/shared';

import {
  createVehicle,
  deactivateVehicle,
  deleteVehicle,
  getVehicle,
  listVehicleAttachments,
  listVehicles,
  reactivateVehicle,
  updateVehicle,
  type VehicleAttachmentUploads,
} from '@/lib/api/vehicles';
import { GPS_DEVICES_KEY } from '@/lib/hooks/gpsDeviceKeys';
import { PLANNER_TRANSFERS_KEY } from '@/lib/hooks/plannerTransferKeys';
import { CARRIERS_KEY } from '@/lib/hooks/useCarriers';
import { MY_FLEET_KEY } from '@/lib/hooks/useMyFleet';
import { invalidateDocumentViews } from '@/lib/hooks/invalidateDocumentViews';
import { OPIEKUN_KEY } from '@/lib/hooks/useOpiekunFleet';
import type { AppQueryMeta, MutationMetaOptions } from '@/lib/query/globalErrors';

// The vehicle's planista journal + pending request live under this key too
// (`['vehicles', 'planner-history', id]`, see usePlannerTransfers), so the
// `VEHICLES_KEY` invalidations below refresh them. Switching a vehicle off /
// deleting it also CANCELS its pending transfer request server-side (docs/29
// U6) — those mutations additionally refresh the transfer lists + nav counter.
export const VEHICLES_KEY = ['vehicles'] as const;
//
// docs/31 stage 11 — the GPS device registry (`GPS_DEVICES_KEY`) is refreshed
// by every vehicle mutation: create / edit link, create or release a device
// from `gpsDeviceNumber`, delete releases it to `wolny`, and (de)activation
// changes the «wyłączona» mark the registry row shows next to the plate.

/**
 * Mutation payload for create — the validated scalar DTO plus the umowa GPS /
 * porozumienie uploads, since `POST /vehicles` is `multipart/form-data`. The
 * files carry no expiry (none since 2026-11-12, `DOCUMENT_EXPIRY_RULE.vehicle`).
 */
export interface CreateVehicleVars {
  body: CreateVehicleDto;
  files?: VehicleAttachmentUploads;
}

/** Mutation payload for update — id, scalar patch, and file uploads. */
export interface UpdateVehicleVars {
  id: string;
  body: UpdateVehicleDto;
  files?: VehicleAttachmentUploads;
}

export function useVehicles(
  filters: VehicleFilters = { limit: 50 },
  opts: { enabled?: boolean } = {},
) {
  return useQuery({
    queryKey: [...VEHICLES_KEY, 'list', filters],
    queryFn: () => listVehicles(filters),
    enabled: opts.enabled ?? true,
  });
}

/**
 * One vehicle by id. `meta` (optional) lets a host silence the global error
 * toast while it owns the outcome — the planista's card whose resignation was
 * just approved re-reads into a 403 and closes with an info toast instead
 * (docs/14 §7.9.24 C).
 */
export function useVehicle(
  id: string | null | undefined,
  opts: { meta?: AppQueryMeta } = {},
) {
  return useQuery({
    queryKey: [...VEHICLES_KEY, 'detail', id],
    queryFn: () => getVehicle(id as string),
    enabled: Boolean(id),
    meta: opts.meta,
  });
}

export function useCreateVehicle(
  opts?: UseMutationOptions<VehicleDto, Error, CreateVehicleVars>,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ body, files }: CreateVehicleVars) =>
      createVehicle(body, files),
    ...opts,
    onSuccess: (...args) => {
      qc.invalidateQueries({ queryKey: VEHICLES_KEY });
      qc.invalidateQueries({ queryKey: MY_FLEET_KEY });
      // `Carrier.onboarding.{hasVehicle,isComplete}` is derived server-side
      // from the live count of active vehicles, so a fresh vehicle changes
      // every carriers list row that touches this carrier. Invalidate to
      // refetch — otherwise the "Brak: Pojazd" chip and the "Dokończ
      // onboarding" button linger after the wizard completes.
      qc.invalidateQueries({ queryKey: CARRIERS_KEY });
      // The carrier's active-vehicle count feeds the opiekun readiness view
      // (incompleteFleet). Invalidate so the per-carrier "needs attention"
      // exclamation stays fresh.
      qc.invalidateQueries({ queryKey: OPIEKUN_KEY });
      qc.invalidateQueries({ queryKey: GPS_DEVICES_KEY });
      invalidateDocumentViews(qc);
      opts?.onSuccess?.(...args);
    },
  });
}

export function useUpdateVehicle(
  opts?: UseMutationOptions<VehicleDto, Error, UpdateVehicleVars>,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body, files }: UpdateVehicleVars) =>
      updateVehicle(id, body, files),
    ...opts,
    onSuccess: (...args) => {
      qc.invalidateQueries({ queryKey: VEHICLES_KEY });
      qc.invalidateQueries({ queryKey: MY_FLEET_KEY });
      // Editing a vehicle can change its active state — refresh the opiekun
      // readiness view so the incompleteFleet attention exclamation stays fresh.
      qc.invalidateQueries({ queryKey: OPIEKUN_KEY });
      // docs/36 — a save may clear the vehicle's «Do uzupełnienia» marks, which
      // the carrier rows count (`CarrierDto.pendingFleet`).
      qc.invalidateQueries({ queryKey: CARRIERS_KEY });
      qc.invalidateQueries({ queryKey: GPS_DEVICES_KEY });
      invalidateDocumentViews(qc);
      // `active=false` in the PATCH cancels the pending transfer request.
      qc.invalidateQueries({ queryKey: PLANNER_TRANSFERS_KEY });
      opts?.onSuccess?.(...args);
    },
  });
}

/**
 * Lists the non-deleted umowa GPS / porozumienie attachments of a vehicle. The
 * `VehicleDto` already embeds `attachments`, so this is only needed where a
 * fresh, standalone read is required (rare). Enabled only when `id` is set.
 */
export function useVehicleAttachments(id: string | null | undefined) {
  return useQuery<VehicleAttachmentDto[]>({
    queryKey: [...VEHICLES_KEY, 'attachments', id],
    queryFn: () => listVehicleAttachments(id as string),
    enabled: Boolean(id),
  });
}

export function useDeactivateVehicle() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: deactivateVehicle,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: VEHICLES_KEY });
      qc.invalidateQueries({ queryKey: MY_FLEET_KEY });
      // Deactivating the last active vehicle flips
      // `Carrier.onboarding.hasVehicle` to false on the next read — refetch.
      qc.invalidateQueries({ queryKey: CARRIERS_KEY });
      // Active-vehicle count + ADR flag feed the opiekun readiness view.
      qc.invalidateQueries({ queryKey: OPIEKUN_KEY });
      qc.invalidateQueries({ queryKey: GPS_DEVICES_KEY });
      invalidateDocumentViews(qc);
      // Deactivation cancels the pending transfer request (docs/29 U6).
      qc.invalidateQueries({ queryKey: PLANNER_TRANSFERS_KEY });
    },
  });
}

export function useReactivateVehicle() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: reactivateVehicle,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: VEHICLES_KEY });
      qc.invalidateQueries({ queryKey: MY_FLEET_KEY });
      qc.invalidateQueries({ queryKey: CARRIERS_KEY });
      // Active-vehicle count + ADR flag feed the opiekun readiness view.
      qc.invalidateQueries({ queryKey: OPIEKUN_KEY });
      qc.invalidateQueries({ queryKey: GPS_DEVICES_KEY });
      invalidateDocumentViews(qc);
    },
  });
}

export function useDeleteVehicle(opts?: MutationMetaOptions) {
  const qc = useQueryClient();
  return useMutation({
    meta: opts?.meta,
    mutationFn: deleteVehicle,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: VEHICLES_KEY });
      qc.invalidateQueries({ queryKey: MY_FLEET_KEY });
      qc.invalidateQueries({ queryKey: CARRIERS_KEY });
      // Active-vehicle count + ADR flag feed the opiekun readiness view.
      qc.invalidateQueries({ queryKey: OPIEKUN_KEY });
      qc.invalidateQueries({ queryKey: GPS_DEVICES_KEY });
      invalidateDocumentViews(qc);
      // Deletion cancels the pending transfer request, like deactivation.
      qc.invalidateQueries({ queryKey: PLANNER_TRANSFERS_KEY });
    },
  });
}

// NOTE: the admin vehicle hard-delete (`DELETE /vehicles/:id/hard`) was RETIRED
// (Vehicle-status rework) — admin now soft-deletes via `useDeleteVehicle` like
// everyone else. The former `useHardDeleteVehicle` hook was removed.
