import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import { delay, HttpResponse, http } from 'msw'
import type { PropsWithChildren } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { describe, expect, it, vi } from 'vitest'

import {
  createWarehouseDocumentDetailHandler,
  createWarehouseDocumentHistoryHandler,
  createWarehouseDocumentPolicyHandler,
} from '@/test/msw/warehouse-document-handlers'
import {
  createDocumentPolicy,
  createWarehouse,
  createWarehouseDocument,
  deriveLifecycleEvents,
} from '@/test/msw/factories'
import { okJson } from '@/test/msw/envelope'
import { server } from '@/test/msw/server'

import TransferDocumentDetailPage from './transfer-document-detail-page'

const activeScope = vi.hoisted(() => ({
  key: { kind: 'enterprise' as const } as { kind: 'enterprise' } | undefined,
}))

vi.mock('@/modules/auth/hooks/use-active-scope-context', () => ({
  useActiveScopeContext: () => ({ activeScopeCacheKey: activeScope.key }),
}))

const DOCUMENT_ID = '12121212-1212-4121-8121-121212121212'
const DESTINATION_WAREHOUSE_ID = '66666666-6666-4666-8666-666666666602'
const DESTINATION_WAREHOUSE_NAME = 'مستودع الفرع الشمالي'
const TRANSFER_REASON = 'تغطية احتياج الفرع الشمالي'

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  function Wrapper({ children }: PropsWithChildren) {
    return (
      <MemoryRouter initialEntries={[`/documents/transfer/${DOCUMENT_ID}`]}>
        <QueryClientProvider client={client}>
          <Routes>
            <Route path="/documents/transfer/:documentId" element={children} />
          </Routes>
        </QueryClientProvider>
      </MemoryRouter>
    )
  }
  return render(<TransferDocumentDetailPage />, { wrapper: Wrapper })
}

function useDocumentHandlers() {
  const transferDocument = createWarehouseDocument({
    documentId: DOCUMENT_ID,
    documentType: 'Transfer',
    documentStatus: 'Draft',
    transferInfo: {
      destinationWarehouseId: DESTINATION_WAREHOUSE_ID,
      // Fixture-only field: the wire projection sends the id only, so the
      // page must resolve the name itself — never render the UUID.
      destinationWarehouseName: DESTINATION_WAREHOUSE_NAME,
      transferReason: TRANSFER_REASON,
    },
    policy: createDocumentPolicy({ documentId: DOCUMENT_ID }),
  })
  server.use(
    ...createWarehouseDocumentDetailHandler(transferDocument),
    ...createWarehouseDocumentHistoryHandler(deriveLifecycleEvents(transferDocument)),
    ...createWarehouseDocumentPolicyHandler(transferDocument),
  )
}

describe('TransferDocumentDetailPage', () => {
  it('shows the destination warehouse name, never the raw UUID', async () => {
    useDocumentHandlers()
    server.use(
      http.get('/api/v1/warehouses/:warehouseId', () =>
        okJson(
          createWarehouse({
            id: DESTINATION_WAREHOUSE_ID,
            name: DESTINATION_WAREHOUSE_NAME,
          }),
        ),
      ),
    )

    renderPage()

    await waitFor(() =>
      expect(screen.getByText(DESTINATION_WAREHOUSE_NAME)).toBeInTheDocument(),
    )
    expect(screen.getByText('مستودع الوجهة')).toBeInTheDocument()
    expect(screen.getByText(TRANSFER_REASON)).toBeInTheDocument()
    expect(screen.queryByText(DESTINATION_WAREHOUSE_ID)).not.toBeInTheDocument()
    expect(document.body.textContent).not.toContain(DESTINATION_WAREHOUSE_ID)
  })

  it('shows a muted loading placeholder while the warehouse name resolves', async () => {
    useDocumentHandlers()
    server.use(
      http.get('/api/v1/warehouses/:warehouseId', async () => {
        await delay(600)
        return okJson(
          createWarehouse({
            id: DESTINATION_WAREHOUSE_ID,
            name: DESTINATION_WAREHOUSE_NAME,
          }),
        )
      }),
    )

    renderPage()

    expect(await screen.findByText('جارٍ التحميل...')).toBeInTheDocument()
    expect(document.body.textContent).not.toContain(DESTINATION_WAREHOUSE_ID)

    await waitFor(() =>
      expect(screen.getByText(DESTINATION_WAREHOUSE_NAME)).toBeInTheDocument(),
    )
    expect(screen.queryByText('جارٍ التحميل...')).not.toBeInTheDocument()
  })

  it('shows a neutral fallback when the warehouse name cannot be resolved', async () => {
    useDocumentHandlers()
    server.use(
      http.get('/api/v1/warehouses/:warehouseId', () => new HttpResponse(null, { status: 500 })),
    )

    renderPage()

    await waitFor(() => expect(screen.getByText('مستودع غير معروف')).toBeInTheDocument())
    expect(screen.queryByText(DESTINATION_WAREHOUSE_ID)).not.toBeInTheDocument()
    expect(document.body.textContent).not.toContain(DESTINATION_WAREHOUSE_ID)
  })
})
