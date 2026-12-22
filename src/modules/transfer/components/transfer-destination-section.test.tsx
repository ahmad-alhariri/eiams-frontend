import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useEffect } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { FormProvider, useForm } from 'react-hook-form'

import { TransferDestinationSection } from './transfer-destination-section'
import type { TransferPetalContainer } from '@/modules/transfer/schemas/transfer-info.schema'
import { createWarehouse } from '@/test/msw/factories'
import { okJson, okPageJson } from '@/test/msw/envelope'
import { server } from '@/test/msw/server'

vi.mock('@/modules/auth/hooks/use-active-scope-context', () => ({
  useActiveScopeContext: () => ({ activeScopeCacheKey: { kind: 'enterprise' } as unknown }),
}))

const API_BASE_URL = '/api/v1'
const DOCUMENT_ID = '12121212-1212-4121-8121-121212121212'
const SOURCE_WAREHOUSE_ID = '33333333-3333-4333-8333-333333333301'
const DESTINATION_WAREHOUSE_ID = '44444444-4444-4444-8444-444444444402'
const UNAUTHORIZED_WAREHOUSE_ID = '55555555-5555-4555-8555-555555555503'

function useHandlers() {
  const sourceWarehouse = createWarehouse({
    id: SOURCE_WAREHOUSE_ID,
    name: 'المستودع المركزي',
  })
  const destinationWarehouse = createWarehouse({
    id: DESTINATION_WAREHOUSE_ID,
    name: 'مستودع الفرع الشمالي',
  })
  server.use(
    http.get(`${API_BASE_URL}/warehouses`, () =>
      okPageJson([sourceWarehouse, destinationWarehouse]),
    ),
  )
}

/**
 * The document-scoped destination endpoint. The server owns the narrowing
 * (active same-site siblings, source excluded), so the fixture returns exactly
 * what it would authorize; the request URLs are captured so a test can assert
 * the picker asked THIS route and never the general warehouse list.
 */
function useDocumentDestinationHandlers({
  destinations = [{ id: DESTINATION_WAREHOUSE_ID, name: 'مستودع الفرع الشمالي', code: 'WD-02' }],
  requestedUrls = [],
  status = 200,
}: {
  destinations?: readonly { id: string; name: string; code: string }[]
  requestedUrls?: string[]
  status?: number
} = {}) {
  server.use(
    http.get(
      `${API_BASE_URL}/warehouse-documents/:documentId/transfer-destinations`,
      ({ request }) => {
        requestedUrls.push(new URL(request.url).pathname)
        if (status !== 200) {
          return HttpResponse.json(
            {
              success: false,
              error: { code: 'WAREHOUSE_DOCUMENTS_NOT_FOUND', message: 'Not found' },
            },
            { status },
          )
        }
        return okJson(destinations)
      },
    ),
  )
  return { requestedUrls }
}

function TestHarness({
  disabled = false,
  documentId,
  initialOption,
  onPetal,
}: {
  disabled?: boolean
  documentId?: string
  initialOption?: { value: string; label: string } | null
  onPetal?: (values: TransferPetalContainer) => void
}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const form = useForm<TransferPetalContainer>({
    defaultValues: {
      petal: {
        transferInfo: { destinationWarehouseId: '', transferReason: '' },
      },
      header: { warehouseId: SOURCE_WAREHOUSE_ID },
      lines: [],
    } as unknown as TransferPetalContainer,
  })
  // Expose live petal state so tests can assert the selection-time capture.
  useEffect(() => {
    if (onPetal === undefined) return
    return form.subscribe({
      formState: { values: true },
      callback: () => onPetal(form.getValues()),
    })
  }, [form, onPetal])
  return (
    <QueryClientProvider client={client}>
      <FormProvider {...form}>
        <form>
          <TransferDestinationSection
            sourceWarehouseId={SOURCE_WAREHOUSE_ID}
            documentId={documentId}
            initialOption={initialOption}
            disabled={disabled}
          />
        </form>
      </FormProvider>
    </QueryClientProvider>
  )
}

async function searchDestination(
  user: ReturnType<typeof userEvent.setup>,
  name = 'مستودع الفرع الشمالي',
) {
  const combo = screen.getByLabelText('مستودع الوجهة')
  await user.click(combo)
  await user.type(combo, name)
  const options = await screen.findAllByRole('option')
  const target = options.find((option) => (option.textContent ?? '').includes(name))
  expect(target).toBeDefined()
  if (target) {
    await user.click(target)
  }
}

