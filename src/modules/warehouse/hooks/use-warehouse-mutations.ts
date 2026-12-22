import type { QueryClient } from '@tanstack/react-query'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useActiveScopeContext } from '@/modules/auth/hooks/use-active-scope-context'
import { warehouseService } from '@/modules/warehouse/services/warehouse.service'
import type {
  AddWarehouseCapabilityOperationRequest,
  CapabilityOperation,
  CreateWarehouseMaterialSettingRequest,
  GrantWarehouseCapabilityRequest,
  InitializeWarehouseZeroStockRequest,
  RecordStatus,
  SetWarehouseMaterialSettingStatusRequest,
  UpdateWarehouseMaterialSettingRequest,
  WarehouseCreateRequest,
  WarehouseUpdateRequest,
} from '@/modules/warehouse/types/warehouse.types'
// The int-ordinal encoding of `CapabilityOperation` lives in ONE place,
// `warehouse.api-types`, and is consumed here via `operationOrdinal`. The
// add/remove wire asymmetry (POST binds the int ordinal, DELETE binds the enum
// NAME) is therefore encoded exactly once and pinned by a test there rather
// than duplicated into a second map that could drift. `statusOrdinal` is the
// same encoding for the shared `Status` enum (Active = 0, Inactive = 1).
import { operationOrdinal, statusOrdinal } from '@/modules/warehouse/types/warehouse.types'
import { toast } from '@/shared/ui/toast-manager'
import { reportApiError } from '@/shared/services/api-error'
import { isConflictError } from '@/shared/services/mutation-safety'
import { queryKeys, type ScopeCacheKey } from '@/shared/services/query-keys'

const WAREHOUSE_PUBLIC_KEY = 'warehouse' as const

function useActiveScopeCacheKey(): ScopeCacheKey | undefined {
  return useActiveScopeContext().activeScopeCacheKey
}

// The warehouse service is a single instance owned by
// services/warehouse.service.ts (9uuf). This file previously kept its own
// private copy plus a `useWarehouseService`/`setWarehouseService` pair whose
// exports had zero importers; the copy is what kept these mutation hooks
// calling an empty transport at runtime. Do not reintroduce a local instance —
// inject through `setWarehouseService` in the service module instead.
//
// Create and update are separate request types because the two bodies are
// different: `POST /warehouses` binds `siteId` and `code`, `PUT /warehouses/{id}`
// binds neither and takes `expectedRowVersion`.
//
// Cache invalidation stops at the `warehouses` RESOURCE key, with no trailing
// `{}` query segment. Query keys match by prefix element equality, so a `{}`
// segment only ever matched a query made with exactly `{}` — it never matched a
// real list query (`{ page, pageSize, search, ... }`) nor a per-warehouse
// sub-resource, leaving the list stale after every save. The same idiom
// `catalog/hooks/use-catalog-mutations.ts` uses.

function invalidateWarehouses(client: QueryClient, scope: ScopeCacheKey) {
  return client.invalidateQueries({
    queryKey: queryKeys.scoped(scope, WAREHOUSE_PUBLIC_KEY, 'warehouses'),
  })
}

function invalidateWarehouseCapabilities(
  client: QueryClient,
  scope: ScopeCacheKey,
  warehouseId: string,
) {
  return client.invalidateQueries({
    queryKey: queryKeys.scoped(
      scope,
      WAREHOUSE_PUBLIC_KEY,
      'warehouses',
      warehouseId,
      'capabilities',
    ),
  })
}

function invalidateWarehouseMaterialSettings(
  client: QueryClient,
  scope: ScopeCacheKey,
  warehouseId: string,
) {
  return client.invalidateQueries({
    queryKey: queryKeys.scoped(
      scope,
      WAREHOUSE_PUBLIC_KEY,
      'warehouses',
      warehouseId,
      'material-settings',
    ),
  })
}

// D-OPEN-02 (PRD §6.10): invalidate the per-warehouse initialization
// read so the badge flips from `NotInitialized` → `ZeroStock` as soon
// as the mutation succeeds. The cache key matches the one
// `useWarehouseInitializationStateQuery` registers (the one without a
// trailing `{}` segment so it catches both the populated read and the
// not-yet-fetched one).
function invalidateWarehouseInitialization(
  client: QueryClient,
  scope: ScopeCacheKey,
  warehouseId: string,
) {
  return client.invalidateQueries({
    queryKey: queryKeys.scoped(
      scope,
      WAREHOUSE_PUBLIC_KEY,
      'warehouses',
      warehouseId,
      'initialization',
    ),
  })
}

function resolveScope(scope: ScopeCacheKey | undefined): ScopeCacheKey {
  return scope ?? { kind: 'enterprise' }
}

export function useCreateWarehouseMutation() {
  const queryClient = useQueryClient()
  const scope = useActiveScopeCacheKey()
  return useMutation({
    mutationFn: (request: WarehouseCreateRequest) => warehouseService.createWarehouse(request),
    onSuccess: () => {
      invalidateWarehouses(queryClient, resolveScope(scope))
      toast.success({ title: 'تمت إضافة المستودع.' })
    },
  })
}

