import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { delay, http } from 'msw'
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
  createSessionRole,
  createSessionScope,
  createSessionUser,
  createWarehouseDocument,
  deriveLifecycleEvents,
} from '@/test/msw/factories'
import { errJson, okJson, okPageJson } from '@/test/msw/envelope'
import { server } from '@/test/msw/server'
import { authSessionQueryKey } from '@/modules/auth/services/session-lifecycle'

import TransferDocumentDetailPage from './transfer-document-detail-page'

const activeScope = vi.hoisted(() => ({
  key: { kind: 'enterprise' as const } as { kind: 'enterprise' } | undefined,
}))

vi.mock('@/modules/auth/hooks/use-active-scope-context', () => ({
  useActiveScopeContext: () => ({ activeScopeCacheKey: activeScope.key }),
}))

const API_BASE_URL = '/api/v1'
const DOCUMENT_ID = '12121212-1212-4121-8121-121212121212'
const DESTINATION_WAREHOUSE_ID = '66666666-6666-4666-8666-666666666602'
const DESTINATION_WAREHOUSE_NAME = 'مستودع الفرع الشمالي'
const TRANSFER_REASON = 'تغطية احتياج الفرع الشمالي'
const EDIT_PERMISSIONS = ['document.view', 'document.update'] as const

function renderPage(permissionCodes: readonly string[] = []) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  if (permissionCodes.length > 0) {
    client.setQueryData(authSessionQueryKey, {
      user: createSessionUser({ firstName: 'أمين' }),
      role: createSessionRole(),
      activeScope: createSessionScope(),
      permissionCodes: [...permissionCodes],
    })
  }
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

interface DocumentHandlerOptions {
  documentStatus?: 'Draft' | 'Submitted'
  /** Destinations the document-scoped endpoint would authorize; the source is excluded server-side. */
  destinations?: readonly { id: string; name: string; code: string }[]
  destinationsDelayMs?: number
  destinationsStatus?: number
}

function useDocumentHandlers({
  documentStatus = 'Draft',
  destinations = [
    { id: DESTINATION_WAREHOUSE_ID, name: DESTINATION_WAREHOUSE_NAME, code: 'WD-02' },
  ],
  destinationsDelayMs = 0,
  destinationsStatus = 200,
}: DocumentHandlerOptions = {}) {
  const transferDocument = createWarehouseDocument({
    documentId: DOCUMENT_ID,
    documentType: 'Transfer',
    documentStatus,
    transferInfo: {
      destinationWarehouseId: DESTINATION_WAREHOUSE_ID,
      // Fixture-only field: the wire projection sends the id only, so the
      // page must resolve the name itself — never render the UUID.
      destinationWarehouseName: DESTINATION_WAREHOUSE_NAME,
      transferReason: TRANSFER_REASON,
    },
    policy: createDocumentPolicy({ documentId: DOCUMENT_ID, documentStatus }),
  })
  server.use(
    ...createWarehouseDocumentDetailHandler(transferDocument),
    ...createWarehouseDocumentHistoryHandler(deriveLifecycleEvents(transferDocument)),
    ...createWarehouseDocumentPolicyHandler(transferDocument),
    http.get(`${API_BASE_URL}/warehouse-documents/:documentId/transfer-destinations`, async () => {
      if (destinationsDelayMs > 0) {
        await delay(destinationsDelayMs)
      }
      if (destinationsStatus !== 200) {
        return errJson(destinationsStatus, {
          code: 'WAREHOUSE_DOCUMENTS_NOT_FOUND',
          message: 'Not found.',
        })
      }
      return okJson(destinations)
    }),
  )
  return transferDocument
}

/**
 * The by-id warehouse read a Site approver is denied. Registered so a test can
 * prove the page never asks for it (the name must come from the authorized
 * destination list), and answering 403 exactly as the real actor's request
 * would.
 */
function useDeniedWarehouseRead() {
  const requestedPaths: string[] = []
  server.use(
    http.get(`${API_BASE_URL}/warehouses/:warehouseId`, ({ request }) => {
      requestedPaths.push(new URL(request.url).pathname)
      return errJson(403, { code: 'AUTHORIZATION_FORBIDDEN', message: 'Forbidden.' })
    }),
  )
  return requestedPaths
}