describe('TransferDestinationSection (e17-t03)', () => {
  it('renders the destination picker and reason field with Arabic labels', () => {
    useHandlers()
    render(<TestHarness />)

    expect(screen.getByText('جهة التحويل')).toBeInTheDocument()
    expect(screen.getByLabelText('مستودع الوجهة')).toBeInTheDocument()
    expect(screen.getByLabelText('سبب التحويل')).toBeInTheDocument()
  })

  it('caps the reason textarea at the 200-character domain limit', () => {
    useHandlers()
    render(<TestHarness />)

    expect(screen.getByLabelText('سبب التحويل')).toHaveAttribute('maxlength', '200')
  })

  it('captures the destination warehouse id on pick', async () => {
    useHandlers()
    let petalState: TransferPetalContainer | undefined
    const user = userEvent.setup()
    render(
      <TestHarness
        onPetal={(values) => {
          petalState = values
        }}
      />,
    )

    await searchDestination(user)

    await vi.waitFor(() => {
      expect(petalState?.petal.transferInfo.destinationWarehouseId).toBe(DESTINATION_WAREHOUSE_ID)
    })
  })

  it('excludes the source warehouse from the destination options', async () => {
    useHandlers()
    const user = userEvent.setup()
    render(<TestHarness />)

    const combo = screen.getByLabelText('مستودع الوجهة')
    await user.click(combo)
    await user.type(combo, 'مستودع')

    // Give the debounced loader time to resolve both warehouses.
    const options = await screen.findAllByRole('option')
    const labels = options.map((option) => option.textContent ?? '')
    expect(labels.some((label) => label.includes('المستودع المركزي'))).toBe(false)
    expect(labels.some((label) => label.includes('مستودع الفرع الشمالي'))).toBe(true)
  })

  it('reads an existing Transfer document destinations from the document endpoint, never /warehouses', async () => {
    const requestedWarehouseUrls: string[] = []
    server.use(
      http.get(`${API_BASE_URL}/warehouses`, ({ request }) => {
        requestedWarehouseUrls.push(new URL(request.url).pathname)
        return okPageJson([
          createWarehouse({ id: UNAUTHORIZED_WAREHOUSE_ID, name: 'مستودع غير مصرح' }),
        ])
      }),
    )
    const { requestedUrls } = useDocumentDestinationHandlers()
    const user = userEvent.setup()
    let petalState: TransferPetalContainer | undefined
    render(
      <TestHarness
        documentId={DOCUMENT_ID}
        onPetal={(values) => {
          petalState = values
        }}
      />,
    )

    await searchDestination(user)

    expect(requestedUrls).toEqual([
      `${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}/transfer-destinations`,
    ])
    // The general list is never consulted in document mode, so a warehouse the
    // destination endpoint did not authorize can never be offered.
    expect(requestedWarehouseUrls).toEqual([])
    expect(screen.queryByText('مستودع غير مصرح')).not.toBeInTheDocument()
    await vi.waitFor(() => {
      expect(petalState?.petal.transferInfo.destinationWarehouseId).toBe(DESTINATION_WAREHOUSE_ID)
    })
  })

  it('shows the Arabic error and no warehouse fallback when the document endpoint fails', async () => {
    const requestedWarehouseUrls: string[] = []
    server.use(
      http.get(`${API_BASE_URL}/warehouses`, ({ request }) => {
        requestedWarehouseUrls.push(new URL(request.url).pathname)
        return okPageJson([
          createWarehouse({ id: UNAUTHORIZED_WAREHOUSE_ID, name: 'مستودع غير مصرح' }),
        ])
      }),
    )
    useDocumentDestinationHandlers({ status: 404 })

    render(<TestHarness documentId={DOCUMENT_ID} />)

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'تعذر تحميل مستودعات الوجهة المتاحة.',
    )
    expect(screen.getByRole('button', { name: 'إعادة المحاولة' })).toBeInTheDocument()
    expect(screen.queryByText('مستودع غير مصرح')).not.toBeInTheDocument()
    expect(requestedWarehouseUrls).toEqual([])
  })

  it('renders a seeded destination by its resolved name, never the raw UUID (N-01)', () => {
    useDocumentDestinationHandlers({ destinations: [] })

    render(
      <TestHarness
        documentId={DOCUMENT_ID}
        initialOption={{ value: DESTINATION_WAREHOUSE_ID, label: 'مستودع الفرع الشمالي' }}
      />,
    )

    // The document-scoped list may not have loaded (or may no longer contain
    // the seeded id): the seed itself carries the label.
    expect(screen.getByLabelText('مستودع الوجهة')).toHaveValue('مستودع الفرع الشمالي')
    expect(document.body.textContent).not.toContain(DESTINATION_WAREHOUSE_ID)
  })

  it('shows the Arabic empty message when the document endpoint authorizes no destination', async () => {
    useDocumentDestinationHandlers({ destinations: [] })
    const user = userEvent.setup()
    render(<TestHarness documentId={DOCUMENT_ID} />)

    const combo = screen.getByLabelText('مستودع الوجهة')
    await user.click(combo)
    await user.type(combo, 'مستودع')

    expect(await screen.findByText('لا توجد مستودعات نشطة مطابقة ضمن نطاقك.')).toBeInTheDocument()
  })
})
