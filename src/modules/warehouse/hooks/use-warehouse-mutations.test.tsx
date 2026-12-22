import { QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import { HttpResponse, http } from 'msw'
import { type PropsWithChildren } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { warehouseQueryKeys } from '@/modules/warehouse/hooks/use-warehouse-queries'
import type { Warehouse } from '@/modules/warehouse/types/warehouse.types'
import { createQueryClient } from '@/shared/services/query.client'
import { queryKeys } from '@/shared/services/query-keys'
import { toast } from '@/shared/ui/toast-manager'
import { apiJson, errJson } from '@/test/msw/envelope'
import { server } from '@/test/msw/server'

vi.mock('@/shared/ui/toast-manager', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

const activeScope = vi.hoisted(() => ({ key: { kind: 'enterprise' as const } }))

vi.mock('@/modules/auth/hooks/use-active-scope-context', () => ({
  useActiveScopeContext: () => ({ activeScopeCacheKey: activeScope.key }),
}))

import {
  ACTIVATE_WAREHOUSE_CONFLICT_GUIDANCE_AR,
  useCreateWarehouseMutation,
  useSetWarehouseStatusMutation,
  useUpdateWarehouseMutation,
  useInitializeWarehouseZeroStockMutation,
} from './use-warehouse-mutations'

const API_BASE_URL = '/api/v1'

const WAREHOUSE_ID = '5d3a7c21-8e64-4b0d-9a37-5c1f2e8d4b60'
const SITE_ID = '2f9b6d54-1a73-4c85-b0e2-7d4a9c3f1b28'
const ORG_UNIT_ID = '6e1d4a97-3b52-49f8-8c60-2a7f5b9d1e43'

/**
 * A warehouse in the REAL wire shape. The shared `createWarehouse` factory still
 * returns the fiction (`warehouseId` / `nameAr` / nested `site`), so this suite
 * declares the projection the backend actually serves.
 */
const WAREHOUSE: Warehouse = {
  id: WAREHOUSE_ID,
  siteId: SITE_ID,
  organizationalUnitId: ORG_UNIT_ID,
  name: 'المستودع المركزي',
  code: 'WH-CENTRAL',
  warehouseType: 'Storage',
  canHoldStock: true,
  status: 'Active',
  rowVersion: 3,
}

describe('warehouse mutation hooks', () => {
  it('invalidates warehouse resources while preserving other scoped feature data', async () => {
    const client = createQueryClient()
    const scope = { kind: 'enterprise' as const }
    const createRequest = {
      siteId: WAREHOUSE.siteId,
      organizationalUnitId: WAREHOUSE.organizationalUnitId ?? ORG_UNIT_ID,
      name: WAREHOUSE.name,
      code: WAREHOUSE.code,
      warehouseType: WAREHOUSE.warehouseType,
      canHoldStock: WAREHOUSE.canHoldStock,
    }
    const warehousesKey = warehouseQueryKeys.warehouses(scope, {})
    const capabilitiesKey = warehouseQueryKeys.capabilities(scope, WAREHOUSE.id)
    const organizationKey = queryKeys.scoped(scope, 'organization', 'sites')
    client.setQueryData(warehousesKey, [])
    client.setQueryData(capabilitiesKey, [])
    client.setQueryData(organizationKey, [])

    let receivedBody: unknown = null
    server.use(
      http.post(`${API_BASE_URL}/warehouses`, async ({ request }) => {
        receivedBody = await request.json()
        return apiJson({ id: WAREHOUSE_ID }, { status: 201 })
      }),
    )

    function QueryWrapper({ children }: PropsWithChildren) {
      return <QueryClientProvider client={client}>{children}</QueryClientProvider>
    }

    const { result } = renderHook(() => useCreateWarehouseMutation(), { wrapper: QueryWrapper })

    await expect(result.current.mutateAsync(createRequest)).resolves.toEqual({
      id: WAREHOUSE_ID,
    })

    await waitFor(() => {
      expect(client.getQueryState(warehousesKey)?.isInvalidated).toBe(true)
      expect(client.getQueryState(capabilitiesKey)?.isInvalidated).toBe(true)
    })
    expect(client.getQueryState(organizationKey)?.isInvalidated).toBe(false)

    // The create body binds six fields and no others: no `status` (activation is
    // its own route), no concurrency token, and no `nameAr`.
    expect(receivedBody).toEqual(createRequest)
    expect(Object.keys(receivedBody as Record<string, unknown>).sort()).toEqual([
      'canHoldStock',
      'code',
      'name',
      'organizationalUnitId',
      'siteId',
      'warehouseType',
    ])
  })

  it('sends the versioned update body and resolves the empty response without crashing', async () => {
    const client = createQueryClient()
    const scope = { kind: 'enterprise' as const }
    const updateRequest = {
      organizationalUnitId: ORG_UNIT_ID,
      name: 'المستودع المركزي المحدَّث',
      warehouseType: WAREHOUSE.warehouseType,
      canHoldStock: false,
      // The value the read served as `rowVersion`, verbatim.
      expectedRowVersion: WAREHOUSE.rowVersion,
    }
    const detailKey = warehouseQueryKeys.warehouse(scope, WAREHOUSE.id)
    const warehousesKey = warehouseQueryKeys.warehouses(scope, {})
    client.setQueryData(detailKey, WAREHOUSE)
    client.setQueryData(warehousesKey, [])

    let receivedBody: unknown = null
    server.use(
      http.put(`${API_BASE_URL}/warehouses/${WAREHOUSE_ID}`, async ({ request }) => {
        receivedBody = await request.json()
        // PUT returns an EMPTY body: no `warehouseId` to destructure.
        return new HttpResponse(null, { status: 204 })
      }),
    )

    function QueryWrapper({ children }: PropsWithChildren) {
      return <QueryClientProvider client={client}>{children}</QueryClientProvider>
    }

    const { result } = renderHook(() => useUpdateWarehouseMutation(), { wrapper: QueryWrapper })

    await expect(
      result.current.mutateAsync({ warehouseId: WAREHOUSE.id, request: updateRequest }),
    ).resolves.toBeUndefined()

    await waitFor(() => {
      expect(client.getQueryState(detailKey)?.isInvalidated).toBe(true)
      expect(client.getQueryState(warehousesKey)?.isInvalidated).toBe(true)
    })

    expect(receivedBody).toEqual(updateRequest)
    expect((receivedBody as Record<string, unknown>)['expectedRowVersion']).toBe(3)
    expect(receivedBody).not.toHaveProperty('siteId')
    expect(receivedBody).not.toHaveProperty('code')
    expect(receivedBody).not.toHaveProperty('status')
  })

  it('posts the zero-stock initialization body and invalidates the per-warehouse init read (D-OPEN-02 §6.10)', async () => {
    const client = createQueryClient()
    const scope = { kind: 'enterprise' as const }
    const initKey = [
      ...queryKeys.scoped(scope, 'warehouse', 'warehouses', WAREHOUSE.id, 'initialization'),
    ]
    const warehousesKey = warehouseQueryKeys.warehouses(scope, {})
    // Seed both keys: the init read is what the badge subscribes to; the
    // list key is the broader "warehouses" resource that other
    // invalidations touch. The mutation must invalidate the init read
    // (badge flips) but leave the list key alone (the zero-stock event
    // is a per-warehouse sub-resource, not a column on the list).
    client.setQueryData(initKey, { status: 'NotInitialized' as const })
    client.setQueryData(warehousesKey, [])

    let receivedBody: unknown = null
    let receivedPath = ''
    server.use(
      http.post(
        `${API_BASE_URL}/warehouses/${WAREHOUSE_ID}/initialization`,
        async ({ request }) => {
          receivedBody = await request.json()
          receivedPath = new URL(request.url).pathname
          return apiJson({ id: WAREHOUSE_ID }, { status: 201 })
        },
      ),
    )

    function QueryWrapper({ children }: PropsWithChildren) {
      return <QueryClientProvider client={client}>{children}</QueryClientProvider>
    }

    const { result } = renderHook(() => useInitializeWarehouseZeroStockMutation(), {
      wrapper: QueryWrapper,
    })

    await expect(
      result.current.mutateAsync({
        warehouseId: WAREHOUSE.id,
        request: { asOfDate: '2026-01-01' },
      }),
    ).resolves.toEqual({ id: WAREHOUSE_ID })

    // The body is exactly the documented shape: a single `asOfDate`
    // field in ISO `YYYY-MM-DD` format. No warehouseId in the body —
    // it's the route parameter.
    expect(receivedBody).toEqual({ asOfDate: '2026-01-01' })
    expect(receivedPath).toBe(`/api/v1/warehouses/${WAREHOUSE_ID}/initialization`)

    await waitFor(() => {
      expect(client.getQueryState(initKey)?.isInvalidated).toBe(true)
    })
    expect(client.getQueryState(warehousesKey)?.isInvalidated).toBe(false)
  })

  it('sends the status ordinal with the read rowVersion and invalidates the detail and the list', async () => {
    const client = createQueryClient()
    const scope = { kind: 'enterprise' as const }
    const detailKey = warehouseQueryKeys.warehouse(scope, WAREHOUSE.id)
    const warehousesKey = warehouseQueryKeys.warehouses(scope, {})
    client.setQueryData(detailKey, WAREHOUSE)
    client.setQueryData(warehousesKey, [])

    let receivedBody: unknown = null
    let receivedPath = ''
    server.use(
      http.put(`${API_BASE_URL}/warehouses/${WAREHOUSE_ID}/status`, async ({ request }) => {
        receivedBody = await request.json()
        receivedPath = new URL(request.url).pathname
        return new HttpResponse(null, { status: 200 })
      }),
    )

    function QueryWrapper({ children }: PropsWithChildren) {
      return <QueryClientProvider client={client}>{children}</QueryClientProvider>
    }

    const { result } = renderHook(() => useSetWarehouseStatusMutation(), {
      wrapper: QueryWrapper,
    })

    await expect(
      result.current.mutateAsync({
        warehouseId: WAREHOUSE.id,
        status: 'Inactive',
        expectedRowVersion: WAREHOUSE.rowVersion,
      }),
    ).resolves.toBeUndefined()

    // Domain.Common.Status binds as an int on the write: Inactive = 1.
    expect(receivedBody).toEqual({ status: 1, expectedRowVersion: 3 })
    expect(receivedPath).toBe(`${API_BASE_URL}/warehouses/${WAREHOUSE_ID}/status`)

    // The resource key prefixes both the detail and the list, so one
    // invalidation refreshes both projections of the row.
    await waitFor(() => {
      expect(client.getQueryState(detailKey)?.isInvalidated).toBe(true)
      expect(client.getQueryState(warehousesKey)?.isInvalidated).toBe(true)
    })
    expect(toast.success).toHaveBeenCalledWith({ title: 'تم تعطيل المستودع.' })
  })

  it('refetches on a 409 and reports Arabic conflict guidance instead of success', async () => {
    const client = createQueryClient()
    const scope = { kind: 'enterprise' as const }
    const detailKey = warehouseQueryKeys.warehouse(scope, WAREHOUSE.id)
    const warehousesKey = warehouseQueryKeys.warehouses(scope, {})
    client.setQueryData(detailKey, WAREHOUSE)
    client.setQueryData(warehousesKey, [])
    vi.mocked(toast.success).mockClear()
    vi.mocked(toast.error).mockClear()

    server.use(
      http.put(`${API_BASE_URL}/warehouses/${WAREHOUSE_ID}/status`, () =>
        // Domain.Warehouses.WarehouseErrors.RowVersionMismatch → 409
        errJson(409, {
          code: 'Warehouses.RowVersionMismatch',
          message: 'The warehouse was modified by another request.',
        }),
      ),
    )

    function QueryWrapper({ children }: PropsWithChildren) {
      return <QueryClientProvider client={client}>{children}</QueryClientProvider>
    }

    const { result } = renderHook(() => useSetWarehouseStatusMutation(), {
      wrapper: QueryWrapper,
    })

    await expect(
      result.current.mutateAsync({
        warehouseId: WAREHOUSE.id,
        status: 'Active',
        expectedRowVersion: WAREHOUSE.rowVersion,
      }),
    ).rejects.toBeDefined()

    // The rejected concurrency token means the cached reads are stale: both
    // are invalidated so the page refetches authoritative state.
    await waitFor(() => {
      expect(client.getQueryState(detailKey)?.isInvalidated).toBe(true)
      expect(client.getQueryState(warehousesKey)?.isInvalidated).toBe(true)
    })
    expect(toast.error).toHaveBeenCalledWith({
      title: 'تغيرت البيانات. حدّث الصفحة ثم حاول مجدداً.',
      description: ACTIVATE_WAREHOUSE_CONFLICT_GUIDANCE_AR,
    })
    // A 409 is not a success: no success toast may claim the write applied.
    expect(toast.success).not.toHaveBeenCalled()
  })
})
