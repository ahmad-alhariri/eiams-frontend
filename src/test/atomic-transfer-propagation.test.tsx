import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { HttpResponse, http } from 'msw'
import type { PropsWithChildren } from 'react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { environment } from '@/config/env'
import { ROUTE_PATHS } from '@/config/routes'
import { toRouteObject } from '@/config/route-registry'
import { authSessionQueryKey } from '@/modules/auth/services/session-lifecycle'
import {
  inventoryQueryKeys,
  useInventoryBalanceQuery,
  useStockMovementQuery,
} from '@/modules/inventory/hooks/use-inventory-queries'
import { documentQueryKeys, useDocumentDetailQuery } from '@/shared/documents/use-document-queries'
import { RouteSuspense } from '@/shared/layout/route-suspense'
import type { ScopeCacheKey } from '@/shared/services/query-keys'
import type { InventoryBalance, StockMovement } from '@/modules/inventory/types/inventory.api-types'
import type { SessionResponse } from '@/modules/auth/types/session.types'
import { createCrossModuleScenario } from '@/test/msw/cross-module-scenarios'
import { createSessionUser, createSessionRole, createSessionScope } from '@/test/msw/factories'
import { wireDocumentDetails, wireDocumentHistory } from '@/test/msw/document-wire-fixtures'
import { apiJson, okJson, okPageJson } from '@/test/msw/envelope'
import { toWirePolicy } from '@/test/msw/warehouse-document-handlers'
import { server } from '@/test/msw/server'

const activeScope = vi.hoisted(() => ({
  key: { kind: 'enterprise' as const } as ScopeCacheKey | undefined,
}))

vi.mock('@/modules/auth/hooks/use-active-scope-context', () => ({
  useActiveScopeContext: () => ({ activeScopeCacheKey: activeScope.key }),
}))

const scenario = createCrossModuleScenario()
const transfer = scenario.documents.transfer
// The document engine answers the handwritten wire contract, not the in-memory
// snapshot the scenario keeps: lines are flat (`materialNameAr`, `assets`,
// `selectedAssets`), the warehouse is denormalised into `warehouseCode` /
// `warehouseName`, and `postedBy` is a user id. Every document-engine response
// and every query-cache comparison below is therefore written against the
// projection rather than against the scenario record itself.
const transferWire = wireDocumentDetails(transfer)
const transferOut = findTransferMovement('TransferOut')
const transferIn = findTransferMovement('TransferIn')
const sourceBalance = findTransferBalance(scenario.warehouses.source.id)
const destinationBalance = findTransferBalance(scenario.warehouses.destination.id)

/**
 * The hook below transforms six lazy page graphs before a single assertion
 * runs. Under full-suite parallel load that transform outlasts Vitest's DEFAULT
 * 10 s `hookTimeout` and the file fails with "Hook timed out in 10000ms", so
 * the budget is scoped to THIS hook.
 */
const WARM_LAZY_ROUTES_TIMEOUT = 60_000

beforeAll(async () => {
  await Promise.all([
    import('@/modules/transfer/pages/transfer-document-detail-page'),
    import('@/shared/documents/pages/document-detail-page'),
    import('@/modules/inventory/pages/stock-movements-page'),
    import('@/modules/inventory/pages/stock-movement-detail-page'),
    import('@/modules/inventory/pages/inventory-balances-page'),
    import('@/modules/inventory/pages/inventory-balance-detail-page'),
  ])
}, WARM_LAZY_ROUTES_TIMEOUT)

afterEach(() => {
  activeScope.key = { kind: 'enterprise' }
})

