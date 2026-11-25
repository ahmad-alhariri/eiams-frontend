import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HttpResponse, http } from 'msw'
import type { PropsWithChildren } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'

import { MaterialUnitConversions } from '@/modules/catalog/components/material-unit-conversions'
import { errJson, okJson, okPageJson } from '@/test/msw/envelope'
import { server } from '@/test/msw/server'
import { fixtureUuid } from '@/test/msw/factories'
import type {
  Material,
  MaterialUnitConversion,
  UnitOfMeasure,
} from '@/modules/catalog/types/catalog.types'

const API_BASE_URL = '/api/v1'

const MATERIAL_ID = fixtureUuid(60)
const BASE_UNIT_ID = fixtureUuid(23)
const CARTON_UNIT_ID = fixtureUuid(26)

vi.mock('@/modules/auth/hooks/use-active-scope-context', () => ({
  useActiveScopeContext: () => ({ activeScopeCacheKey: { kind: 'enterprise' as const } }),
}))
vi.mock('@/modules/auth/hooks/use-permission', () => ({
  usePermission: () => ({ has: () => true }),
}))
vi.mock('@/shared/ui/toast-manager', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

function makeMaterial(): Material {
  return {
    id: MATERIAL_ID,
    familyId: fixtureUuid(22),
    nameAr: 'حاسوب مكتبي',
    nameEn: null,
    code: 'IT-HW-PC-001',
    materialKind: 'Consumable',
    trackingType: 'Quantity',
    hasExpiry: false,
    requiresAssetNumber: false,
    catalogVersion: 1,
    attributes: null,
    status: 'Active',
    materialDomainId: fixtureUuid(20),
    materialDomainName: 'تقنية المعلومات',
    baseUnitId: BASE_UNIT_ID,
    baseUnitSymbol: 'EA',
  }
}

function makeUnit(id: string, name: string): UnitOfMeasure {
  return {
    id,
    name,
    symbol: name.slice(0, 3).toUpperCase(),
    unitType: 'Quantity',
    status: 'Active',
  }
}

function makeConversion(
  id: string,
  overrides: Partial<MaterialUnitConversion> = {},
): MaterialUnitConversion {
  return {
    id,
    materialId: MATERIAL_ID,
    fromUnitId: CARTON_UNIT_ID,
    toBaseUnitId: BASE_UNIT_ID,
    factor: 12,
    status: 'Active',
    rowVersion: 3,
    ...overrides,
  }
}

function createWrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return function QueryWrapper({ children }: PropsWithChildren) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>
  }
}

