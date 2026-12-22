import { QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import type { PropsWithChildren } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { TransferDestinationEditor } from './transfer-destination-editor'
import { authSessionQueryKey } from '@/modules/auth/services/session-lifecycle'
import { createQueryClient } from '@/shared/services/query.client'
import { createWarehouseDocument, createWarehouse } from '@/test/msw/factories'
import { createSessionRole, createSessionScope, createSessionUser } from '@/test/msw/factories'
import { wireDocumentDetails } from '@/test/msw/document-wire-fixtures'
import { errJson, okJson, okPageJson } from '@/test/msw/envelope'
import { server } from '@/test/msw/server'
import type { WarehouseDocument } from '@/test/msw/document-engine.types'

vi.mock('@/modules/auth/hooks/use-active-scope-context', () => ({
  useActiveScopeContext: () => ({ activeScopeCacheKey: { kind: 'enterprise' } as unknown }),
}))

const API_BASE_URL = '/api/v1'
const DOCUMENT_ID = '12121212-1212-4121-8121-121212121212'
const SOURCE_WAREHOUSE_ID = '33333333-3333-4333-8333-333333333301'
const DESTINATION_WAREHOUSE_ID = '66666666-6666-4666-8666-666666666602'
const DESTINATION_WAREHOUSE_NAME = 'مستودع الفرع الشمالي'
const TRANSFER_REASON = 'تغطية احتياج الفرع الشمالي'
const ROW_VERSION = 4

const EDIT_PERMISSIONS = ['document.view', 'document.update'] as const

function transferDocument(overrides: Parameters<typeof createWarehouseDocument>[0] = {}) {
  return createWarehouseDocument({
    documentId: DOCUMENT_ID,
    documentStatus: 'Draft',
    documentType: 'Transfer',
    rowVersion: ROW_VERSION,
    warehouse: { id: SOURCE_WAREHOUSE_ID, displayName: 'المستودع المركزي' },
    transferInfo: {
      destinationWarehouseId: DESTINATION_WAREHOUSE_ID,
      destinationWarehouseName: DESTINATION_WAREHOUSE_NAME,
      transferReason: TRANSFER_REASON,
    },
    ...overrides,
  })
}

interface HandlerOptions {
  destinations?: readonly { id: string; name: string; code: string }[]
  transferInfoStatus?: number
  transferInfoErrorCode?: string
}

/**
 * The document-mode endpoints this editor may reach. The general warehouse
 * LIST and the warehouse-by-id READ are registered on purpose (counting hits)
 * even though the document-mode picker must call neither: the destination
 * name comes from the document-scoped list.
 */
function useHandlers({
  destinations = [
    { id: DESTINATION_WAREHOUSE_ID, name: DESTINATION_WAREHOUSE_NAME, code: 'WD-02' },
  ],
  transferInfoStatus = 200,
  transferInfoErrorCode = 'WAREHOUSE_DOCUMENTS_ROW_VERSION_MISMATCH',
}: HandlerOptions = {}) {
  const counters = { destinations: 0, transferInfoPuts: 0, warehouseList: 0, warehouseReads: 0 }
  const bodies: unknown[] = []
  server.use(
    http.get(`${API_BASE_URL}/warehouses`, () => {
      counters.warehouseList += 1
      return okPageJson([createWarehouse()])
    }),
    http.get(`${API_BASE_URL}/warehouses/:warehouseId`, () => {
      counters.warehouseReads += 1
      // A Site actor without warehouse.view is denied this read; the editor
      // must never ask for it.
      return errJson(403, { code: 'AUTHORIZATION_FORBIDDEN', message: 'Forbidden.' })
    }),
    http.get(`${API_BASE_URL}/warehouse-documents/:documentId/transfer-destinations`, () => {
      counters.destinations += 1
      return okJson(destinations)
    }),
    http.put(
      `${API_BASE_URL}/warehouse-documents/:documentId/transfer-info`,
      async ({ request }) => {
        counters.transferInfoPuts += 1
        bodies.push(await request.json())
        return transferInfoStatus === 200
          ? okJson({})
          : errJson(transferInfoStatus, {
              code: transferInfoErrorCode,
              message: 'The document row version did not match.',
            })
      },
    ),
  )
  return { bodies, counters }
}

function renderEditor({
  document: fixture = transferDocument(),
  onConflict = () => undefined,
  permissionCodes = [...EDIT_PERMISSIONS],
}: {
  document?: WarehouseDocument
  onConflict?: () => void
  permissionCodes?: readonly string[]
} = {}) {
  const client = createQueryClient()
  client.setQueryData(authSessionQueryKey, {
    user: createSessionUser({ firstName: 'أمين' }),
    role: createSessionRole(),
    activeScope: createSessionScope(),
    permissionCodes: [...permissionCodes],
  })
  function Wrapper({ children }: PropsWithChildren) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>
  }
  return render(
    <TransferDestinationEditor
      documentId={DOCUMENT_ID}
      document={wireDocumentDetails(fixture)}
      onConflict={onConflict}
    />,
    { wrapper: Wrapper },
  )
}