describe('atomic transfer propagation', () => {
  it('keeps the posted transfer traceable through its paired movements and both balance projections', async () => {
    const movementListQueries: Record<string, string>[] = []
    const balanceListQueries: Record<string, string>[] = []
    registerScenarioHandlers(movementListQueries, balanceListQueries)

    const router = renderJourney(transferDetailPath())

    const transferHeading = await screen.findByRole('heading', {
      level: 1,
      name: new RegExp(transfer.systemReferenceNumber),
    })
    expect(transferHeading).toHaveTextContent('تفاصيل سند التحويل')
    expect(transferHeading.closest('[dir="rtl"]')).not.toBeNull()
    expect(screen.getAllByText('مرحّل').length).toBeGreaterThan(0)
    expect(screen.getByText(scenario.warehouses.source.name)).toBeInTheDocument()
    // The transfer petal carries the destination as an id only; the page
    // resolves it through the warehouse read and deliberately never renders
    // the raw UUID. Assert the resolved name instead.
    expect(
      await screen.findByText(scenario.warehouses.destination.name),
    ).toBeInTheDocument()
    expect(screen.getByText('تغذية فرع حمص بالورق')).toBeInTheDocument()
    expect(screen.getByText('سند-نقل-موقّع.pdf')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /ترحيل|عكس|رفض/ })).not.toBeInTheDocument()
    expect(screen.queryByText(/قيد النقل|تأكيد الاستلام|استلام الوجهة/)).not.toBeInTheDocument()

    expect(transferOut.documentId).toBe(transfer.documentId)
    expect(transferIn.documentId).toBe(transfer.documentId)
    expect(transfer.lines).toHaveLength(1)
    expect(transferOut.lineId).toBe(transfer.lines[0]?.lineId)
    expect(transferOut.lineId).toBe(transferIn.lineId)
    expect(transferOut.materialId).toBe(transfer.lines[0]?.material.materialId)
    expect(transferOut.materialId).toBe(transferIn.materialId)
    expect(transferOut.postedAtUtc).toBe(transfer.postedAt)
    expect(transferOut.postedAtUtc).toBe(transferIn.postedAtUtc)
    expect(transferIn.quantityDelta).toBe(transfer.lines[0]?.quantity)
    expect(transferOut.quantityDelta).toBe(-transferIn.quantityDelta)
    expect(transferOut.warehouseId).toBe(scenario.warehouses.source.id)
    expect(transferIn.warehouseId).toBe(scenario.warehouses.destination.id)

    await navigate(router, ROUTE_PATHS.inventoryMovements)

    expect(await screen.findByRole('heading', { name: 'حركات المخزون' })).toBeInTheDocument()
    const outboundRow = screen.getByText('تحويل صادر').closest('tr')
    const inboundRow = screen.getByText('تحويل وارد').closest('tr')
    expect(outboundRow).not.toBeNull()
    expect(inboundRow).not.toBeNull()
    expect(
      within(outboundRow as HTMLElement).getByText(scenario.warehouses.source.name),
    ).toBeInTheDocument()
    expect(within(outboundRow as HTMLElement).getByText('-٣')).toBeInTheDocument()
    expect(
      within(outboundRow as HTMLElement).getByText(transfer.systemReferenceNumber),
    ).toBeInTheDocument()
    expect(
      within(inboundRow as HTMLElement).getByText(scenario.warehouses.destination.name),
    ).toBeInTheDocument()
    expect(within(inboundRow as HTMLElement).getByText('+٣')).toBeInTheDocument()
    expect(
      within(inboundRow as HTMLElement).getByText(transfer.systemReferenceNumber),
    ).toBeInTheDocument()
    expect(movementListQueries.at(-1)).toMatchObject({
      page: '1',
      pageSize: '10',
      sortBy: 'PostedAt',
      sortDirection: 'Descending',
    })

    await navigate(router, movementDetailPath(transferOut))
    await expectMovementDetail(transferOut, 'تحويل صادر', '-٣')

    await navigate(router, movementDetailPath(transferIn))
    await expectMovementDetail(transferIn, 'تحويل وارد', '+٣')

    await navigate(router, ROUTE_PATHS.inventoryBalances)

    expect(await screen.findByRole('heading', { name: 'أرصدة المخزون' })).toBeInTheDocument()
    const sourceRow = screen.getByText(scenario.warehouses.source.name).closest('tr')
    const destinationRow = screen.getByText(scenario.warehouses.destination.name).closest('tr')
    expect(sourceRow).not.toBeNull()
    expect(destinationRow).not.toBeNull()
    expect(
      within(sourceRow as HTMLElement).getByText(scenario.catalog.consumableMaterial.nameAr),
    ).toBeInTheDocument()
    expect(within(sourceRow as HTMLElement).getByText('٩')).toBeInTheDocument()
    expect(
      within(destinationRow as HTMLElement).getByText(scenario.catalog.consumableMaterial.nameAr),
    ).toBeInTheDocument()
    expect(within(destinationRow as HTMLElement).getByText('٣')).toBeInTheDocument()
    expect(balanceListQueries.at(-1)).toMatchObject({
      page: '1',
      pageSize: '10',
      sortBy: 'WarehouseDisplayName',
      sortDirection: 'Ascending',
    })

    await navigate(router, balanceDetailPath(sourceBalance))
    await expectBalanceDetail(sourceBalance, '٩')

    await navigate(router, balanceDetailPath(destinationBalance))
    await expectBalanceDetail(destinationBalance, '٣')
  })

  it('isolates the transfer, both movements, and both balances across scope cache keys', async () => {
    const enterpriseScope = { kind: 'enterprise' } as const
    const siteScope = { kind: 'site', id: transfer.site.id } as const
    const siteTransfer = { ...transfer, rowVersion: transfer.rowVersion + 1 }
    // Each scope variant is projected exactly once, so the cache comparison
    // below asserts the wire shape the handler served for that scope rather
    // than re-deriving it per assertion.
    const siteTransferWire = wireDocumentDetails(siteTransfer)
    const siteTransferOut = {
      ...transferOut,
      documentReferenceNumber: `${transferOut.documentReferenceNumber}-SITE`,
    }
    const siteTransferIn = {
      ...transferIn,
      documentReferenceNumber: `${transferIn.documentReferenceNumber}-SITE`,
    }
    const siteSourceBalance = {
      ...sourceBalance,
      quantity: sourceBalance.quantity + 1,
      rowVersion: sourceBalance.rowVersion + 1,
    }
    const siteDestinationBalance = {
      ...destinationBalance,
      quantity: destinationBalance.quantity + 1,
      rowVersion: destinationBalance.rowVersion + 1,
    }
    let responseScope: 'enterprise' | 'site' = 'enterprise'
    const requestCounts = {
      destinationBalance: 0,
      document: 0,
      transferIn: 0,
      transferOut: 0,
      sourceBalance: 0,
    }

    server.use(
      http.get(`${environment.apiBaseUrl}/warehouse-documents/${transfer.documentId}`, () => {
        requestCounts.document += 1
        return apiJson(responseScope === 'enterprise' ? transferWire : siteTransferWire)
      }),
      http.get(`${environment.apiBaseUrl}/inventory/movements/${transferOut.id}`, () => {
        requestCounts.transferOut += 1
        return apiJson(responseScope === 'enterprise' ? transferOut : siteTransferOut)
      }),
      http.get(`${environment.apiBaseUrl}/inventory/movements/${transferIn.id}`, () => {
        requestCounts.transferIn += 1
        return apiJson(responseScope === 'enterprise' ? transferIn : siteTransferIn)
      }),
      http.get(`${environment.apiBaseUrl}/inventory/balances/${sourceBalance.id}`, () => {
        requestCounts.sourceBalance += 1
        return apiJson(responseScope === 'enterprise' ? sourceBalance : siteSourceBalance)
      }),
      http.get(`${environment.apiBaseUrl}/inventory/balances/${destinationBalance.id}`, () => {
        requestCounts.destinationBalance += 1
        return apiJson(responseScope === 'enterprise' ? destinationBalance : siteDestinationBalance)
      }),
    )

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { result, rerender } = renderHook(
      () => ({
        destinationBalance: useInventoryBalanceQuery(destinationBalance.id).data,
        document: useDocumentDetailQuery(transfer.documentId).data,
        sourceBalance: useInventoryBalanceQuery(sourceBalance.id).data,
        transferIn: useStockMovementQuery(transferIn.id).data,
        transferOut: useStockMovementQuery(transferOut.id).data,
      }),
      { wrapper: createQueryWrapper(client) },
    )

    await waitFor(() => {
      expect(result.current.document).toEqual(transferWire)
      expect(result.current.transferOut).toEqual(transferOut)
      expect(result.current.transferIn).toEqual(transferIn)
      expect(result.current.sourceBalance).toEqual(sourceBalance)
      expect(result.current.destinationBalance).toEqual(destinationBalance)
    })
    expect(requestCounts).toEqual({
      destinationBalance: 1,
      document: 1,
      sourceBalance: 1,
      transferIn: 1,
      transferOut: 1,
    })

    responseScope = 'site'
    activeScope.key = siteScope
    rerender()

    await waitFor(() => {
      expect(result.current.document).toEqual(siteTransferWire)
      expect(result.current.transferOut).toEqual(siteTransferOut)
      expect(result.current.transferIn).toEqual(siteTransferIn)
      expect(result.current.sourceBalance).toEqual(siteSourceBalance)
      expect(result.current.destinationBalance).toEqual(siteDestinationBalance)
    })
    expect(requestCounts).toEqual({
      destinationBalance: 2,
      document: 2,
      sourceBalance: 2,
      transferIn: 2,
      transferOut: 2,
    })

    expect(
      client.getQueryData(documentQueryKeys.document(enterpriseScope, transfer.documentId)),
    ).toEqual(transferWire)
    expect(client.getQueryData(documentQueryKeys.document(siteScope, transfer.documentId))).toEqual(
      siteTransferWire,
    )
    expect(
      client.getQueryData(inventoryQueryKeys.movement(enterpriseScope, transferOut.id)),
    ).toEqual(transferOut)
    expect(client.getQueryData(inventoryQueryKeys.movement(siteScope, transferOut.id))).toEqual(
      siteTransferOut,
    )
    expect(
      client.getQueryData(inventoryQueryKeys.movement(enterpriseScope, transferIn.id)),
    ).toEqual(transferIn)
    expect(client.getQueryData(inventoryQueryKeys.movement(siteScope, transferIn.id))).toEqual(
      siteTransferIn,
    )
    expect(
      client.getQueryData(inventoryQueryKeys.balance(enterpriseScope, sourceBalance.id)),
    ).toEqual(sourceBalance)
    expect(client.getQueryData(inventoryQueryKeys.balance(siteScope, sourceBalance.id))).toEqual(
      siteSourceBalance,
    )
    expect(
      client.getQueryData(inventoryQueryKeys.balance(enterpriseScope, destinationBalance.id)),
    ).toEqual(destinationBalance)
    expect(
      client.getQueryData(inventoryQueryKeys.balance(siteScope, destinationBalance.id)),
    ).toEqual(siteDestinationBalance)
  })
})