export function useUpdateWarehouseMutation() {
  const queryClient = useQueryClient()
  const scope = useActiveScopeCacheKey()
  return useMutation({
    mutationFn: ({
      warehouseId,
      request,
    }: {
      readonly warehouseId: string
      readonly request: WarehouseUpdateRequest
    }) => warehouseService.updateWarehouse(warehouseId, request),
    // `updateWarehouse` resolves with NO body, so nothing may be destructured off
    // the response — the old `onSuccess: ({ warehouseId }) => ...` was a latent
    // crash, not a style nit.
    onSuccess: () => {
      invalidateWarehouses(queryClient, resolveScope(scope))
      toast.success({ title: 'تم حفظ تعديلات المستودع.' })
    },
  })
}

/**
 * D-OPEN-02 (PRD §6.10): records the canonical zero-stock
 * initialization for a warehouse that physically contains no
 * inventory at the approved cut-off date. Produces no document, no
 * stock movements, and no Asset records — just the
 * `WarehouseInitializationState` row with `IsZeroStock = true`.
 *
 * The cache invalidation covers the per-warehouse initialization
 * read so the badge flips to `ZeroStock` on the same render that
 * shows the success toast. The warehouse list itself is NOT
 * invalidated: the row's status field is a per-warehouse
 * sub-resource, not a column on the list projection.
 */
export function useInitializeWarehouseZeroStockMutation() {
  const queryClient = useQueryClient()
  const scope = useActiveScopeCacheKey()
  return useMutation({
    mutationFn: ({
      warehouseId,
      request,
    }: {
      readonly warehouseId: string
      readonly request: InitializeWarehouseZeroStockRequest
    }) => warehouseService.initializeZeroStock(warehouseId, request),
    onSuccess: (_, { warehouseId }) => {
      invalidateWarehouseInitialization(queryClient, resolveScope(scope), warehouseId)
      toast.success({ title: 'تم تسجيل تهيئة المستودع برصيد صفري.' })
    },
  })
}

export function useGrantWarehouseCapabilityMutation() {
  const queryClient = useQueryClient()
  const scope = useActiveScopeCacheKey()
  return useMutation({
    mutationFn: (request: GrantWarehouseCapabilityRequest) =>
      warehouseService.grantWarehouseCapability(request),
    onSuccess: (_, { warehouseId }) => {
      invalidateWarehouseCapabilities(queryClient, resolveScope(scope), warehouseId)
      toast.success({ title: 'تم منح القدرة للمستودع.' })
    },
  })
}

export function useRevokeWarehouseCapabilityMutation() {
  const queryClient = useQueryClient()
  const scope = useActiveScopeCacheKey()
  return useMutation({
    mutationFn: ({
      warehouseId,
      capabilityId,
    }: {
      readonly warehouseId: string
      readonly capabilityId: string
    }) => {
      // `warehouseId` is accepted for caller ergonomics and cache key
      // symmetry with the grant / operation mutations; the service
      // only needs `capabilityId` because revoke is a per-capability
      // DELETE on the standalone resource. Suppress the unused-arg
      // warning explicitly so the symmetry stays readable.
      void warehouseId
      return warehouseService.revokeWarehouseCapability(capabilityId)
    },
    onSuccess: (_, { warehouseId }) => {
      // Revoke is a SOFT delete: the row remains in the read with status
      // Inactive, so invalidating the list is the right key.
      invalidateWarehouseCapabilities(queryClient, resolveScope(scope), warehouseId)
      toast.success({ title: 'تم إبطال القدرة.' })
    },
  })
}

export function useAddWarehouseCapabilityOperationMutation() {
  const queryClient = useQueryClient()
  const scope = useActiveScopeCacheKey()
  return useMutation({
    mutationFn: ({
      capabilityId,
      operation,
    }: {
      readonly warehouseId: string
      readonly capabilityId: string
      readonly operation: CapabilityOperation
    }) => {
      const request: AddWarehouseCapabilityOperationRequest = {
        operationType: operationOrdinal(operation),
      }
      return warehouseService.addWarehouseCapabilityOperation(capabilityId, request)
    },
    onSuccess: (_, variables) => {
      // `warehouseId` is supplied by the caller for cache invalidation;
      // it's the only way the editor knows which capability list to
      // refresh without re-deriving it from the capability id.
      invalidateWarehouseCapabilities(queryClient, resolveScope(scope), variables.warehouseId)
    },
  })
}

export function useRemoveWarehouseCapabilityOperationMutation() {
  const queryClient = useQueryClient()
  const scope = useActiveScopeCacheKey()
  return useMutation({
    mutationFn: ({
      capabilityId,
      operation,
    }: {
      readonly warehouseId: string
      readonly capabilityId: string
      readonly operation: CapabilityOperation
    }) => warehouseService.removeWarehouseCapabilityOperation(capabilityId, operation),
    onSuccess: (_, variables) => {
      invalidateWarehouseCapabilities(queryClient, resolveScope(scope), variables.warehouseId)
    },
  })
}

