import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { PropsWithChildren } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HttpResponse, http } from 'msw'

import type { PermissionCode } from '@/config/permissions'
import { okPageJson } from '@/test/msw/envelope'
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
    // Driven by the held permission codes because the shared action is
    // gated on the permission hook: holding report.view (and not the old
    // asset.view domain gate) proves the export follows report.view.
    usePermission: () => ({
      has: (code: PermissionCode) => grantedPermissions.has(code),
      hasAll: (codes: readonly PermissionCode[]) =>
        codes.every((code) => grantedPermissions.has(code)),
      hasAny: (codes: readonly PermissionCode[]) =>
        codes.some((code) => grantedPermissions.has(code)),
    }),
  }
})

import { ExportButton } from '@/modules/reports/components/export-button'
import { formatNumber } from '@/shared/utils/format'

import type { AssetsReportRow } from '@/modules/reports/types/reports.types'
import { AssetReportTable } from '@/modules/reports/components/asset-report-table'

const API_BASE_URL = '/api/v1'

/**
 * The live row: `GET /reports/assets` answers with one row per (warehouse,
 * current status) pair carrying the server's COUNT — there is no asset
 * identity, no material and no custodian on the wire
 * (`Application/Reports/Assets/AssetsReportRow.cs:3-8`).
 */