function readOnlySession(): SessionResponse {
  return {
    user: createSessionUser({ firstName: 'مراجع التكامل' }),
    role: createSessionRole(),
    activeScope: createSessionScope(),
    permissionCodes: ['document.view', 'inventory.view'],
  }
}

function renderJourney(initialEntry: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(authSessionQueryKey, readOnlySession())
  const router = createMemoryRouter(
    [
      toRouteObject('documentTransferDetail'),
      toRouteObject('inventoryMovements'),
      toRouteObject('inventoryMovementDetail'),
      toRouteObject('inventoryBalances'),
      toRouteObject('inventoryBalanceDetail'),
    ],
    { initialEntries: [initialEntry] },
  )

  render(
    <QueryClientProvider client={client}>
      <RouteSuspense>
        <RouterProvider router={router} />
      </RouteSuspense>
    </QueryClientProvider>,
  )

  return router
}

function createQueryWrapper(client: QueryClient) {
  return function QueryWrapper({ children }: PropsWithChildren) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>
  }
}

function registerScenarioHandlers(
  movementListQueries: Record<string, string>[],
  balanceListQueries: Record<string, string>[],
) {
  const movements = [transferOut, transferIn]
  const balances = [sourceBalance, destinationBalance]

  server.use(
    http.get(`${environment.apiBaseUrl}/warehouse-documents/${transfer.documentId}`, () =>
      apiJson(transferWire),
    ),
    http.get(`${environment.apiBaseUrl}/warehouse-documents/${transfer.documentId}/history`, () => {
      const events = scenario.ledgers.lifecycleEvents[transfer.documentId]
      // An absent chain stays a 404 rather than an empty envelope: the timeline
      // is audit evidence, and a read that silently loses it is a defect.
      return events === undefined
        ? new HttpResponse(null, { status: 404 })
        : apiJson(
            wireDocumentHistory(events, {
              documentId: transfer.documentId,
              currentStatus: transfer.documentStatus,
              currentRowVersion: transfer.rowVersion,
            }),
          )
    }),
    http.get(`${environment.apiBaseUrl}/warehouse-documents/${transfer.documentId}/policy`, () =>
      apiJson(toWirePolicy(transfer)),
    ),
    // The transfer petal resolves the destination id through the warehouse
    // single-read; serve it so the journey sees the real name, not a fallback.
    http.get(`${environment.apiBaseUrl}/warehouses/:warehouseId`, ({ params }) => {
      const warehouse = [scenario.warehouses.source, scenario.warehouses.destination].find(
        (candidate) => candidate.id === params['warehouseId'],
      )
      // `okJson`, not `apiJson`: a Warehouse carries a business `code`
      // property, which `apiJson`'s shape heuristic misclassifies as a
      // ProblemDetails error body (see envelope.ts) — the page then correctly
      // fell back to "مستودع غير معروف" and the resolved name never appeared.
      return warehouse === undefined
        ? new HttpResponse(null, { status: 404 })
        : okJson(warehouse)
    }),
    http.get(`${environment.apiBaseUrl}/inventory/movements`, ({ request }) => {
      movementListQueries.push(Object.fromEntries(new URL(request.url).searchParams))
      return okPageJson(movements, { page: 1, pageSize: 10 })
    }),
    http.get(`${environment.apiBaseUrl}/inventory/movements/:movementId`, ({ params }) => {
      const movement = movements.find((candidate) => candidate.id === params['movementId'])
      return movement === undefined ? new HttpResponse(null, { status: 404 }) : apiJson(movement)
    }),
    http.get(`${environment.apiBaseUrl}/inventory/balances`, ({ request }) => {
      balanceListQueries.push(Object.fromEntries(new URL(request.url).searchParams))
      return okPageJson(balances, { page: 1, pageSize: 10 })
    }),
    http.get(`${environment.apiBaseUrl}/inventory/balances/:balanceId`, ({ params }) => {
      const balance = balances.find((candidate) => candidate.id === params['balanceId'])
      return balance === undefined ? new HttpResponse(null, { status: 404 }) : apiJson(balance)
    }),
  )
}

