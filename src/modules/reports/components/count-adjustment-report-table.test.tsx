import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { PropsWithChildren } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HttpResponse, http } from 'msw'

import type { PermissionCode } from '@/config/permissions'
import { csvResponse, okPageJson } from '@/test/msw/envelope'
import { createWarehouse } from '@/test/msw/factories'
import { server } from '@/test/msw/server'

const activeScope = vi.hoisted(() => ({
  key: { kind: 'enterprise' as const } as { kind: 'enterprise' },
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

import { formatNumber } from '@/shared/utils/format'
import { formatArabicDate } from '@/shared/ui/calendar-utils'

import type { CountAdjustmentsReportRow } from '@/modules/reports/types/reports.types'
import { CountAdjustmentReportTable } from '@/modules/reports/components/count-adjustment-report-table'

const API_BASE_URL = '/api/v1'

/**
 * The live row: `GET /reports/count-adjustments` answers with one row per
 * warehouse, aggregating the counts and the adjustments of that warehouse
 * inside the requested date window
 * (`Application/Reports/CountAdjustments/CountAdjustmentsReportRow.cs:3-13`).
 * There is no adjustment document, no count reference and no purpose on the
 * wire — only the server's counters and sums.
 */
function createCountAdjustmentsReportRow(
  overrides: Partial<CountAdjustmentsReportRow> = {},
): CountAdjustmentsReportRow {
  return {
    warehouseId: '373ba70c-aa2c-466d-b9b5-a9df47abf8da',
    warehouseCode: 'MAIN',
    warehouseName: 'Main Store',
    countCount: 13,
    closedCountCount: 7,
    varianceLineCount: 3,
    netVariance: -41,
    adjustmentCount: 24,
    postedAdjustmentCount: 8,
    adjustmentDifference: 20,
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

describe('CountAdjustmentReportTable', () => {
  it('renders Arabic headers and the server counters for the warehouse', async () => {
    const row = createCountAdjustmentsReportRow()
    server.use(
      http.get(`${API_BASE_URL}/reports/count-adjustments`, () =>
        okPageJson([row], { page: 1, pageSize: 10, totalCount: 1, totalPages: 1 }),
      ),
    )

    render(<CountAdjustmentReportTable />, { wrapper: createWrapper() })

    expect(
      await screen.findByRole('heading', { level: 1, name: 'تقرير الجرد والتسويات' }),
    ).toBeInTheDocument()
    expect(await screen.findByText(row.warehouseName)).toBeInTheDocument()
    expect(screen.getByText(row.warehouseCode)).toBeInTheDocument()
    // The server's counters — the client renders them, it never recomputes them.
    expect(screen.getByText(formatNumber(row.countCount))).toBeInTheDocument()
    expect(screen.getByText(formatNumber(row.closedCountCount))).toBeInTheDocument()
    expect(screen.getByText(formatNumber(row.adjustmentCount))).toBeInTheDocument()
    expect(screen.getByText(formatNumber(row.postedAdjustmentCount))).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'صافي الفروقات' })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'فرق التسويات' })).toBeInTheDocument()
  })

  it('forwards the documented warehouse and date filters verbatim', async () => {
    const requests: Record<string, string>[] = []
    server.use(
      http.get(`${API_BASE_URL}/reports/count-adjustments`, ({ request }) => {
        requests.push(Object.fromEntries(new URL(request.url).searchParams))
        return okPageJson([], { page: 1, pageSize: 10, totalCount: 0, totalPages: 0 })
      }),
    )

    render(<CountAdjustmentReportTable />, { wrapper: createWrapper() })

    await screen.findByRole('heading', { name: 'تقرير الجرد والتسويات' })

    const last = requests.at(-1) ?? {}
    expect(last).toMatchObject({ page: '1', pageSize: '10' })
    // Date and warehouse filters must not be forwarded when the user has
    // not set them (no fabricated defaults, per D-RPT-01 §"Filters and pagination").
    expect(last).not.toHaveProperty('warehouseId')
    expect(last).not.toHaveProperty('fromUtc')
    expect(last).not.toHaveProperty('toUtc')
  })

  it('uses the Arabic DatePicker instead of native datetime-local and keeps the wire contract', async () => {
    const user = userEvent.setup()
    const requests: Record<string, string>[] = []
    server.use(
      http.get(`${API_BASE_URL}/reports/count-adjustments`, ({ request }) => {
        requests.push(Object.fromEntries(new URL(request.url).searchParams))
        return okPageJson([])
      }),
    )

    render(<CountAdjustmentReportTable />, { wrapper: createWrapper() })
    await screen.findByRole('heading', { name: 'تقرير الجرد والتسويات' })

    expect(document.querySelector('input[type="datetime-local"]')).toBeNull()
    expect(screen.getByRole('button', { name: 'تصفية حسب تاريخ البداية' })).toBeInTheDocument()

    const today = new Date()
    const fromDate = new Date(today.getFullYear(), today.getMonth(), 15)
    await user.click(screen.getByRole('button', { name: 'تصفية حسب تاريخ البداية' }))
    await user.click(screen.getByRole('button', { name: formatArabicDate(fromDate) }))

    await waitFor(() =>
      expect(requests.at(-1)).toMatchObject({
        fromUtc: fromDate.toISOString(),
      }),
    )
  })

  it('offers the formal export and no interim print to a report.view holder', async () => {
    grantedPermissions = new Set(['report.view'])
    server.use(
      http.get(`${API_BASE_URL}/reports/count-adjustments`, () =>
        okPageJson([createCountAdjustmentsReportRow()], {
          page: 1,
          pageSize: 10,
          totalCount: 1,
          totalPages: 1,
        }),
      ),
    )

    render(<CountAdjustmentReportTable />, { wrapper: createWrapper() })

    await screen.findByText('Main Store')
    expect(screen.getByRole('button', { name: 'تصدير تقرير الجرد والتسويات' })).toBeInTheDocument()
    // D-RPT-03 §6.3: interim print is hidden once the formal export is live.
    expect(screen.queryByRole('button', { name: /طباعة/ })).not.toBeInTheDocument()
  })

  it('does not leak print controls to a domain-only holder', async () => {
    grantedPermissions = new Set(['inventory.view'])
    server.use(
      http.get(`${API_BASE_URL}/reports/count-adjustments`, () =>
        okPageJson([createCountAdjustmentsReportRow()], {
          page: 1,
          pageSize: 10,
          totalCount: 1,
          totalPages: 1,
        }),
      ),
    )

    render(<CountAdjustmentReportTable />, { wrapper: createWrapper() })

    await screen.findByText('Main Store')
    expect(screen.queryByRole('button', { name: /تصدير/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /طباعة/ })).not.toBeInTheDocument()
  })

  it('renders the Arabic empty state when the server returns no adjustments', async () => {
    server.use(
      http.get(`${API_BASE_URL}/reports/count-adjustments`, () =>
        okPageJson([], { page: 1, pageSize: 10, totalCount: 0, totalPages: 0 }),
      ),
    )

    render(<CountAdjustmentReportTable />, { wrapper: createWrapper() })

    expect(await screen.findByRole('heading', { name: 'لا توجد تسويات' })).toBeInTheDocument()
  })

  it('renders the Arabic error state and retries with a valid report.view role', async () => {
    grantedPermissions = new Set(['report.view'])
    let attempts = 0
    server.use(
      http.get(`${API_BASE_URL}/reports/count-adjustments`, () => {
        attempts += 1
        return attempts === 1
          ? new HttpResponse(null, { status: 500 })
          : okPageJson([], { page: 1, pageSize: 10, totalCount: 0, totalPages: 0 })
      }),
    )

    render(<CountAdjustmentReportTable />, { wrapper: createWrapper() })

    expect(
      await screen.findByRole('heading', { name: 'تعذّر تحميل تقرير الجرد والتسويات' }),
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'إعادة المحاولة' }))
    expect(await screen.findByRole('heading', { name: 'لا توجد تسويات' })).toBeInTheDocument()
    expect(attempts).toBe(2)
  })

  it('forwards the active warehouse and date filters — not pagination — to the CSV export', async () => {
    // FQ19 filter/export parity: drive the REAL warehouse picker and both
    // DatePickers, confirm the visible table refetches with those filters
    // (even on page 2), then click the table's own export action and capture
    // the CSV request on the wire. The export must carry the same
    // warehouseId/fromUtc/toUtc, and no page/pageSize leakage from the
    // on-screen pagination.
    grantedPermissions = new Set(['report.view'])
    const user = userEvent.setup()
    const warehouse = createWarehouse({ name: 'مستودع الجرد' })
    const requests: Record<string, string>[] = []
    const exportRequests: URLSearchParams[] = []
    server.use(
      http.get(`${API_BASE_URL}/warehouses`, () => okPageJson([warehouse])),
      http.get(`${API_BASE_URL}/reports/count-adjustments`, ({ request }) => {
        requests.push(Object.fromEntries(new URL(request.url).searchParams))
        return okPageJson([createCountAdjustmentsReportRow()], {
          page: 1,
          pageSize: 10,
          totalCount: 21,
          totalPages: 3,
        })
      }),
      http.get(`${API_BASE_URL}/reports/count-adjustments/export`, ({ request }) => {
        exportRequests.push(new URL(request.url).searchParams)
        return csvResponse('warehouseId,countCount\nwh-1,13\n')
      }),
    )

    render(<CountAdjustmentReportTable />, { wrapper: createWrapper() })
    await screen.findByText('Main Store')

    await user.type(screen.getByRole('combobox', { name: 'تصفية حسب المستودع' }), 'جرد')
    await user.click(await screen.findByRole('option', { name: warehouse.name }))
    await waitFor(() =>
      expect(requests.at(-1)).toMatchObject({ warehouseId: warehouse.id, page: '1' }),
    )

    const today = new Date()
    const fromDate = new Date(today.getFullYear(), today.getMonth(), 15)
    const toDate = new Date(today.getFullYear(), today.getMonth(), 20)
    await user.click(screen.getByRole('button', { name: 'تصفية حسب تاريخ البداية' }))
    await user.click(screen.getByRole('button', { name: formatArabicDate(fromDate) }))
    await waitFor(() => expect(requests.at(-1)).toMatchObject({ fromUtc: fromDate.toISOString() }))

    await user.click(screen.getByRole('button', { name: 'تصفية حسب تاريخ النهاية' }))
    await user.click(screen.getByRole('button', { name: formatArabicDate(toDate) }))
    await waitFor(() =>
      expect(requests.at(-1)).toMatchObject({
        fromUtc: fromDate.toISOString(),
        toUtc: toDate.toISOString(),
      }),
    )

    // Move off page 1 so any pagination leakage into the export is visible.
    await user.click(screen.getByRole('button', { name: 'الصفحة التالية' }))
    await waitFor(() =>
      expect(requests.at(-1)).toMatchObject({
        page: '2',
        warehouseId: warehouse.id,
        fromUtc: fromDate.toISOString(),
        toUtc: toDate.toISOString(),
      }),
    )

    await user.click(screen.getByRole('button', { name: 'تصدير تقرير الجرد والتسويات' }))

    await waitFor(() => expect(exportRequests).toHaveLength(1))
    await waitFor(() => expect(downloads).toHaveLength(1))
    expect(downloads[0]).toMatch(/^EIAMS-count-adjustments-\d{8}-\d{4}\.csv$/)

    const exportParams = exportRequests[0]!
    expect(exportParams.get('format')).toBe('csv')
    expect(exportParams.get('warehouseId')).toBe(warehouse.id)
    expect(exportParams.get('fromUtc')).toBe(fromDate.toISOString())
    expect(exportParams.get('toUtc')).toBe(toDate.toISOString())
    // Exact key set: the active filters and format only — no page/pageSize.
    expect([...exportParams.keys()].sort()).toEqual(['format', 'fromUtc', 'toUtc', 'warehouseId'])
  })
})