export function useCreateWarehouseMaterialSettingMutation() {
  const queryClient = useQueryClient()
  const scope = useActiveScopeCacheKey()
  return useMutation({
    mutationFn: (request: CreateWarehouseMaterialSettingRequest) =>
      warehouseService.createWarehouseMaterialSetting(request),
    onSuccess: (_, { warehouseId }) => {
      invalidateWarehouseMaterialSettings(queryClient, resolveScope(scope), warehouseId)
      toast.success({ title: 'تمت إضافة إعداد المادة.' })
    },
  })
}

export function useUpdateWarehouseMaterialSettingMutation() {
  const queryClient = useQueryClient()
  const scope = useActiveScopeCacheKey()
  return useMutation({
    mutationFn: ({
      settingId,
      request,
    }: {
      readonly warehouseId: string
      readonly settingId: string
      readonly request: UpdateWarehouseMaterialSettingRequest
    }) => warehouseService.updateWarehouseMaterialSetting(settingId, request),
    onSuccess: (_, { warehouseId }) => {
      invalidateWarehouseMaterialSettings(queryClient, resolveScope(scope), warehouseId)
      toast.success({ title: 'تم حفظ تعديل إعداد المادة.' })
    },
  })
}

export function useSetWarehouseMaterialSettingStatusMutation() {
  const queryClient = useQueryClient()
  const scope = useActiveScopeCacheKey()
  return useMutation({
    mutationFn: ({
      settingId,
      request,
    }: {
      readonly warehouseId: string
      readonly settingId: string
      readonly request: SetWarehouseMaterialSettingStatusRequest
    }) => warehouseService.setWarehouseMaterialSettingStatus(settingId, request),
    onSuccess: (_, { warehouseId }) => {
      invalidateWarehouseMaterialSettings(queryClient, resolveScope(scope), warehouseId)
    },
  })
}

/**
 * Direction-specific Arabic guidance for a warehouse-status 409 whose wire code
 * has no entry in the governed `error-copy-ar.ts` table. Both real 409 codes on
 * this route normalize to unmapped codes:
 * `Warehouses.RowVersionMismatch` (someone else wrote the row) and
 * `Warehouses.CapabilityReviewRequired` (activation with granted operations but
 * no stock capability). `reportApiError` uses this text ONLY when the code
 * lookup produced no detail of its own, so a future mapped code keeps its own
 * approved copy.
 */
export const DEACTIVATE_WAREHOUSE_CONFLICT_GUIDANCE_AR =
  'تغيّرت بيانات المستودع أو تعذّر تعطيله. أُعيد تحميل الحالة الحالية؛ راجعها ثم حاول مجدداً.'
export const ACTIVATE_WAREHOUSE_CONFLICT_GUIDANCE_AR =
  'تغيّرت بيانات المستودع أو يلزم مراجعة قدرات المخزون قبل تفعيله. أُعيد تحميل الحالة الحالية؛ راجعها ثم حاول مجدداً.'

export interface SetWarehouseStatusVariables {
  readonly warehouseId: string
  /**
   * The status the caller read off the row, in the record's own vocabulary.
   * The hook performs the only conversion the wire allows (`statusOrdinal`),
   * so no page writes a bare `0`/`1` that reads as a falsy guard.
   */
  readonly status: RecordStatus
  /** The `rowVersion` the read served, verbatim. */
  readonly expectedRowVersion: number
}

/**
 * `PUT /warehouses/{warehouseId}/status` (`warehouse.manage`, Warehouse scope).
 *
 * Invalidation: the `warehouses` resource key is a PREFIX of both the list key
 * and the per-warehouse detail key, so one invalidation refreshes the detail
 * page and every list projection of the row.
 *
 * Conflict recovery: a 409 means the server rejected the write against its own
 * current state (stale row version or a capability review), so the cached read
 * is stale by definition. The same invalidation runs BEFORE the Arabic error
 * toast, which is what keeps the page consistent: it refetches the authoritative
 * status/rowVersion and never leaves the rejected version on screen. No
 * optimistic state is written and no automatic retry is issued.
 */
export function useSetWarehouseStatusMutation() {
  const queryClient = useQueryClient()
  const scope = useActiveScopeCacheKey()
  return useMutation({
    mutationFn: ({ warehouseId, status, expectedRowVersion }: SetWarehouseStatusVariables) =>
      warehouseService.setWarehouseStatus(warehouseId, {
        status: statusOrdinal(status),
        expectedRowVersion,
      }),
    onSuccess: (_, { status }) => {
      invalidateWarehouses(queryClient, resolveScope(scope))
      toast.success({
        title: status === 'Active' ? 'تم تفعيل المستودع.' : 'تم تعطيل المستودع.',
      })
    },
    onError: (error: unknown, { status }) => {
      if (isConflictError(error)) {
        invalidateWarehouses(queryClient, resolveScope(scope))
      }
      reportApiError(error, {
        conflictGuidanceAr:
          status === 'Active'
            ? ACTIVATE_WAREHOUSE_CONFLICT_GUIDANCE_AR
            : DEACTIVATE_WAREHOUSE_CONFLICT_GUIDANCE_AR,
      })
    },
  })
}