function findTransferMovement(movementType: StockMovement['movementType']): StockMovement {
  const movement = scenario.ledgers.stockMovements.find(
    (candidate) =>
      candidate.documentId === transfer.documentId && candidate.movementType === movementType,
  )
  if (movement === undefined) {
    throw new Error(`Missing ${movementType} movement for transfer ${transfer.documentId}`)
  }
  return movement
}

function findTransferBalance(warehouseId: string): InventoryBalance {
  const materialId = transfer.lines[0]?.material.materialId
  const balance = scenario.ledgers.balances.find(
    (candidate) => candidate.warehouseId === warehouseId && candidate.materialId === materialId,
  )
  if (balance === undefined) {
    throw new Error(`Missing transfer balance for warehouse ${warehouseId}`)
  }
  return balance
}

function transferDetailPath() {
  return ROUTE_PATHS.documentTransferDetail.replace(':documentId', transfer.documentId)
}

function movementDetailPath(movement: StockMovement) {
  return ROUTE_PATHS.inventoryMovementDetail.replace(':movementId', movement.id)
}

function balanceDetailPath(balance: InventoryBalance) {
  return ROUTE_PATHS.inventoryBalanceDetail.replace(':balanceId', balance.id)
}

async function navigate(router: ReturnType<typeof createMemoryRouter>, path: string) {
  await act(async () => {
    await router.navigate(path)
  })
}

