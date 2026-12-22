import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { PropsWithChildren } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HttpResponse, http } from 'msw'

import type { PermissionCode } from '@/config/permissions'
import type { InventoryReportRow } from '@/modules/reports/types/reports.types'
import { okPageJson } from '@/test/msw/envelope'
import { createWarehouse } from '@/test/msw/factories'
import { server } from '@/test/msw/server'

const activeScope = vi.hoisted(() => ({
  key: { kind: 'enterprise' as const } as { kind: 'enterprise' } | undefined,
}))

vi.mock('@/modules/auth/hooks/use-active-scope-context', () => ({
  useActiveScopeContext: () => ({ activeScopeCacheKey: activeScope.key }),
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

import { InventoryBalanceReportTable } from '@/modules/reports/components/inventory-balance-report-table'

const API_BASE_URL = '/api/v1'

function createReportRow(overrides: Partial<InventoryReportRow> = {}): InventoryReportRow {
  return {
    materialId: '11111111-1111-4111-8111-111111111111',
    materialCode: 'IT-HW-PC-001',
    materialNameAr: 'حاسوب مكتبي',
    totalQuantity: 10,
    warehouseCount: 2,
    lastUpdatedUtc: '2026-08-21T10:00:00.000Z',
    ...overrides,
  }
}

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
  grantedPermissions = new Set()
})

function csvResponse() {
  return new HttpResponse('materialCode,totalQuantity\nIT-HW-PC-001,10\n', {
    status: 200,
    headers: { 'Content-Type': 'text/csv; charset=utf-8' },
  })
}

describe('InventoryBalanceReportTable', () => {
  it('renders Arabic per-material summary headers and server rows', async () => {
    const row = createReportRow()
    server.use(
      http.get(`${API_BASE_URL}/reports/inventory`, () =>
        okPageJson([row], { page: 1, pageSize: 10, totalCount: 1, totalPages: 1 }),
      ),
    )

    render(<InventoryBalanceReportTable />, { wrapper: createWrapper() })

    expect(
      await screen.findByRole('heading', { level: 1, name: 'تقرير أرصدة المخزون' }),
    ).toBeInTheDocument()
    expect(await screen.findByText(row.materialCode)).toBeInTheDocument()
    expect(screen.getByText(row.materialNameAr)).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'عدد المستودعات' })).toBeInTheDocument()
  })

  it('forwards the controller page parameter and resets it after a search change', async () => {
    const user = userEvent.setup()
    const requests: Record<string, string>[] = []
    server.use(
      http.get(`${API_BASE_URL}/reports/inventory`, ({ request }) => {
        requests.push(Object.fromEntries(new URL(request.url).searchParams))
        return okPageJson([createReportRow()], {
          page: 1,
          pageSize: 10,
          totalCount: 21,
          totalPages: 3,
        })
      }),
    )

    render(<InventoryBalanceReportTable />, { wrapper: createWrapper() })
    await screen.findByText('حاسوب مكتبي')

    await user.click(screen.getByRole('button', { name: 'الصفحة التالية' }))
    await waitFor(() => expect(requests.at(-1)?.['page']).toBe('2'))

    fireEvent.change(screen.getByRole('searchbox', { name: 'بحث' }), {
      target: { value: 'حاسوب' },
    })

    await waitFor(() => {
      const last = requests.at(-1)
      expect(last).toMatchObject({ page: '1', search: 'حاسوب' })
    })
  })

  it('renders an empty Arabic state when the server returns no rows', async () => {
    server.use(
      http.get(`${API_BASE_URL}/reports/inventory`, () =>
        okPageJson([], { page: 1, pageSize: 10, totalCount: 0, totalPages: 0 }),
      ),
    )

    render(<InventoryBalanceReportTable />, { wrapper: createWrapper() })

    expect(await screen.findByRole('heading', { name: 'لا توجد أرصدة مخزون' })).toBeInTheDocument()
  })

  it('offers the formal export and no interim print to a report.view holder', async () => {
    grantedPermissions = new Set(['report.view'])
    server.use(
      http.get(`${API_BASE_URL}/reports/inventory`, () =>
        okPageJson([createReportRow()], { page: 1, pageSize: 10, totalCount: 1, totalPages: 1 }),
      ),
    )

    render(<InventoryBalanceReportTable />, { wrapper: createWrapper() })

    await screen.findByText('حاسوب مكتبي')
    expect(screen.getByRole('button', { name: 'تصدير تقرير أرصدة المخزون' })).toBeInTheDocument()
    // D-RPT-03 §6.3: interim print is hidden once the formal export is live.
    expect(screen.queryByRole('button', { name: /طباعة/ })).not.toBeInTheDocument()
  })

  it('does not leak print controls to a domain-only holder', async () => {
    grantedPermissions = new Set(['inventory.view'])
    server.use(
      http.get(`${API_BASE_URL}/reports/inventory`, () =>
        okPageJson([createReportRow()], { page: 1, pageSize: 10, totalCount: 1, totalPages: 1 }),
      ),
    )

    render(<InventoryBalanceReportTable />, { wrapper: createWrapper() })

    await screen.findByText('حاسوب مكتبي')
    expect(screen.queryByRole('button', { name: /تصدير/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /طباعة/ })).not.toBeInTheDocument()
  })

  it('renders an Arabic error state and supports retry on 500', async () => {
    let attempts = 0
    server.use(
      http.get(`${API_BASE_URL}/reports/inventory`, () => {
        attempts += 1
        return attempts === 1
          ? new HttpResponse(null, { status: 500 })
          : okPageJson([], { page: 1, pageSize: 10, totalCount: 0, totalPages: 0 })
      }),
    )

    render(<InventoryBalanceReportTable />, { wrapper: createWrapper() })

    expect(
      await screen.findByRole('heading', { name: 'تعذّر تحميل تقرير أرصدة المخزون' }),
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'إعادة المحاولة' }))
    expect(await screen.findByRole('heading', { name: 'لا توجد أرصدة مخزون' })).toBeInTheDocument()
    expect(attempts).toBe(2)
  })

  it('forwards the active search and warehouse filters — not pagination — to the CSV export', async () => {
    // FQ19 filter/export parity: drive the REAL search box and warehouse
    // picker, confirm the visible table refetches with those filters (even on
    // page 2), then click the table's own export action and capture the CSV
    // request on the wire. The export must carry the same search/warehouseId,
    // and no page/pageSize leakage from the on-screen pagination.
    grantedPermissions = new Set(['report.view'])
    const user = userEvent.setup()
    const warehouse = createWarehouse({ name: 'مستودع الأصول' })
    const requests: Record<string, string>[] = []
    const exportRequests: URLSearchParams[] = []
    server.use(
      http.get(`${API_BASE_URL}/warehouses`, () => okPageJson([warehouse])),
      http.get(`${API_BASE_URL}/reports/inventory`, ({ request }) => {
        requests.push(Object.fromEntries(new URL(request.url).searchParams))
        return okPageJson([createReportRow()], {
          page: 1,
          pageSize: 10,
          totalCount: 21,
          totalPages: 3,
        })
      }),
      http.get(`${API_BASE_URL}/reports/inventory/export`, ({ request }) => {
        exportRequests.push(new URL(request.url).searchParams)
        return csvResponse()
      }),
    )

    render(<InventoryBalanceReportTable />, { wrapper: createWrapper() })
    await screen.findByText('حاسوب مكتبي')

    fireEvent.change(screen.getByRole('searchbox', { name: 'بحث' }), {
      target: { value: 'حاسوب' },
    })
    await waitFor(() => {
      expect(requests.at(-1)).toMatchObject({ page: '1', search: 'حاسوب' })
    })

    await user.type(screen.getByRole('combobox', { name: 'تصفية حسب المستودع' }), 'أص')
    await user.click(await screen.findByRole('option', { name: warehouse.name }))
    await waitFor(() => {
      expect(requests.at(-1)).toMatchObject({
        warehouseId: warehouse.id,
        search: 'حاسوب',
      })
    })

    // Move off page 1 so any pagination leakage into the export is visible.
    await user.click(screen.getByRole('button', { name: 'الصفحة التالية' }))
    await waitFor(() => {
      expect(requests.at(-1)).toMatchObject({
        page: '2',
        search: 'حاسوب',
        warehouseId: warehouse.id,
      })
    })

    await user.click(screen.getByRole('button', { name: 'تصدير تقرير أرصدة المخزون' }))

    await waitFor(() => expect(exportRequests).toHaveLength(1))
    await waitFor(() => expect(downloads).toHaveLength(1))
    expect(downloads[0]).toMatch(/^EIAMS-inventory-\d{8}-\d{4}\.csv$/)

    const exportParams = exportRequests[0]!
    expect(exportParams.get('format')).toBe('csv')
    expect(exportParams.get('search')).toBe('حاسوب')
    expect(exportParams.get('warehouseId')).toBe(warehouse.id)
    // Exact key set: the active filters and format only — no page/pageSize.
    expect([...exportParams.keys()].sort()).toEqual(['format', 'search', 'warehouseId'])
  })
})
