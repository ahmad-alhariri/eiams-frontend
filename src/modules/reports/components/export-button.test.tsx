import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { PropsWithChildren } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HttpResponse, delay, http } from 'msw'

import { server } from '@/test/msw/server'

let permissionGranted = false

vi.mock('@/modules/auth/hooks/use-permission', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/modules/auth/hooks/use-permission')>()
  return {
    ...actual,
    usePermission: () => ({
      has: () => permissionGranted,
      hasAll: () => permissionGranted,
      hasAny: () => permissionGranted,
    }),
  }
})

import { ExportButton } from '@/modules/reports/components/export-button'
import { buildExportFilename } from '@/modules/reports/hooks/use-export-report'

const API_BASE_URL = '/api/v1'
const CSV_BODY = 'code,name\nIT-1,حاسوب\n'

function csvResponse() {
  return new HttpResponse(CSV_BODY, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'X-Export-Row-Limit': '10000',
      'X-Export-Total-Rows': '1',
      'X-Export-Row-Count': '1',
    },
  })
}

function createWrapper() {
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false }, queries: { retry: false } },
  })
  return function QueryWrapper({ children }: PropsWithChildren) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>
  }
}

const downloads: string[] = []
let createObjectURL: typeof URL.createObjectURL
let anchorClickSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  downloads.length = 0
  createObjectURL = vi.fn((): string => 'blob:mock-export-url')
  URL.createObjectURL = createObjectURL
  URL.revokeObjectURL = vi.fn()
  anchorClickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloads.push(this.download)
  })
})

afterEach(() => {
  anchorClickSpy.mockRestore()
  vi.restoreAllMocks()
  permissionGranted = false
})

describe('ExportButton', () => {
  it('renders nothing without the required permission', () => {
    permissionGranted = false

    const { container } = render(
      <ExportButton reportType="inventory" requiredPermission="inventory.view" />,
      { wrapper: createWrapper() },
    )

    expect(container).toBeEmptyDOMElement()
    expect(screen.queryByRole('button', { name: /تصدير/ })).not.toBeInTheDocument()
  })

  it('renders the CSV button with the permission and the default Arabic label', () => {
    permissionGranted = true

    render(<ExportButton reportType="inventory" requiredPermission="inventory.view" />, {
      wrapper: createWrapper(),
    })

    expect(screen.getByRole('button', { name: 'تصدير CSV' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /PDF/i })).not.toBeInTheDocument()
  })

  it('keeps the label prop override', () => {
    permissionGranted = true

    render(
      <ExportButton
        reportType="assets"
        requiredPermission="asset.view"
        label="تصدير تقرير الأصول والتكليف"
      />,
      { wrapper: createWrapper() },
    )

    expect(screen.getByRole('button', { name: 'تصدير تقرير الأصول والتكليف' })).toBeInTheDocument()
  })

  it('downloads a .csv blob from the export endpoint on click', async () => {
    permissionGranted = true
    const user = userEvent.setup()
    const seen: string[] = []
    server.use(
      http.get(`${API_BASE_URL}/reports/count-adjustments/export`, ({ request }) => {
        seen.push(new URL(request.url).search)
        return csvResponse()
      }),
    )

    render(
      <ExportButton
        reportType="count-adjustments"
        requiredPermission="inventory.view"
        filters={{
          warehouseId: 'wh-001',
          fromUtc: '2026-01-01T00:00:00.000Z',
          toUtc: '2026-01-31T23:59:59.000Z',
        }}
        label="تصدير تقرير الجرد والتسويات"
      />,
      { wrapper: createWrapper() },
    )

    await user.click(screen.getByRole('button', { name: 'تصدير تقرير الجرد والتسويات' }))

    await waitFor(() => expect(downloads).toHaveLength(1))
    expect(downloads[0]).toMatch(/^EIAMS-count-adjustments-\d{8}-\d{4}\.csv$/)
    expect(createObjectURL).toHaveBeenCalledWith(expect.any(Blob))
    expect(seen).toEqual([
      '?format=csv&warehouseId=wh-001&fromUtc=2026-01-01T00:00:00.000Z&toUtc=2026-01-31T23:59:59.000Z',
    ])
    // Back to the idle label once the export settles.
    expect(await screen.findByRole('button', { name: 'تصدير تقرير الجرد والتسويات' })).toBeEnabled()
  })

  it('builds the deterministic ASCII filename', () => {
    expect(buildExportFilename('inventory', new Date(2026, 0, 5, 9, 7))).toBe(
      'EIAMS-inventory-20260105-0907.csv',
    )
    expect(buildExportFilename('movements', new Date(2026, 11, 31, 23, 59))).toBe(
      'EIAMS-movements-20261231-2359.csv',
    )
  })

  it('shows the pending label and disables the button while exporting', async () => {
    permissionGranted = true
    const user = userEvent.setup()
    server.use(
      http.get(`${API_BASE_URL}/reports/assets/export`, async () => {
        await delay(300)
        return csvResponse()
      }),
    )

    render(<ExportButton reportType="assets" requiredPermission="asset.view" />, {
      wrapper: createWrapper(),
    })

    await user.click(screen.getByRole('button', { name: 'تصدير CSV' }))

    const pending = await screen.findByRole('button', { name: 'جارٍ التصدير...' })
    expect(pending).toBeDisabled()

    await waitFor(() => expect(downloads).toHaveLength(1))
    expect(await screen.findByRole('button', { name: 'تصدير CSV' })).toBeEnabled()
  })

  it('renders an inline Arabic error when the export fails', async () => {
    permissionGranted = true
    const user = userEvent.setup()
    server.use(
      http.get(`${API_BASE_URL}/reports/documents/export`, () =>
        HttpResponse.json(
          {
            success: false,
            error: {
              code: 'REPORTS_EXPORT_ROW_LIMIT_EXCEEDED',
              message: 'The export row limit was exceeded.',
              details: null,
              request_id: 'test-request-id',
            },
          },
          { status: 422 },
        ),
      ),
    )

    render(<ExportButton reportType="documents" requiredPermission="document.view" />, {
      wrapper: createWrapper(),
    })

    await user.click(screen.getByRole('button', { name: 'تصدير CSV' }))

    const alert = await screen.findByRole('alert')
    expect(alert.textContent?.trim().length).toBeGreaterThan(0)
    // Arabic-first UI: the visible error must not be the wire's English text.
    expect(alert.textContent).not.toContain('row limit')
    expect(downloads).toHaveLength(0)
  })
})