async function expectMovementDetail(
  movement: StockMovement,
  movementTypeLabel: string,
  formattedDelta: string,
) {
  expect(await screen.findByRole('heading', { name: 'تفاصيل حركة المخزون' })).toBeInTheDocument()
  expect(screen.getByText(movement.warehouseName)).toBeInTheDocument()
  expect(screen.getByText(movementTypeLabel)).toBeInTheDocument()
  expect(screen.getByText(formattedDelta)).toBeInTheDocument()
  expect(screen.getByText(movement.documentReferenceNumber)).toBeInTheDocument()
  // The movement detail page never prints raw document/line/movement GUIDs
  // (see stock-movement-detail-page.tsx); the document id is carried only by
  // the transfer-document link href, for both transfer legs.
  expect(screen.getByRole('link', { name: 'عرض المستند' })).toHaveAttribute(
    'href',
    ROUTE_PATHS.documentTransferDetail.replace(':documentId', movement.documentId),
  )
  expect(screen.queryByText(movement.documentId)).not.toBeInTheDocument()
  expect(screen.queryByText(movement.lineId)).not.toBeInTheDocument()
  expect(screen.queryByText(movement.id)).not.toBeInTheDocument()
}

async function expectBalanceDetail(balance: InventoryBalance, formattedQuantity: string) {
  expect(await screen.findByRole('heading', { name: 'تفاصيل الرصيد' })).toBeInTheDocument()
  expect(screen.getByText(balance.warehouseName)).toBeInTheDocument()
  expect(screen.getByText(balance.materialNameAr)).toBeInTheDocument()
  expect(screen.getByText(formattedQuantity)).toBeInTheDocument()
  expect(screen.getByText(balance.id.slice(0, 8) + '…')).toBeInTheDocument()
}