describe('TransferDocumentDetailPage', () => {
  it('shows the destination warehouse name from the authorized list, never the raw UUID', async () => {
    useDocumentHandlers()

    renderPage()

    await waitFor(() => expect(screen.getByText(DESTINATION_WAREHOUSE_NAME)).toBeInTheDocument())
    expect(screen.getByText('مستودع الوجهة')).toBeInTheDocument()
    expect(screen.getByText(TRANSFER_REASON)).toBeInTheDocument()
    expect(screen.queryByText(DESTINATION_WAREHOUSE_ID)).not.toBeInTheDocument()
    expect(document.body.textContent).not.toContain(DESTINATION_WAREHOUSE_ID)
  })

  it('resolves the name for a Site approver without reading the warehouse by id', async () => {
    const deniedWarehouseReads = useDeniedWarehouseRead()
    useDocumentHandlers()

    // FQ12 Site approval: exactly the document read + the transfer post code.
    renderPage(['document.view', 'document.transfer.post'])

    await waitFor(() => expect(screen.getByText(DESTINATION_WAREHOUSE_NAME)).toBeInTheDocument())
    expect(screen.queryByText('مستودع غير معروف')).not.toBeInTheDocument()
    // The approver is denied GET /warehouses/{id} (no warehouse.view), so it
    // must never be requested: the destination list is the only name source.
    expect(deniedWarehouseReads).toEqual([])
  })

  it('shows a muted loading placeholder while the destination list resolves', async () => {
    useDocumentHandlers({ destinationsDelayMs: 600 })

    renderPage()

    expect(await screen.findByText('جارٍ التحميل...')).toBeInTheDocument()
    expect(document.body.textContent).not.toContain(DESTINATION_WAREHOUSE_ID)

    await waitFor(() => expect(screen.getByText(DESTINATION_WAREHOUSE_NAME)).toBeInTheDocument())
    expect(screen.queryByText('جارٍ التحميل...')).not.toBeInTheDocument()
  })

  it('shows the neutral fallback when the destination is absent from the authorized list', async () => {
    useDocumentHandlers({ destinations: [] })

    renderPage()

    await waitFor(() => expect(screen.getByText('مستودع محدد')).toBeInTheDocument())
    expect(screen.queryByText(DESTINATION_WAREHOUSE_ID)).not.toBeInTheDocument()
    expect(document.body.textContent).not.toContain(DESTINATION_WAREHOUSE_ID)
  })

  it('shows the neutral fallback when the destination list read fails', async () => {
    useDocumentHandlers({ destinationsStatus: 500 })

    renderPage()

    await waitFor(() => expect(screen.getByText('مستودع محدد')).toBeInTheDocument())
    expect(document.body.textContent).not.toContain(DESTINATION_WAREHOUSE_ID)
  })

  it('mounts the destination editor for a Draft when the user may Edit, seeded by name', async () => {
    useDocumentHandlers()
    let warehouseListRequests = 0
    server.use(
      http.get(`${API_BASE_URL}/warehouses`, () => {
        warehouseListRequests += 1
        return okPageJson([])
      }),
    )

    renderPage(EDIT_PERMISSIONS)

    const save = await screen.findByRole('button', { name: 'حفظ جهة التحويل' })
    expect(save).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.getByLabelText('مستودع الوجهة')).toHaveValue(DESTINATION_WAREHOUSE_NAME),
    )
    expect(screen.getByLabelText('سبب التحويل')).toHaveValue(TRANSFER_REASON)
    expect(document.body.textContent).not.toContain(DESTINATION_WAREHOUSE_ID)
    // The document-scoped picker never widens to the general warehouse list.
    expect(warehouseListRequests).toBe(0)
  })

  it('keeps the read-only petal for a Draft when the user may not Edit', async () => {
    useDocumentHandlers()

    renderPage(['document.view'])

    await waitFor(() => expect(screen.getByText(DESTINATION_WAREHOUSE_NAME)).toBeInTheDocument())
    expect(screen.queryByRole('button', { name: 'حفظ جهة التحويل' })).not.toBeInTheDocument()
  })

  it('keeps the read-only petal outside the Draft mutable window', async () => {
    useDocumentHandlers({ documentStatus: 'Submitted' })

    renderPage(EDIT_PERMISSIONS)

    await waitFor(() => expect(screen.getByText(DESTINATION_WAREHOUSE_NAME)).toBeInTheDocument())
    expect(screen.queryByRole('button', { name: 'حفظ جهة التحويل' })).not.toBeInTheDocument()
  })

  it('opens the shared conflict recovery when a destination save hits a concurrent edit', async () => {
    useDocumentHandlers()
    server.use(
      http.put(`${API_BASE_URL}/warehouse-documents/:documentId/transfer-info`, () =>
        errJson(409, {
          code: 'WAREHOUSE_DOCUMENTS_ROW_VERSION_MISMATCH',
          message: 'The document row version did not match.',
        }),
      ),
    )
    const user = userEvent.setup()

    renderPage(EDIT_PERMISSIONS)

    await user.click(await screen.findByRole('button', { name: 'حفظ جهة التحويل' }))

    expect(await screen.findByText('تعديل متزامن على السند')).toBeInTheDocument()
    // The editor stays mounted under the (modal) dialog so a retry keeps the
    // input; the dialog's focus trap hides it from the accessibility tree,
    // so assert on the DOM rather than a role query.
    expect(document.getElementById('transfer-destination-editor')).toBeInTheDocument()
    expect(screen.getByText('مستودع الوجهة')).toBeInTheDocument()
  })
})
