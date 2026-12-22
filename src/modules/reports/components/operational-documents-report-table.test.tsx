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

import { formatDateTime, formatNumber } from '@/shared/utils/format'
import { formatArabicDate } from '@/shared/ui/calendar-utils'

import type { DocumentsReportRow } from '@/modules/reports/types/reports.types'
import { OperationalDocumentsReportTable } from '@/modules/reports/components/operational-documents-report-table'

const API_BASE_URL = '/api/v1'

/**
 * The live row: `GET /reports/documents` answers with one row per (warehouse,
 * document type, document status) triple carrying the server's COUNT and the
 * newest timestamps of that group
 * (`Application/Reports/Documents/DocumentsReportRow.cs:3-11`). There is no
 * document identity on the wire — no reference number, no paper number, no
 * attachments.
 */
function createDocumentsReportRow(overrides: Partial<DocumentsReportRow> = {}): DocumentsReportRow {
  return {
    warehouseId: '373ba70c-aa2c-466d-b9b5-a9df47abf8da',
    warehouseCode: 'MAIN',
    warehouseName: 'Main Store',
    documentType: 'Receiving',
    documentStatus: 'Posted',
    documentCount: 9,
    latestCreatedAtUtc: '2026-09-01T00:00:00.000Z',
    latestPostedAtUtc: '2026-09-02T00:00:00.000Z',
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

describe('OperationalDocumentsReportTable', () => {
  it('renders the Arabic document-type label, the status badge and the server count', async () => {
    const createdAt = '2026-09-01T00:00:00.000Z'
    const row = createDocumentsReportRow({ latestCreatedAtUtc: createdAt })
    server.use(
      http.get(`${API_BASE_URL}/reports/documents`, () =>
        okPageJson([row], { page: 1, pageSize: 10, totalCount: 1, totalPages: 1 }),
      ),
    )

    render(<OperationalDocumentsReportTable />, { wrapper: createWrapper() })

    expect(
      await screen.findByRole('heading', { level: 1, name: 'تقرير المستندات التشغيلية' }),
    ).toBeInTheDocument()
    expect(await screen.findByText(row.warehouseName)).toBeInTheDocument()
    expect(screen.getByText(row.warehouseCode)).toBeInTheDocument()
    expect(screen.getByText('سند استلام')).toBeInTheDocument()
    expect(screen.getByText('مرحّل')).toBeInTheDocument()
    expect(screen.getByText(formatNumber(row.documentCount))).toBeInTheDocument()
    expect(screen.getByText(formatDateTime(createdAt))).toBeInTheDocument()
  })

  it('renders a placeholder for a group that was never posted', async () => {
    server.use(
      http.get(`${API_BASE_URL}/reports/documents`, () =>
        okPageJson(
          [createDocumentsReportRow({ documentStatus: 'Draft', latestPostedAtUtc: null })],
          { page: 1, pageSize: 10, totalCount: 1, totalPages: 1 },
        ),
      ),
    )

    render(<OperationalDocumentsReportTable />, { wrapper: createWrapper() })

    expect(await screen.findByText('مسودة')).toBeInTheDocument()
    expect(screen.getAllByText('—').length).toBeGreaterThan(0)
  })

  it('does not expose an uncontracted document-type filter', async () => {
    server.use(
      http.get(`${API_BASE_URL}/reports/documents`, () =>
        okPageJson([], { page: 1, pageSize: 10, totalCount: 0, totalPages: 0 }),
      ),
    )

    render(<OperationalDocumentsReportTable />, { wrapper: createWrapper() })

    // The contract binds `documentType`, but this screen offers the warehouse
    // and the date window only — so no type Select may exist.
    expect(screen.queryByRole('combobox', { name: /النوع/ })).not.toBeInTheDocument()
  })

  it('uses the Arabic DatePicker instead of native datetime-local and keeps the wire contract', async () => {
    const user = userEvent.setup()
    const requests: Record<string, string>[] = []
    server.use(
      http.get(`${API_BASE_URL}/reports/documents`, ({ request }) => {
        requests.push(Object.fromEntries(new URL(request.url).searchParams))
        return okPageJson([])
      }),
    )

    render(<OperationalDocumentsReportTable />, { wrapper: createWrapper() })
    await screen.findByRole('heading', { name: 'تقرير المستندات التشغيلية' })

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
      http.get(`${API_BASE_URL}/reports/documents`, () =>
        okPageJson([createDocumentsReportRow()], {
          page: 1,
          pageSize: 10,
          totalCount: 1,
          totalPages: 1,
        }),
      ),
    )

    render(<OperationalDocumentsReportTable />, { wrapper: createWrapper() })

    await screen.findByText('Main Store')
    expect(
      screen.getByRole('button', { name: 'تصدير تقرير المستندات التشغيلية' }),
    ).toBeInTheDocument()
    // D-RPT-03 §6.3: interim print is hidden once the formal export is live.
    expect(screen.queryByRole('button', { name: /طباعة/ })).not.toBeInTheDocument()
  })

  it('does not leak print controls to a domain-only holder', async () => {
    grantedPermissions = new Set(['document.view'])
    server.use(
      http.get(`${API_BASE_URL}/reports/documents`, () =>
        okPageJson([createDocumentsReportRow()], {
          page: 1,
          pageSize: 10,
          totalCount: 1,
          totalPages: 1,
        }),
      ),
    )

    render(<OperationalDocumentsReportTable />, { wrapper: createWrapper() })

    await screen.findByText('Main Store')
    expect(screen.queryByRole('button', { name: /تصدير/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /طباعة/ })).not.toBeInTheDocument()
  })

  it('renders the Arabic empty state when the server returns no documents', async () => {
    server.use(
      http.get(`${API_BASE_URL}/reports/documents`, () =>
        okPageJson([], { page: 1, pageSize: 10, totalCount: 0, totalPages: 0 }),
      ),
    )

    render(<OperationalDocumentsReportTable />, { wrapper: createWrapper() })

    expect(
      await screen.findByRole('heading', { name: 'لا توجد مستندات تشغيلية' }),
    ).toBeInTheDocument()
  })

  it('renders the Arabic error state and retries with a valid report.view role', async () => {
    grantedPermissions = new Set(['report.view'])
    let attempts = 0
    server.use(
      http.get(`${API_BASE_URL}/reports/documents`, () => {
        attempts += 1
        return attempts === 1
          ? new HttpResponse(null, { status: 500 })
          : okPageJson([], { page: 1, pageSize: 10, totalCount: 0, totalPages: 0 })
      }),
    )

    render(<OperationalDocumentsReportTable />, { wrapper: createWrapper() })

    expect(
      await screen.findByRole('heading', { name: 'تعذّر تحميل تقرير المستندات التشغيلية' }),
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'إعادة المحاولة' }))
    expect(
      await screen.findByRole('heading', { name: 'لا توجد مستندات تشغيلية' }),
    ).toBeInTheDocument()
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
    const warehouse = createWarehouse({ name: 'مستودع المستندات' })
    const requests: Record<string, string>[] = []
    const exportRequests: URLSearchParams[] = []
    server.use(
      http.get(`${API_BASE_URL}/warehouses`, () => okPageJson([warehouse])),
      http.get(`${API_BASE_URL}/reports/documents`, ({ request }) => {
        requests.push(Object.fromEntries(new URL(request.url).searchParams))
        return okPageJson([createDocumentsReportRow()], {
          page: 1,
          pageSize: 10,
          totalCount: 21,
          totalPages: 3,
        })
      }),
      http.get(`${API_BASE_URL}/reports/documents/export`, ({ request }) => {
        exportRequests.push(new URL(request.url).searchParams)
        return csvResponse('warehouseId,documentCount\nwh-1,9\n')
      }),
    )

    render(<OperationalDocumentsReportTable />, { wrapper: createWrapper() })
    await screen.findByText('Main Store')

    await user.type(screen.getByRole('combobox', { name: 'تصفية حسب المستودع' }), 'مستند')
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

    await user.click(screen.getByRole('button', { name: 'تصدير تقرير المستندات التشغيلية' }))

    await waitFor(() => expect(exportRequests).toHaveLength(1))
    await waitFor(() => expect(downloads).toHaveLength(1))
    expect(downloads[0]).toMatch(/^EIAMS-documents-\d{8}-\d{4}\.csv$/)

    const exportParams = exportRequests[0]!
    expect(exportParams.get('format')).toBe('csv')
    expect(exportParams.get('warehouseId')).toBe(warehouse.id)
    expect(exportParams.get('fromUtc')).toBe(fromDate.toISOString())
    expect(exportParams.get('toUtc')).toBe(toDate.toISOString())
    // Exact key set: the active filters and format only — no page/pageSize.
    expect([...exportParams.keys()].sort()).toEqual(['format', 'fromUtc', 'toUtc', 'warehouseId'])
  })
})
