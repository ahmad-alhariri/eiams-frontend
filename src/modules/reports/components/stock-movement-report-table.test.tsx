import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { PropsWithChildren } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { http } from 'msw'

import type { PermissionCode } from '@/config/permissions'
import { csvResponse, okPageJson } from '@/test/msw/envelope'
import { createWarehouse } from '@/test/msw/factories'
import { server } from '@/test/msw/server'

const activeScope = vi.hoisted(() => ({
  key: { kind: 'enterprise' as const } as { kind: 'enterprise' },
}))

const movementsQuery = vi.hoisted(() => ({
  data: undefined as
    | {
        items: ReadonlyArray<Record<string, unknown>>
        meta: {
          page: number
          pageIndex: number
          pageSize: number
          itemCount: number
          totalItems: number
          totalCount: number
          totalPages: number
          hasNextPage: boolean
          hasPreviousPage: boolean
        }
      }
    | undefined,
  isLoading: false,
  isError: false,
}))

// The inventory ledger hook is stubbed in this suite (the hook itself is
// covered in the inventory module), so the table's read arguments are
// observed here instead of on the wire.
const movementReads = vi.hoisted(() => ({ queries: [] as unknown[] }))

vi.mock('@/modules/auth/hooks/use-active-scope-context', () => ({
  useActiveScopeContext: () => ({ activeScopeCacheKey: activeScope.key }),
}))
vi.mock('@/modules/inventory/hooks/use-inventory-queries', () => ({
  useStockMovementsQuery: (query: unknown) => {
    movementReads.queries.push(query)
    return movementsQuery
  },
}))

let grantedPermissions: ReadonlySet<PermissionCode> = new Set()

vi.mock('@/modules/auth/hooks/use-permission', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/modules/auth/hooks/use-permission')>()
  return {
    ...actual,
    usePermission: () => ({
      has: (code: PermissionCode) => grantedPermissions.has(code),
      hasAll: (codes: readonly PermissionCode[]) =>
        codes.every((code) => grantedPermissions.has(code)),
      hasAny: (codes: readonly PermissionCode[]) =>
        codes.some((code) => grantedPermissions.has(code)),
    }),
  }
})

import { formatArabicDate } from '@/shared/ui/calendar-utils'

import { StockMovementReportTable } from '@/modules/reports/components/stock-movement-report-table'

const API_BASE_URL = '/api/v1'

function createWrapper() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return function QueryWrapper({ children }: PropsWithChildren) {
    return (
      <MemoryRouter>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </MemoryRouter>
    )
  }
}

const downloads: string[] = []
let anchorClickSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  downloads.length = 0
  URL.createObjectURL = vi.fn((): string => 'blob:mock-export-url')
  URL.revokeObjectURL = vi.fn()
  anchorClickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloads.push(this.download)
  })
})

afterEach(() => {
  anchorClickSpy.mockRestore()
  activeScope.key = { kind: 'enterprise' }
  movementsQuery.data = undefined
  movementsQuery.isLoading = false
  movementsQuery.isError = false
  grantedPermissions = new Set()
  movementReads.queries.length = 0
})

/**
 * The stock-movement report reuses the existing inventory movement ledger
 * (D-RPT-01 §"V1 contract matrix"). The underlying read query
 * (`useStockMovementsQuery`) is exhaustively tested in the inventory
 * module's own Vitest suite. This report-level test stubs the hook to
 * assert only the report surface's contract-binding behavior:
 *   - Arabic page title.
 *   - Arabic empty state when the underlying query returns no rows.
 *   - Arabic error state when the underlying query errors.
 */
