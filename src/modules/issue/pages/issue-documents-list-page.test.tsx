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

import IssueDocumentsListPage from './issue-documents-list-page'

const API_BASE_URL = '/api/v1'

function createWrapper() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })

  return function QueryWrapper() {
    return (
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/documents/issue']}>
          <IssueDocumentsListPage />
        </MemoryRouter>
      </QueryClientProvider>
    )
  }
}

afterEach(() => {
  activeScope.key = { kind: 'enterprise' }
})

describe('IssueDocumentsListPage', () => {
  it('renders the issue list and sends the Issue document-type filter to the contract endpoint', async () => {
    const warehouse = createWarehouse()
    const document = createWarehouseDocument({
      documentStatus: 'Draft',
      documentType: 'Issue',
      warehouse: { id: warehouse.id, displayName: warehouse.name },
    })

    server.use(
      http.get(`${API_BASE_URL}/warehouse-documents`, ({ request }) => {
        expect(new URL(request.url).searchParams.get('documentType')).toBe('Issue')
        return okPageJson([wireDocumentSummary(document)])
      }),
      http.get(`${API_BASE_URL}/warehouses`, ({ request }) => {
        const params = new URL(request.url).searchParams
        expect(params.get('page')).toBe('1')
        expect(params.get('pageSize')).toBe('100')
        return okPageJson([warehouse])
      }),
    )

    render(<IssueDocumentsListPage />, { wrapper: createWrapper() })

    expect(
      await screen.findByRole('heading', { level: 1, name: 'سندات الصرف' }),
    ).toBeInTheDocument()
    expect(
      await screen.findByRole('link', { name: document.systemReferenceNumber }),
    ).toHaveAttribute('href', `/documents/issue/${document.documentId}`)
    // The seam resolves the projection's `warehouseId` against the warehouse
    // list, so the row shows a readable label instead of the raw UUID.
    expect(await screen.findByText(warehouse.name)).toBeInTheDocument()
    expect(screen.queryByText(document.warehouse.id)).not.toBeInTheDocument()
  })

  it("shows 'غير معروف' when the warehouse lookup has no matching warehouse", async () => {
    const document = createWarehouseDocument({
      documentStatus: 'Draft',
      documentType: 'Issue',
      systemReferenceNumber: 'EIAMS-DOC-2024-9999',
      warehouse: { id: 'unknown-warehouse-id', displayName: 'مستودع غير معروف' },
    })

    server.use(
      http.get(`${API_BASE_URL}/warehouse-documents`, () =>
        okPageJson([wireDocumentSummary(document)]),
      ),
      // The lookup succeeds but does not contain the document's warehouse, so
      // the shared list deliberately shows the Arabic placeholder 'غير معروف'
      // rather than leaking the raw warehouse id (document-list-page.tsx).
      http.get(`${API_BASE_URL}/warehouses`, () => okPageJson([])),
    )

    render(<IssueDocumentsListPage />, { wrapper: createWrapper() })

    // The warehouse lookup resolves after the document row and re-renders the
    // table, so re-query a fresh element (as the receiving list test does)
    // instead of asserting against a node a prior render may have replaced.
    await waitFor(() =>
      expect(
        screen.getByRole('link', { name: document.systemReferenceNumber }),
      ).toBeInTheDocument(),
    )
    // The shared list resolves warehouse labels through a lookup; with no
    // matching warehouse in scope it deliberately shows the Arabic placeholder
    // instead of leaking a raw UUID to the user.
    expect(await screen.findByText('غير معروف')).toBeInTheDocument()
    expect(screen.queryByText(document.warehouse.id)).not.toBeInTheDocument()
  })

  it('shows the Arabic error state and retries the issue-document request', async () => {
    server.use(
      http.get(`${API_BASE_URL}/warehouse-documents`, () =>
        apiJson({ titleAr: 'تعذر جلب السندات' }, { status: 500 }),
      ),
      // The seam's label lookup is a separate read and must not turn an
      // unrelated document error into an unhandled warehouse request.
      http.get(`${API_BASE_URL}/warehouses`, () => okPageJson([])),
    )

    render(<IssueDocumentsListPage />, { wrapper: createWrapper() })

    expect(await screen.findByRole('heading', { name: 'تعذّر تحميل السندات' })).toBeInTheDocument()

    server.use(
      http.get(`${API_BASE_URL}/warehouse-documents`, ({ request }) => {
        expect(new URL(request.url).searchParams.get('documentType')).toBe('Issue')
        return okPageJson([])
      }),
    )
    await userEvent.click(screen.getByRole('button', { name: /إعادة المحاولة/i }))

    await waitFor(() => expect(screen.getByText(/لم يتم العثور على سندات/i)).toBeInTheDocument())
  })

  it('shows the Arabic empty state for an empty issue-document page', async () => {
    server.use(
      http.get(`${API_BASE_URL}/warehouse-documents`, ({ request }) => {
        expect(new URL(request.url).searchParams.get('documentType')).toBe('Issue')
        return okPageJson([])
      }),
      http.get(`${API_BASE_URL}/warehouses`, () => okPageJson([])),
    )

    render(<IssueDocumentsListPage />, { wrapper: createWrapper() })

    expect(await screen.findByRole('heading', { name: 'لا توجد سندات' })).toBeInTheDocument()
  })
})
