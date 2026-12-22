import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { apiJson, okPageJson } from '@/test/msw/envelope'
import { wireDocumentSummary } from '@/test/msw/document-wire-fixtures'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createWarehouse, createWarehouseDocument } from '@/test/msw/factories'
import { server } from '@/test/msw/server'

const activeScope = vi.hoisted(() => ({
  key: { kind: 'enterprise' as const } as { kind: 'enterprise' } | undefined,
}))

vi.mock('@/modules/auth/hooks/use-active-scope-context', () => ({
  useActiveScopeContext: () => ({ activeScopeCacheKey: activeScope.key }),
}))

import ReceivingDocumentsListPage from './receiving-documents-list-page'

const API_BASE_URL = '/api/v1'

function createWrapper() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })

  return function QueryWrapper() {
    return (
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/documents/receiving']}>
          <ReceivingDocumentsListPage />
        </MemoryRouter>
      </QueryClientProvider>
    )
  }
}

afterEach(() => {
  activeScope.key = { kind: 'enterprise' }
})

describe('ReceivingDocumentsListPage', () => {
  it('renders the receiving list with Arabic heading and contract-backed rows', async () => {
    const warehouse = createWarehouse()
    const document = createWarehouseDocument({
      documentStatus: 'Draft',
      warehouse: { id: warehouse.id, displayName: warehouse.name },
      receivingInfo: { receivingType: 'Supplier', supplierRef: 'EXT-SUP-001' },
    })
    // Both warehouse reads on this page share `GET /warehouses` but are
    // distinct contracts: this page's label lookup asks for `pageSize: 100`,
    // while the shared scoped warehouse filter (`useScopedWarehouseSelector`)
    // asks for its default `pageSize: 10`. Record every request so the test
    // can assert each contract explicitly after render instead of asserting
    // inside the handler (where the filter's AsyncSelect would swallow the
    // failure and the label assertion would misfire on the filter request).
    const warehouseRequests: { page: string | null; pageSize: string | null }[] = []
    server.use(
      http.get(`${API_BASE_URL}/warehouse-documents`, async ({ request }) => {
        const url = new URL(request.url)
        expect(url.searchParams.get('documentType')).toBe('Receiving')
        // The list read is served as the wire summary: it carries `warehouseId`
        // and no display reference, so the label must come from the seam's
        // warehouse lookup, not from this document request.
        return okPageJson([wireDocumentSummary(document)])
      }),
      http.get(`${API_BASE_URL}/warehouses`, ({ request }) => {
        const params = new URL(request.url).searchParams
        const pageSize = params.get('pageSize')
        warehouseRequests.push({ page: params.get('page'), pageSize })
        if (pageSize === '100') {
          // Label lookup: the only response that may resolve the document
          // row's warehouse label.
          return okPageJson([warehouse])
        }
        if (pageSize === '10') {
          // Scoped warehouse filter: a deliberately different (empty)
          // response, so `warehouse.name` appearing in a row below can only
          // have come from the `pageSize: 100` lookup above.
          return okPageJson([])
        }
        // Any other page size is not a contract this page may use; the
        // post-render assertions on `warehouseRequests` fail the test.
        return apiJson({ titleAr: 'طلب مستودعات غير متوقع' }, { status: 400 })
      }),
    )

    render(<ReceivingDocumentsListPage />, { wrapper: createWrapper() })

    expect(
      screen.getByRole('heading', { name: /سندات الاستلام|إيصالات الاستلام/ }),
    ).toBeInTheDocument()
    await waitFor(() =>
      expect(
        screen.getByRole('link', { name: document.systemReferenceNumber }),
      ).toBeInTheDocument(),
    )
    // The seam resolves the projection's `warehouseId` against the warehouse
    // list, so the row shows a readable label instead of the raw UUID.
    expect(await screen.findByText(warehouse.name)).toBeInTheDocument()
    // Explicit contract assertions: the label lookup must have requested
    // `page=1&pageSize=100`, the scoped filter `page=1&pageSize=10`, and no
    // other page size may appear.
    await waitFor(() =>
      expect(warehouseRequests.map((request) => request.pageSize)).toContain('100'),
    )
    expect(warehouseRequests).toContainEqual({ page: '1', pageSize: '100' })
    await waitFor(() =>
      expect(warehouseRequests.map((request) => request.pageSize)).toContain('10'),
    )
    expect(
      warehouseRequests.every(
        (request) =>
          request.page === '1' && (request.pageSize === '100' || request.pageSize === '10'),
      ),
    ).toBe(true)
    expect(screen.queryByText(document.warehouse.id)).not.toBeInTheDocument()
    expect(screen.getByText('مسودة')).toBeInTheDocument()
  })

  it('shows the Arabic error state and retries the failed request', async () => {
    server.use(
      http.get(`${API_BASE_URL}/warehouse-documents`, () =>
        apiJson({ titleAr: 'تعذر جلب السندات' }, { status: 500 }),
      ),
      // The seam's label lookup is a separate read and must not turn an
      // unrelated document error into an unhandled warehouse request.
      http.get(`${API_BASE_URL}/warehouses`, () => okPageJson([])),
    )

    render(<ReceivingDocumentsListPage />, { wrapper: createWrapper() })

    expect(await screen.findByRole('heading', { name: 'تعذّر تحميل السندات' })).toBeInTheDocument()

    server.use(http.get(`${API_BASE_URL}/warehouse-documents`, () => okPageJson([])))
    await userEvent.click(screen.getByRole('button', { name: /إعادة المحاولة/i }))
    await waitFor(() => expect(screen.getByText(/لم يتم العثور على سندات/i)).toBeInTheDocument())
  })

  it('shows the Arabic empty state when the receiving page has no documents', async () => {
    server.use(
      http.get(`${API_BASE_URL}/warehouse-documents`, () => okPageJson([])),
      http.get(`${API_BASE_URL}/warehouses`, () => okPageJson([])),
    )

    render(<ReceivingDocumentsListPage />, { wrapper: createWrapper() })

    expect(await screen.findByText(/لم يتم العثور على سندات/i)).toBeInTheDocument()
    expect(screen.getByText(/لا توجد سندات/i)).toBeInTheDocument()
  })
})