describe('StockMovementReportTable', () => {
  it('renders the Arabic page title', () => {
    render(<StockMovementReportTable />, { wrapper: createWrapper() })
    expect(
      screen.getByRole('heading', { level: 1, name: 'تقرير حركات المخزون' }),
    ).toBeInTheDocument()

    expect(document.querySelector('input[type="datetime-local"]')).toBeNull()
    expect(screen.getByRole('button', { name: 'تصفية حسب تاريخ البداية' })).toBeInTheDocument()
  })

  it('renders the Arabic empty state when the underlying query returns no rows', () => {
    // The stub mirrors the REAL hook's page shape
    // (`StockMovementPage` → `{ items, meta }`), which is what the inventory
    // module's own pages read.
    movementsQuery.data = {
      items: [],
      meta: {
        page: 1,
        pageIndex: 1,
        pageSize: 10,
        itemCount: 0,
        totalItems: 0,
        totalCount: 0,
        totalPages: 0,
        hasNextPage: false,
        hasPreviousPage: false,
      },
    }
    render(<StockMovementReportTable />, { wrapper: createWrapper() })
    expect(screen.getByRole('heading', { name: 'لا توجد حركات' })).toBeInTheDocument()
  })

  it('renders the Arabic error state when the underlying query errors', () => {
    movementsQuery.isError = true
    render(<StockMovementReportTable />, { wrapper: createWrapper() })
    expect(
      screen.getByRole('heading', { name: 'تعذّر تحميل تقرير حركات المخزون' }),
    ).toBeInTheDocument()
  })

  it('offers the formal export and no interim print to an inventory.view holder', () => {
    // The movement ledger export mirrors the inventory read
    // (D-INV-READ-01 / D-RPT-03 addendum), so inventory.view is sufficient —
    // report.view is NOT required here.
    grantedPermissions = new Set(['inventory.view'])

    render(<StockMovementReportTable />, { wrapper: createWrapper() })

    expect(screen.getByRole('button', { name: 'تصدير تقرير حركات المخزون' })).toBeInTheDocument()
    // D-RPT-03 §6.3: interim print is hidden once the formal export is live.
    expect(screen.queryByRole('button', { name: /طباعة/ })).not.toBeInTheDocument()
  })

  it('keeps the movement export independent of report.view and leaks no print fallback', () => {
    grantedPermissions = new Set(['report.view'])

    render(<StockMovementReportTable />, { wrapper: createWrapper() })

    expect(screen.queryByRole('button', { name: /تصدير/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /طباعة/ })).not.toBeInTheDocument()
  })

  it('forwards the active warehouse, movement-type and date filters — not pagination — to the CSV export', async () => {
    // FQ19 filter/export parity: the table read is observed through the
    // stubbed ledger hook (the hook itself is covered in the inventory
    // module), while the export goes through the REAL ExportButton/transport
    // and is captured on the wire. The export must carry the same filters as
    // the visible table and no page/pageSize from the on-screen pagination.
    grantedPermissions = new Set(['inventory.view'])
    const user = userEvent.setup()
    const warehouse = createWarehouse()
    const exportRequests: URLSearchParams[] = []
    movementsQuery.data = {
      items: [],
      meta: {
        page: 1,
        pageIndex: 1,
        pageSize: 10,
        itemCount: 0,
        totalItems: 21,
        totalCount: 21,
        totalPages: 3,
        hasNextPage: true,
        hasPreviousPage: false,
      },
    }
    server.use(
      http.get(`${API_BASE_URL}/warehouses`, () => okPageJson([warehouse])),
      http.get(`${API_BASE_URL}/inventory/movements/export`, ({ request }) => {
        exportRequests.push(new URL(request.url).searchParams)
        return csvResponse('movementType,quantityDelta\n')
      }),
    )

    render(<StockMovementReportTable />, { wrapper: createWrapper() })
    await screen.findByRole('heading', { name: 'تقرير حركات المخزون' })

    await user.type(screen.getByRole('combobox', { name: 'تصفية حسب المستودع' }), 'مرك')
    await user.click(await screen.findByRole('option', { name: warehouse.name }))
    await waitFor(() =>
      expect(movementReads.queries.at(-1)).toMatchObject({ warehouseId: warehouse.id, page: 1 }),
    )

    await user.click(screen.getByLabelText('تصفية حسب نوع الحركة'))
    await user.click(await screen.findByRole('option', { name: 'صرف' }))
    await waitFor(() =>
      expect(movementReads.queries.at(-1)).toMatchObject({
        warehouseId: warehouse.id,
        movementType: 'Issue',
        page: 1,
      }),
    )

    const today = new Date()
    const fromDate = new Date(today.getFullYear(), today.getMonth(), 15)
    await user.click(screen.getByRole('button', { name: 'تصفية حسب تاريخ البداية' }))
    await user.click(screen.getByRole('button', { name: formatArabicDate(fromDate) }))
    await waitFor(() =>
      expect(movementReads.queries.at(-1)).toMatchObject({
        warehouseId: warehouse.id,
        movementType: 'Issue',
        fromUtc: fromDate.toISOString(),
      }),
    )

    // Move off page 1 so any pagination leakage into the export is visible.
    await user.click(screen.getByRole('button', { name: 'الصفحة التالية' }))
    await waitFor(() =>
      expect(movementReads.queries.at(-1)).toMatchObject({
        page: 2,
        warehouseId: warehouse.id,
        movementType: 'Issue',
        fromUtc: fromDate.toISOString(),
      }),
    )

    await user.click(screen.getByRole('button', { name: 'تصدير تقرير حركات المخزون' }))

    await waitFor(() => expect(exportRequests).toHaveLength(1))
    await waitFor(() => expect(downloads).toHaveLength(1))
    expect(downloads[0]).toMatch(/^EIAMS-movements-\d{8}-\d{4}\.csv$/)

    const exportParams = exportRequests[0]!
    expect(exportParams.get('format')).toBe('csv')
    expect(exportParams.get('warehouseId')).toBe(warehouse.id)
    expect(exportParams.get('movementType')).toBe('Issue')
    expect(exportParams.get('fromUtc')).toBe(fromDate.toISOString())
    // Exact key set: the active filters and format only — no page/pageSize.
    expect([...exportParams.keys()].sort()).toEqual([
      'format',
      'fromUtc',
      'movementType',
      'warehouseId',
    ])
  })
})