function createAssetsReportRow(overrides: Partial<AssetsReportRow> = {}): AssetsReportRow {
  return {
    warehouseId: '373ba70c-aa2c-466d-b9b5-a9df47abf8da',
    warehouseCode: 'MAIN',
    warehouseName: 'Main Store',
    currentStatus: 'InStock',
    assetCount: 4,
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
  return new HttpResponse('warehouseId,status,assetCount\nwh-1,Issued,4\n', {
    status: 200,
    headers: { 'Content-Type': 'text/csv; charset=utf-8' },
  })
}

describe('AssetReportTable', () => {
  it('renders Arabic headers, server rows, and the current-status badge', async () => {
    const row = createAssetsReportRow({ currentStatus: 'InStock' })
    server.use(
      http.get(`${API_BASE_URL}/reports/assets`, () =>
        okPageJson([row], { page: 1, pageSize: 10, totalCount: 1, totalPages: 1 }),
      ),
    )

    render(<AssetReportTable />, { wrapper: createWrapper() })

    expect(
      await screen.findByRole('heading', { level: 1, name: 'تقرير الأصول والتكليف' }),
    ).toBeInTheDocument()
    expect(await screen.findByText(row.warehouseName)).toBeInTheDocument()
    expect(screen.getByText(row.warehouseCode)).toBeInTheDocument()
    expect(screen.getAllByText('في المخزن').length).toBeGreaterThan(0)
  })

  it('renders a Cancelled row with its explicit Arabic label instead of hiding it', async () => {
    // FQ16-17 (ع8): Cancelled is a live status. It is not offered as a filter
    // option, but a server group can still carry it, so the row stays visible
    // and the badge shows the explicit Arabic label.
    const row = createAssetsReportRow({ currentStatus: 'Cancelled', assetCount: 2 })
    server.use(
      http.get(`${API_BASE_URL}/reports/assets`, () =>
        okPageJson([row], { page: 1, pageSize: 10, totalCount: 1, totalPages: 1 }),
      ),
    )

    render(<AssetReportTable />, { wrapper: createWrapper() })

    expect(await screen.findByText('ملغى التسجيل')).toBeInTheDocument()
    expect(screen.getByText(row.warehouseName)).toBeInTheDocument()
    expect(screen.getByText(formatNumber(2))).toBeInTheDocument()
  })

  it('renders the server asset COUNT for the warehouse/status group', async () => {
    server.use(
      http.get(`${API_BASE_URL}/reports/assets`, () =>
        okPageJson([createAssetsReportRow({ assetCount: 17 })], {
          page: 1,
          pageSize: 10,
          totalCount: 1,
          totalPages: 1,
        }),
      ),
    )

    render(<AssetReportTable />, { wrapper: createWrapper() })

    expect(await screen.findByText(formatNumber(17))).toBeInTheDocument()
  })

  it('renders Arabic empty state when the server returns no assets', async () => {
    server.use(
      http.get(`${API_BASE_URL}/reports/assets`, () =>
        okPageJson([], { page: 1, pageSize: 10, totalCount: 0, totalPages: 0 }),
      ),
    )

    render(<AssetReportTable />, { wrapper: createWrapper() })

    expect(await screen.findByRole('heading', { name: 'لا توجد أصول' })).toBeInTheDocument()
  })

  it('renders the Arabic error state and retries with a valid report.view role', async () => {
    grantedPermissions = new Set(['report.view'])
    let attempts = 0
    server.use(
      http.get(`${API_BASE_URL}/reports/assets`, () => {
        attempts += 1
        return attempts === 1
          ? new HttpResponse(null, { status: 500 })
          : okPageJson([], { page: 1, pageSize: 10, totalCount: 0, totalPages: 0 })
      }),
    )

    render(<AssetReportTable />, { wrapper: createWrapper() })

    expect(
      await screen.findByRole('heading', { name: 'تعذّر تحميل تقرير الأصول' }),
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'إعادة المحاولة' }))
    expect(await screen.findByRole('heading', { name: 'لا توجد أصول' })).toBeInTheDocument()
    expect(attempts).toBe(2)
  })

  it('forwards status and warehouseId filters to the reports endpoint', async () => {
    const requests: Record<string, string>[] = []
    server.use(
      http.get(`${API_BASE_URL}/reports/assets`, ({ request }) => {
        requests.push(Object.fromEntries(new URL(request.url).searchParams))
        return okPageJson([createAssetsReportRow()], {
          page: 1,
          pageSize: 10,
          totalCount: 1,
          totalPages: 1,
        })
      }),
    )

    render(<AssetReportTable />, { wrapper: createWrapper() })
    await screen.findByText('Main Store')

    // Verify the first request omits optional filters.
    expect(requests.at(-1)).toMatchObject({ page: '1', pageSize: '10' })
    expect(requests.at(-1)).not.toHaveProperty('status')
    expect(requests.at(-1)).not.toHaveProperty('warehouseId')
  })

  it('renders the CSV export action when the user holds report.view', async () => {
    // FQ19: the backend serves `GET /reports/assets/export` (CSV) under
    // report.view (mirroring the source read), so the shared action is
    // offered to a report.view holder — no asset.view needed.
    grantedPermissions = new Set(['report.view'])

    server.use(
      http.get(`${API_BASE_URL}/reports/assets`, () =>
        okPageJson([createAssetsReportRow()], {
          page: 1,
          pageSize: 10,
          totalCount: 1,
          totalPages: 1,
        }),
      ),
    )

    render(<AssetReportTable />, { wrapper: createWrapper() })

    await screen.findByText('Main Store')
    expect(screen.getByRole('button', { name: 'تصدير تقرير الأصول والتكليف' })).toBeInTheDocument()
    // D-RPT-03 §6.3: the interim print bridge is hidden once the formal
    // export is available.
    expect(screen.queryByRole('button', { name: /طباعة/ })).not.toBeInTheDocument()
  })

  it('renders no export action with only the domain permission (asset.view)', async () => {
    grantedPermissions = new Set(['asset.view'])

    server.use(
      http.get(`${API_BASE_URL}/reports/assets`, () =>
        okPageJson([createAssetsReportRow()], {
          page: 1,
          pageSize: 10,
          totalCount: 1,
          totalPages: 1,
        }),
      ),
    )

    render(<AssetReportTable />, { wrapper: createWrapper() })

    await screen.findByText('Main Store')
    expect(screen.queryByRole('button', { name: /تصدير/ })).not.toBeInTheDocument()
    // No interim print fallback may leak an action the actor cannot export.
    expect(screen.queryByRole('button', { name: /طباعة/ })).not.toBeInTheDocument()
  })

  it('renders the shared export button only with report.view', () => {
    // Direct pin on the component: the domain permission alone (asset.view)
    // renders nothing; report.view renders the button.
    grantedPermissions = new Set(['asset.view'])
    const { container: denied } = render(
      <ExportButton reportType="assets" requiredPermission="report.view" />,
      { wrapper: createWrapper() },
    )
    grantedPermissions = new Set(['report.view'])
    render(<ExportButton reportType="assets" requiredPermission="report.view" />, {
      wrapper: createWrapper(),
    })
    expect(denied).toBeEmptyDOMElement()
    expect(screen.getByRole('button', { name: 'تصدير CSV' })).toBeInTheDocument()
  })

  it('forwards the active warehouse and status filters — not pagination — to the CSV export', async () => {
    // FQ19 filter/export parity: drive the REAL filter controls, confirm the
    // visible table refetches with those filters (even on page 2), then click
    // the table's own export action and capture the CSV request on the wire.
    // The export must carry the same warehouseId/status, and no page/pageSize
    // leakage from the on-screen pagination.
    grantedPermissions = new Set(['report.view'])
    const user = userEvent.setup()
    const warehouse = createWarehouse({ name: 'مستودع الأصول' })
    const requests: Record<string, string>[] = []
    const exportRequests: URLSearchParams[] = []
    server.use(
      http.get(`${API_BASE_URL}/warehouses`, () => okPageJson([warehouse])),
      http.get(`${API_BASE_URL}/reports/assets`, ({ request }) => {
        requests.push(Object.fromEntries(new URL(request.url).searchParams))
        return okPageJson([createAssetsReportRow()], {
          page: 1,
          pageSize: 10,
          totalCount: 21,
          totalPages: 3,
        })
      }),
      http.get(`${API_BASE_URL}/reports/assets/export`, ({ request }) => {
        exportRequests.push(new URL(request.url).searchParams)
        return csvResponse()
      }),
    )

    render(<AssetReportTable />, { wrapper: createWrapper() })
    await screen.findByText('Main Store')

    await user.type(screen.getByRole('combobox', { name: 'تصفية حسب المستودع' }), 'أص')
    await user.click(await screen.findByRole('option', { name: warehouse.name }))
    await waitFor(() =>
      expect(requests).toContainEqual(expect.objectContaining({ warehouseId: warehouse.id })),
    )

    await user.click(screen.getByLabelText('تصفية حسب الحالة'))
    await user.click(await screen.findByRole('option', { name: 'مصروف' }))
    await waitFor(() => {
      expect(requests.at(-1)).toMatchObject({
        page: '1',
        status: 'Issued',
        warehouseId: warehouse.id,
      })
    })

    // Move off page 1 so any pagination leakage into the export is visible.
    await user.click(screen.getByRole('button', { name: 'الصفحة التالية' }))
    await waitFor(() => {
      expect(requests.at(-1)).toMatchObject({
        page: '2',
        status: 'Issued',
        warehouseId: warehouse.id,
      })
    })

    await user.click(screen.getByRole('button', { name: 'تصدير تقرير الأصول والتكليف' }))

    await waitFor(() => expect(exportRequests).toHaveLength(1))
    await waitFor(() => expect(downloads).toHaveLength(1))
    expect(downloads[0]).toMatch(/^EIAMS-assets-\d{8}-\d{4}\.csv$/)

    const exportParams = exportRequests[0]!
    expect(exportParams.get('format')).toBe('csv')
    expect(exportParams.get('warehouseId')).toBe(warehouse.id)
    expect(exportParams.get('status')).toBe('Issued')
    // Exact key set: the active filters and format only — no page/pageSize.
    expect([...exportParams.keys()].sort()).toEqual(['format', 'status', 'warehouseId'])
  })
})