describe('MaterialUnitConversions', () => {
  it('loads the unit reference at the backend maximum and admits the limit', async () => {
    const material = makeMaterial()
    const conversion = makeConversion(fixtureUuid(33))
    const unitRequests: Array<{ page: string | null; pageSize: string | null }> = []
    server.use(
      http.get(`${API_BASE_URL}/catalog/materials/${MATERIAL_ID}/unit-conversions`, () =>
        okPageJson([conversion]),
      ),
      http.get(`${API_BASE_URL}/catalog/units-of-measure`, ({ request }) => {
        const params = new URL(request.url).searchParams
        unitRequests.push({ page: params.get('page'), pageSize: params.get('pageSize') })
        return okPageJson([makeUnit(BASE_UNIT_ID, 'قطعة'), makeUnit(CARTON_UNIT_ID, 'كرتونة')], {
          page: 1,
          pageSize: 100,
          totalCount: 140,
        })
      }),
    )

    render(<MaterialUnitConversions material={material} />, { wrapper: createWrapper() })

    // The picker resolves the base unit's `unitType` from this list, so an
    // unparameterised request (the server default of 20) would filter on a type
    // it never received. It is bounded at the backend maximum, never above it.
    await waitFor(() => expect(unitRequests.length).toBeGreaterThan(0))
    expect(unitRequests[0]).toEqual({ page: '1', pageSize: '100' })
    expect(await screen.findByText(/أول مئة وحدة قياس/)).toBeInTheDocument()
  })

  it('renders the flat wire shape: resolved unit label and numeric factor', async () => {
    const material = makeMaterial()
    const conversion = makeConversion(fixtureUuid(33))
    server.use(
      http.get(`${API_BASE_URL}/catalog/materials/${MATERIAL_ID}/unit-conversions`, () =>
        okPageJson([conversion]),
      ),
      http.get(`${API_BASE_URL}/catalog/units-of-measure`, () =>
        okPageJson([makeUnit(BASE_UNIT_ID, 'قطعة'), makeUnit(CARTON_UNIT_ID, 'كرتونة')]),
      ),
    )

    render(<MaterialUnitConversions material={material} />, { wrapper: createWrapper() })

    expect(await screen.findByText('كرتونة')).toBeInTheDocument()
    expect(screen.getByText('12')).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'الحالة' })).toBeInTheDocument()
    expect(screen.getByText('نشط')).toBeInTheDocument()
  })

  it('removes a conversion through the DELETE route after an Arabic confirmation', async () => {
    const material = makeMaterial()
    const conversion = makeConversion(fixtureUuid(33))
    const methods: Array<{ method: string; expectedRowVersion: string | null }> = []
    const user = userEvent.setup()
    server.use(
      http.get(`${API_BASE_URL}/catalog/materials/${MATERIAL_ID}/unit-conversions`, () =>
        okPageJson([conversion]),
      ),
      http.get(`${API_BASE_URL}/catalog/units-of-measure`, () =>
        okPageJson([makeUnit(CARTON_UNIT_ID, 'كرتونة')]),
      ),
      http.delete(
        `${API_BASE_URL}/catalog/materials/${MATERIAL_ID}/unit-conversions/${conversion.id}`,
        ({ request }) => {
          methods.push({
            method: request.method,
            expectedRowVersion: new URL(request.url).searchParams.get('expectedRowVersion'),
          })
          return new HttpResponse(null, { status: 204 })
        },
      ),
      http.put(
        `${API_BASE_URL}/catalog/materials/:materialId/unit-conversions/:conversionId`,
        () => {
          methods.push({ method: 'PUT', expectedRowVersion: null })
          return new HttpResponse(null, { status: 204 })
        },
      ),
    )

    render(<MaterialUnitConversions material={material} />, { wrapper: createWrapper() })

    await user.click(await screen.findByRole('button', { name: 'إزالة التحويل كرتونة' }))
    const confirmation = await screen.findByRole('alertdialog', { name: 'إزالة وحدة بديلة' })
    await user.click(within(confirmation).getByRole('button', { name: 'إزالة التحويل' }))

    await waitFor(() => expect(methods).toEqual([{ method: 'DELETE', expectedRowVersion: '3' }]))
  })

  it('leaves the row in place when the server refuses the removal', async () => {
    const material = makeMaterial()
    const conversion = makeConversion(fixtureUuid(33))
    const user = userEvent.setup()
    server.use(
      http.get(`${API_BASE_URL}/catalog/materials/${MATERIAL_ID}/unit-conversions`, () =>
        okPageJson([conversion]),
      ),
      http.get(`${API_BASE_URL}/catalog/units-of-measure`, () =>
        okPageJson([makeUnit(CARTON_UNIT_ID, 'كرتونة')]),
      ),
      http.delete(
        `${API_BASE_URL}/catalog/materials/${MATERIAL_ID}/unit-conversions/${conversion.id}`,
        () => errJson(409, { code: 'CONFLICT', message: 'refused' }),
      ),
    )

    render(<MaterialUnitConversions material={material} />, { wrapper: createWrapper() })

    await user.click(await screen.findByRole('button', { name: 'إزالة التحويل كرتونة' }))
    await user.click(await screen.findByRole('button', { name: 'إزالة التحويل' }))

    // Nothing about the row is assumed to have changed, and the confirm dialog
    // does not claim a success it did not get.
    await waitFor(() => expect(screen.getByText('كرتونة')).toBeInTheDocument())
  })

  it('isolates the opt-in history cache and renders archived rows read-only', async () => {
    const user = userEvent.setup()
    const active = makeConversion(fixtureUuid(33))
    const activeOnAnotherTablePage = makeConversion(fixtureUuid(35), {
      fromUnitId: fixtureUuid(28),
    })
    const archived = makeConversion(fixtureUuid(34), {
      status: 'Archived',
      fromUnitId: fixtureUuid(27),
      rowVersion: 8,
    })
    const historyFlags: Array<string | null> = []
    const requestedPages: Array<string | null> = []
    const createAvailabilityPages: Array<string | null> = []
    let releaseTablePageTwo: (() => void) | undefined
    let markTablePageTwoRequested: (() => void) | undefined
    const tablePageTwoRequested = new Promise<void>((resolve) => {
      markTablePageTwoRequested = resolve
    })
    const tablePageTwoWait = new Promise<void>((resolve) => {
      releaseTablePageTwo = resolve
    })
    server.use(
      http.get(
        `${API_BASE_URL}/catalog/materials/${MATERIAL_ID}/unit-conversions`,
        async ({ request }) => {
          const params = new URL(request.url).searchParams
          historyFlags.push(params.get('includeArchived'))
          requestedPages.push(params.get('page'))
          if (params.get('pageSize') === '100') {
            createAvailabilityPages.push(params.get('page'))
            return okPageJson(params.get('page') === '2' ? [activeOnAnotherTablePage] : [active], {
              page: Number(params.get('page') ?? 1),
              pageSize: 100,
              totalCount: 2,
              totalPages: 2,
            })
          }
          if (params.get('includeArchived') !== 'true' && params.get('page') === '2') {
            markTablePageTwoRequested?.()
            await tablePageTwoWait
            return okPageJson([activeOnAnotherTablePage], {
              page: 2,
              pageSize: 10,
              totalCount: 30,
              totalPages: 3,
            })
          }
          return okPageJson(
            params.get('includeArchived') === 'true' ? [active, archived] : [active],
            {
              page: Number(params.get('page') ?? 1),
              pageSize: Number(params.get('pageSize') ?? 10),
              totalCount: 30,
              totalPages: 3,
            },
          )
        },
      ),
      http.get(`${API_BASE_URL}/catalog/units-of-measure`, () =>
        okPageJson([
          makeUnit(BASE_UNIT_ID, 'قطعة'),
          makeUnit(CARTON_UNIT_ID, 'كرتونة'),
          makeUnit(fixtureUuid(27), 'صندوق'),
          makeUnit(fixtureUuid(28), 'حزمة'),
        ]),
      ),
    )

    render(<MaterialUnitConversions material={makeMaterial()} />, { wrapper: createWrapper() })
    expect(await screen.findByText('كرتونة')).toBeInTheDocument()
    expect(historyFlags).toContain('false')
    await user.click(screen.getByRole('button', { name: 'الصفحة التالية' }))
    await waitFor(() => expect(requestedPages).toContain('2'))
    await tablePageTwoRequested
    expect(screen.getByRole('button', { name: 'تعديل التحويل كرتونة' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'استبدال التحويل كرتونة' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'أرشفة التحويل كرتونة' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'إزالة التحويل كرتونة' })).toBeDisabled()
    releaseTablePageTwo?.()
    await waitFor(() => expect(screen.getByText('حزمة')).toBeInTheDocument())
    expect(screen.getByRole('button', { name: 'تعديل التحويل حزمة' })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: 'إظهار السجل المؤرشف' }))
    expect(await screen.findByText('صندوق')).toBeInTheDocument()
    expect(historyFlags).toContain('true')
    expect(requestedPages.at(-1)).toBe('1')
    expect(screen.getByText('للقراءة فقط')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'تعديل التحويل صندوق' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'إضافة وحدة بديلة' }))
    const unitSelect = screen.getByRole('combobox', { name: 'الوحدة البديلة' })
    await user.click(unitSelect)
    expect(await screen.findByRole('option', { name: 'صندوق' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'حزمة' })).not.toBeInTheDocument()
    expect(createAvailabilityPages).toEqual(['1', '2'])
    await user.keyboard('{Escape}')
    await user.click(screen.getByRole('button', { name: 'إلغاء' }))

    await user.click(screen.getByRole('button', { name: 'إخفاء السجل المؤرشف' }))
    await waitFor(() => expect(screen.queryByText('صندوق')).not.toBeInTheDocument())
    expect(screen.getByText('كرتونة')).toBeInTheDocument()
  })

  it('archives with the reviewed rowVersion and states no active successor is created', async () => {
    const user = userEvent.setup()
    const conversion = makeConversion(fixtureUuid(33), { rowVersion: 12 })
    const bodies: unknown[] = []
    server.use(
      http.get(`${API_BASE_URL}/catalog/materials/${MATERIAL_ID}/unit-conversions`, () =>
        okPageJson([conversion]),
      ),
      http.get(`${API_BASE_URL}/catalog/units-of-measure`, () =>
        okPageJson([makeUnit(CARTON_UNIT_ID, 'كرتونة')]),
      ),
      http.post(
        `${API_BASE_URL}/catalog/materials/${MATERIAL_ID}/unit-conversions/${conversion.id}/archive`,
        async ({ request }) => {
          bodies.push(await request.json())
          return new HttpResponse(null, { status: 204 })
        },
      ),
    )

    render(<MaterialUnitConversions material={makeMaterial()} />, { wrapper: createWrapper() })
    await user.click(await screen.findByRole('button', { name: 'أرشفة التحويل كرتونة' }))
    const confirmation = await screen.findByRole('alertdialog', { name: 'أرشفة تحويل وحدة' })
    expect(within(confirmation).getByText(/لن يبقى له بديل نشط تلقائياً/)).toBeInTheDocument()
    await user.click(within(confirmation).getByRole('button', { name: 'أرشفة التحويل' }))
    await waitFor(() => expect(bodies).toEqual([{ expectedRowVersion: 12 }]))
  })

  it('replaces via one versioned POST, without sequential DELETE or PUT', async () => {
    const user = userEvent.setup()
    const conversion = makeConversion(fixtureUuid(33), { rowVersion: 9 })
    const requests: Array<{ method: string; path: string; body?: unknown }> = []
    server.use(
      http.get(`${API_BASE_URL}/catalog/materials/${MATERIAL_ID}/unit-conversions`, () =>
        okPageJson([conversion]),
      ),
      http.get(`${API_BASE_URL}/catalog/units-of-measure`, () =>
        okPageJson([makeUnit(CARTON_UNIT_ID, 'كرتونة')]),
      ),
      http.post(
        `${API_BASE_URL}/catalog/materials/${MATERIAL_ID}/unit-conversions/${conversion.id}/replace`,
        async ({ request }) => {
          requests.push({
            method: request.method,
            path: new URL(request.url).pathname,
            body: await request.json(),
          })
          return okJson({ id: fixtureUuid(35) })
        },
      ),
      http.delete(
        `${API_BASE_URL}/catalog/materials/${MATERIAL_ID}/unit-conversions/${conversion.id}`,
        () => {
          requests.push({ method: 'DELETE', path: 'unexpected' })
          return new HttpResponse(null, { status: 204 })
        },
      ),
      http.put(
        `${API_BASE_URL}/catalog/materials/${MATERIAL_ID}/unit-conversions/${conversion.id}`,
        () => {
          requests.push({ method: 'PUT', path: 'unexpected' })
          return new HttpResponse(null, { status: 204 })
        },
      ),
    )

    render(<MaterialUnitConversions material={makeMaterial()} />, { wrapper: createWrapper() })
    await user.click(await screen.findByRole('button', { name: 'استبدال التحويل كرتونة' }))
    const factor = screen.getByRole('spinbutton', { name: 'عامل التحويل إلى EA' })
    await user.clear(factor)
    await user.type(factor, '14')
    await user.click(screen.getByRole('button', { name: 'استبدال التحويل' }))

    await waitFor(() =>
      expect(requests).toEqual([
        {
          method: 'POST',
          path: `${API_BASE_URL}/catalog/materials/${MATERIAL_ID}/unit-conversions/${conversion.id}/replace`,
          body: { factor: 14, expectedRowVersion: 9 },
        },
      ]),
    )
  })

  it('refreshes the row after a stale version conflict without retrying the write', async () => {
    const user = userEvent.setup()
    const conversion = makeConversion(fixtureUuid(33), { rowVersion: 2 })
    let writes = 0
    let reads = 0
    server.use(
      http.get(`${API_BASE_URL}/catalog/materials/${MATERIAL_ID}/unit-conversions`, () => {
        reads += 1
        return okPageJson([reads === 1 ? conversion : { ...conversion, factor: 16, rowVersion: 3 }])
      }),
      http.get(`${API_BASE_URL}/catalog/units-of-measure`, () =>
        okPageJson([makeUnit(CARTON_UNIT_ID, 'كرتونة')]),
      ),
      http.put(
        `${API_BASE_URL}/catalog/materials/${MATERIAL_ID}/unit-conversions/${conversion.id}`,
        () => {
          writes += 1
          return errJson(409, {
            code: 'MaterialUnitConversions.RowVersionMismatch',
            message: 'refresh required',
          })
        },
      ),
    )

    render(<MaterialUnitConversions material={makeMaterial()} />, { wrapper: createWrapper() })
    await user.click(await screen.findByRole('button', { name: 'تعديل التحويل كرتونة' }))
    const factor = screen.getByRole('spinbutton', { name: 'عامل التحويل إلى EA' })
    await user.clear(factor)
    await user.type(factor, '15')
    await user.click(screen.getByRole('button', { name: 'حفظ التعديلات' }))

    expect(await screen.findByText('16')).toBeInTheDocument()
    expect(reads).toBe(2)
    expect(writes).toBe(1)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})
