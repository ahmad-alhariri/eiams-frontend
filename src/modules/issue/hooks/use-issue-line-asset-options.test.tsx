import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { HttpResponse, http } from 'msw'
import type { PropsWithChildren } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createQueryClient } from '@/shared/services/query.client'
import { okPageJson } from '@/test/msw/envelope'
import { fixtureUuid } from '@/test/msw/factories'
import { server } from '@/test/msw/server'

import {
  ISSUE_LINE_ASSET_PAGE_SIZE,
  useIssueLineAssetOptions,
} from './use-issue-line-asset-options'

const activeScope = vi.hoisted(() => ({
  key: { kind: 'enterprise' as const } as { kind: 'enterprise' } | undefined,
}))

vi.mock('@/modules/auth/hooks/use-active-scope-context', () => ({
  useActiveScopeContext: () => ({ activeScopeCacheKey: activeScope.key }),
}))

const API_BASE_URL = '/api/v1'
const WAREHOUSE_ID = fixtureUuid(30)
const MATERIAL_ID = fixtureUuid(61)

/** The LIVE `GET /assets` row: flat, camelCase, no nested references. */
function inStockAsset(id: string, assetNumber: string) {
  return {
    id,
    assetNumber,
    serialNumber: `SN-${assetNumber}`,
    materialId: MATERIAL_ID,
    materialCode: 'IT-HW-PC-001',
    materialNameAr: 'حاسوب مكتبي',
    warehouseId: WAREHOUSE_ID,
    warehouseCode: 'WH-CENTRAL',
    warehouseName: 'المستودع المركزي',
    currentStatus: 'InStock' as const,
    activeCustodyId: null,
    holderType: null,
    holderId: null,
    acquisitionDate: '2026-08-24',
    warrantyExpiry: null,
    rowVersion: 1,
  }
}

function createWrapper(existingClient?: QueryClient) {
  const client = existingClient ?? createQueryClient()
  return function QueryWrapper({ children }: PropsWithChildren) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>
  }
}

/** Captures every `/assets` request search string, serving one InStock asset. */
function captureAssetRequests(requestedQueries: string[], totalPages = 3) {
  server.use(
    http.get(`${API_BASE_URL}/assets`, ({ request }) => {
      requestedQueries.push(new URL(request.url).search)
      return okPageJson([inStockAsset(fixtureUuid(230), 'AST-2024-C01')], {
        page: 1,
        pageSize: ISSUE_LINE_ASSET_PAGE_SIZE,
        totalCount: totalPages * ISSUE_LINE_ASSET_PAGE_SIZE,
        totalPages,
      })
    }),
  )
}

afterEach(() => {
  activeScope.key = { kind: 'enterprise' }
})