describe('TransferDestinationEditor', () => {
  it('renders for a Draft with Edit and seeds the destination by name, never the UUID', async () => {
    const { counters } = useHandlers()

    renderEditor()

    const destination = screen.getByLabelText('مستودع الوجهة')
    // The seeded id is never shown raw, not even before the list read settles.
    expect(destination).not.toHaveValue(DESTINATION_WAREHOUSE_ID)
    expect(document.body.textContent).not.toContain(DESTINATION_WAREHOUSE_ID)

    await waitFor(() => expect(destination).toHaveValue(DESTINATION_WAREHOUSE_NAME))
    expect(screen.getByLabelText('سبب التحويل')).toHaveValue(TRANSFER_REASON)
    expect(screen.getByRole('button', { name: 'حفظ جهة التحويل' })).toBeInTheDocument()
    // Document mode reads the document-scoped list, never the general list or
    // the by-id warehouse read.
    expect(counters.warehouseList).toBe(0)
    expect(counters.warehouseReads).toBe(0)
  })

  it('renders nothing without document.update', () => {
    useHandlers()

    const { container } = renderEditor({ permissionCodes: ['document.view'] })

    expect(container).toBeEmptyDOMElement()
  })

  it('renders nothing outside the Draft mutable window', () => {
    useHandlers()

    const { container } = renderEditor({
      document: transferDocument({ documentStatus: 'Submitted' }),
    })

    expect(container).toBeEmptyDOMElement()
  })

  it('blocks an empty destination and reason with Arabic messages and no request', async () => {
    const { counters } = useHandlers()
    const user = userEvent.setup()

    renderEditor({ document: transferDocument({ transferInfo: undefined }) })

    await user.click(screen.getByRole('button', { name: 'حفظ جهة التحويل' }))

    expect(await screen.findByText('يجب اختيار مستودع الوجهة من القائمة.')).toBeInTheDocument()
    expect(await screen.findByText('يجب إدخال سبب التحويل.')).toBeInTheDocument()
    expect(counters.transferInfoPuts).toBe(0)
  })

  it('sends exactly the TransferInfo body with the current rowVersion and refreshes the destinations', async () => {
    const { bodies, counters } = useHandlers()
    const user = userEvent.setup()

    renderEditor()
    await waitFor(() => expect(counters.destinations).toBe(1))

    await user.click(screen.getByRole('button', { name: 'حفظ جهة التحويل' }))

    await waitFor(() => expect(counters.transferInfoPuts).toBe(1))
    expect(bodies).toEqual([
      {
        destinationWarehouseId: DESTINATION_WAREHOUSE_ID,
        transferReason: TRANSFER_REASON,
        expectedRowVersion: ROW_VERSION,
      },
    ])
    // The scoped detail branch invalidation reaches the destination list too.
    await waitFor(() => expect(counters.destinations).toBe(2))
  })

  it('routes a concurrent-edit 409 to the conflict entry point and keeps the form', async () => {
    useHandlers({ transferInfoStatus: 409 })
    const onConflict = vi.fn()
    const user = userEvent.setup()

    renderEditor({ onConflict })

    await user.click(screen.getByRole('button', { name: 'حفظ جهة التحويل' }))

    await waitFor(() => expect(onConflict).toHaveBeenCalledOnce())
    expect(await screen.findByRole('alert')).toHaveTextContent('تغيرت البيانات')
    // The form is not discarded: the user's values stay on screen for a retry.
    expect(screen.getByLabelText('مستودع الوجهة')).toBeInTheDocument()
    expect(screen.getByLabelText('سبب التحويل')).toHaveValue(TRANSFER_REASON)
    expect(screen.getByRole('button', { name: 'حفظ جهة التحويل' })).toBeInTheDocument()
  })

  it('does not open conflict recovery for a business 409 and reports its own Arabic copy', async () => {
    useHandlers({
      transferInfoStatus: 409,
      transferInfoErrorCode: 'WAREHOUSE_DOCUMENTS_NOT_EDITABLE',
    })
    const onConflict = vi.fn()
    const user = userEvent.setup()

    renderEditor({ onConflict })

    await user.click(screen.getByRole('button', { name: 'حفظ جهة التحويل' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'لا يمكن تعديل المستند إلا في حالة المسودة.',
    )
    expect(onConflict).not.toHaveBeenCalled()
  })

  it('resolves a seeded destination absent from the authorized list to the neutral Arabic fallback', async () => {
    useHandlers({ destinations: [] })

    renderEditor()

    await waitFor(() => expect(screen.getByLabelText('مستودع الوجهة')).toHaveValue('مستودع محدد'))
    expect(document.body.textContent).not.toContain(DESTINATION_WAREHOUSE_ID)
  })
})