describe('useIssueLineAssetOptions', () => {
  it('sends warehouse, material, InStock status, page and the fixed page size', async () => {
    const requestedQueries: string[] = []
    captureAssetRequests(requestedQueries)

    const { result } = renderHook(() => useIssueLineAssetOptions(WAREHOUSE_ID, MATERIAL_ID), {
      wrapper: createWrapper(),
    })

    await waitFor(() => expect(result.current.assets).toHaveLength(1))
    expect(requestedQueries).toHaveLength(1)
    const params = new URLSearchParams(requestedQueries[0]!)
    expect(params.get('warehouseId')).toBe(WAREHOUSE_ID)
    expect(params.get('materialId')).toBe(MATERIAL_ID)
    expect(params.get('status')).toBe('InStock')
    expect(params.get('page')).toBe('1')
    expect(params.get('pageSize')).toBe(String(ISSUE_LINE_ASSET_PAGE_SIZE))
    // No search text → no search param at all (absence is a different filter
    // than an empty value for a server that binds the parameter).
    expect(params.has('search')).toBe(false)
  })

  it('debounces the search text into the `search` param and resets to page 1', async () => {
    const requestedQueries: string[] = []
    captureAssetRequests(requestedQueries)

    const { result } = renderHook(() => useIssueLineAssetOptions(WAREHOUSE_ID, MATERIAL_ID), {
      wrapper: createWrapper(),
    })
    await waitFor(() => expect(result.current.assets).toHaveLength(1))

    act(() => {
      result.current.goToPage(2)
    })
    await waitFor(() => expect(result.current.page).toBe(2))
    await waitFor(() => expect(requestedQueries.some((q) => q.includes('page=2'))).toBe(true))

    act(() => {
      result.current.setSearch('AST-99')
    })
    // The page state resets immediately, before the debounced query fires.
    expect(result.current.page).toBe(1)
    await waitFor(() =>
      expect(
        requestedQueries.some((q) => q.includes('search=AST-99') && q.includes('page=1')),
      ).toBe(true),
    )
  })

  it('exposes the server page count and previous/next flags for pagination controls', async () => {
    server.use(
      http.get(`${API_BASE_URL}/assets`, () =>
        okPageJson([inStockAsset(fixtureUuid(230), 'AST-2024-C01')], {
          page: 1,
          pageSize: ISSUE_LINE_ASSET_PAGE_SIZE,
          totalCount: ISSUE_LINE_ASSET_PAGE_SIZE + 1,
          totalPages: 2,
        }),
      ),
    )

    const { result } = renderHook(() => useIssueLineAssetOptions(WAREHOUSE_ID, MATERIAL_ID), {
      wrapper: createWrapper(),
    })

    await waitFor(() => expect(result.current.pageCount).toBe(2))
    expect(result.current.hasPreviousPage).toBe(false)
    expect(result.current.hasNextPage).toBe(true)
  })

  it('clamps goToPage at 1 so the wire never sees page=0 (the backend 400s it)', async () => {
    captureAssetRequests([])

    const { result } = renderHook(() => useIssueLineAssetOptions(WAREHOUSE_ID, MATERIAL_ID), {
      wrapper: createWrapper(),
    })
    await waitFor(() => expect(result.current.assets).toHaveLength(1))

    act(() => {
      result.current.goToPage(0)
    })
    expect(result.current.page).toBe(1)
  })

  it('clamps goToPage at the server page count — never requests a page past the end', async () => {
    const requestedQueries: string[] = []
    // The server says there are 2 pages.
    captureAssetRequests(requestedQueries, 2)

    const { result } = renderHook(() => useIssueLineAssetOptions(WAREHOUSE_ID, MATERIAL_ID), {
      wrapper: createWrapper(),
    })
    await waitFor(() => expect(result.current.pageCount).toBe(2))

    act(() => {
      result.current.goToPage(5)
    })
    // Bounded by the server's count, not by the requested number.
    expect(result.current.page).toBe(2)
    act(() => {
      result.current.goToPage(2)
    })
    expect(result.current.page).toBe(2)
    expect(requestedQueries.some((q) => q.includes('page=5'))).toBe(false)
  })

  it('resets page and search when the material changes — no stale state leaks into the new line', async () => {
    const requestedQueries: string[] = []
    captureAssetRequests(requestedQueries)
    const otherMaterialId = fixtureUuid(62)

    const { result, rerender } = renderHook(
      ({ materialId }: { materialId: string }) =>
        useIssueLineAssetOptions(WAREHOUSE_ID, materialId),
      { initialProps: { materialId: MATERIAL_ID }, wrapper: createWrapper() },
    )
    await waitFor(() => expect(result.current.assets).toHaveLength(1))

    // Order matters: setSearch resets the page to 1, so move to page 2 AFTER it.
    act(() => {
      result.current.setSearch('AST-99')
      result.current.goToPage(2)
    })
    expect(result.current.page).toBe(2)
    expect(result.current.search).toBe('AST-99')

    rerender({ materialId: otherMaterialId })

    expect(result.current.page).toBe(1)
    expect(result.current.search).toBe('')
    await waitFor(() =>
      expect(
        requestedQueries.some(
          (q) => q.includes(`materialId=${otherMaterialId}`) && q.includes('page=1'),
        ),
      ).toBe(true),
    )
  })

  it('keeps the single-row guard while warehouse or material is missing', async () => {
    const requestedQueries: string[] = []
    server.use(
      http.get(`${API_BASE_URL}/assets`, ({ request }) => {
        requestedQueries.push(new URL(request.url).search)
        return okPageJson([])
      }),
    )

    const { result } = renderHook(() => useIssueLineAssetOptions(undefined, MATERIAL_ID), {
      wrapper: createWrapper(),
    })

    await waitFor(() => expect(requestedQueries).toHaveLength(1))
    // Baseline guard preserved: the disabled state asks for ONE row, never a
    // real list read.
    expect(new URLSearchParams(requestedQueries[0]!).get('pageSize')).toBe('1')
    expect(result.current.assets).toHaveLength(0)
  })

  it('surfaces a failed read as isError and serves nothing, then recovers on retry', async () => {
    let shouldFail = true
    server.use(
      http.get(`${API_BASE_URL}/assets`, () => {
        if (shouldFail) {
          return new HttpResponse(null, { status: 500 })
        }
        return okPageJson([inStockAsset(fixtureUuid(230), 'AST-2024-C01')])
      }),
    )

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { result } = renderHook(() => useIssueLineAssetOptions(WAREHOUSE_ID, MATERIAL_ID), {
      wrapper: createWrapper(client),
    })

    await waitFor(() => expect(result.current.isError).toBe(true))
    expect(result.current.assets).toHaveLength(0)

    shouldFail = false
    act(() => {
      result.current.retry()
    })
    await waitFor(() => expect(result.current.assets).toHaveLength(1))
    expect(result.current.isError).toBe(false)
  })
})
