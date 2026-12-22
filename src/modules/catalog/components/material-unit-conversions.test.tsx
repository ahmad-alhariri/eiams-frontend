import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HttpResponse, http } from 'msw'
import type { PropsWithChildren } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'

import { MaterialUnitConversions } from '@/modules/catalog/components/material-unit-conversions'
import { errJson, okPageJson } from '@/test/msw/envelope'
import { server } from '@/test/msw/server'
import { fixtureUuid } from '@/test/msw/factories'
import { toast } from '@/shared/ui/toast-manager'
import type {
  Material,
  MaterialUnitConversion,
  UnitOfMeasure,
} from '@/modules/catalog/types/catalog.types'

const API_BASE_URL = '/api/v1'

const MATERIAL_ID = fixtureUuid(60)
const BASE_UNIT_ID = fixtureUuid(23)
const CARTON_UNIT_ID = fixtureUuid(26)
const BOX_UNIT_ID = fixtureUuid(27)
const BUNDLE_UNIT_ID = fixtureUuid(28)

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
    rowVersion: 1,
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
    // A conversion carries no status, so the old "الحالة" column is gone: the
    // lifecycle is DELETE, not a status change no route serves.
    expect(screen.queryByRole('columnheader', { name: 'الحالة' })).not.toBeInTheDocument()
  })

  it('updates a conversion with the selected row version in the body', async () => {
    const material = makeMaterial()
    // A version no default would produce: the body must echo THIS row's token.
    const conversion = makeConversion(fixtureUuid(33), { rowVersion: 9 })
    const updateBodies: unknown[] = []
    const user = userEvent.setup()
    server.use(
      http.get(`${API_BASE_URL}/catalog/materials/${MATERIAL_ID}/unit-conversions`, () =>
        okPageJson([conversion]),
      ),
      http.get(`${API_BASE_URL}/catalog/units-of-measure`, () =>
        okPageJson([makeUnit(BASE_UNIT_ID, 'قطعة'), makeUnit(CARTON_UNIT_ID, 'كرتونة')]),
      ),
      http.put(
        `${API_BASE_URL}/catalog/materials/${MATERIAL_ID}/unit-conversions/${conversion.id}`,
        async ({ request }) => {
          updateBodies.push(await request.json())
          return new HttpResponse(null, { status: 204 })
        },
      ),
    )

    render(<MaterialUnitConversions material={material} />, { wrapper: createWrapper() })

    await user.click(await screen.findByRole('button', { name: 'تعديل التحويل كرتونة' }))
    const factor = await screen.findByRole('spinbutton', { name: /عامل التحويل/ })
    await user.clear(factor)
    await user.type(factor, '15')
    await user.click(screen.getByRole('button', { name: 'حفظ التعديلات' }))

    // UpdateController binds `{ factor, expectedRowVersion }`; omitting the
    // token is a 400 and a fabricated one is a 409 against another revision.
    await waitFor(() => expect(updateBodies).toEqual([{ factor: 15, expectedRowVersion: 9 }]))
  })

  it('refuses a stale update with the loaded token and recovers only by explicit reload', async () => {
    const material = makeMaterial()
    const conversionId = fixtureUuid(33)
    // The client read this row, another writer then saved version 2.
    const staleRow = makeConversion(conversionId, { rowVersion: 1, factor: 12 })
    let serverRow = makeConversion(conversionId, { rowVersion: 2, factor: 20 })
    let listCalls = 0
    const updateBodies: Array<{ factor: number; expectedRowVersion: number }> = []
    const user = userEvent.setup()
    vi.clearAllMocks()
    server.use(
      http.get(`${API_BASE_URL}/catalog/materials/${MATERIAL_ID}/unit-conversions`, () => {
        listCalls += 1
        return okPageJson([listCalls === 1 ? staleRow : serverRow])
      }),
      http.get(`${API_BASE_URL}/catalog/units-of-measure`, () =>
        okPageJson([makeUnit(BASE_UNIT_ID, 'قطعة'), makeUnit(CARTON_UNIT_ID, 'كرتونة')]),
      ),
      http.put(
        `${API_BASE_URL}/catalog/materials/${MATERIAL_ID}/unit-conversions/${conversionId}`,
        async ({ request }) => {
          const body = (await request.json()) as { factor: number; expectedRowVersion: number }
          updateBodies.push(body)
          if (body.expectedRowVersion !== serverRow.rowVersion) {
            return errJson(409, {
              code: 'MATERIAL_UNIT_CONVERSIONS_ROW_VERSION_MISMATCH',
              message: 'The conversion changed since it was read.',
              details: {
                conversion_id: conversionId,
                expected_row_version: body.expectedRowVersion,
                current_row_version: serverRow.rowVersion,
              },
            })
          }
          serverRow = { ...serverRow, factor: body.factor, rowVersion: serverRow.rowVersion + 1 }
          return new HttpResponse(null, { status: 204 })
        },
      ),
    )

    render(<MaterialUnitConversions material={material} />, { wrapper: createWrapper() })

    await user.click(await screen.findByRole('button', { name: 'تعديل التحويل كرتونة' }))
    const factor = await screen.findByRole('spinbutton', { name: /عامل التحويل/ })
    await user.clear(factor)
    await user.type(factor, '15')
    await user.click(screen.getByRole('button', { name: 'حفظ التعديلات' }))

    // The SELECTED row's token (1) leaves, never the server's newer one (2):
    // the refusal must not silently upgrade the pending edit to the new row.
    await waitFor(() => expect(updateBodies).toEqual([{ factor: 15, expectedRowVersion: 1 }]))
    const recovery = await screen.findByRole('alertdialog', {
      name: 'تغيّر تحويل وحدة المادة على خادم النظام',
    })
    // The stale form is closed, so nothing can resubmit the old edit, and a
    // failed write did not invalidate the list (the hooks invalidate on
    // success only).
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'حفظ التعديلات' })).not.toBeInTheDocument(),
    )
    expect(toast.error).not.toHaveBeenCalled()
    expect(listCalls).toBe(1)

    await user.click(within(recovery).getByRole('button', { name: 'تحميل النسخة الحالية' }))

    await waitFor(() => expect(listCalls).toBe(2))
    await waitFor(() =>
      expect(
        screen.queryByRole('alertdialog', {
          name: 'تغيّر تحويل وحدة المادة على خادم النظام',
        }),
      ).not.toBeInTheDocument(),
    )
    // Recovery is a READ: it never resubmits the refused write.
    expect(updateBodies).toHaveLength(1)

    await user.click(await screen.findByRole('button', { name: 'تعديل التحويل كرتونة' }))
    const refreshedFactor = await screen.findByRole('spinbutton', { name: /عامل التحويل/ })
    // The abandoned edit (15) is not carried over: the refreshed server row
    // (20) is what the next edit starts from, with its own token.
    expect(refreshedFactor).toHaveValue(20)
    await user.clear(refreshedFactor)
    await user.type(refreshedFactor, '25')
    await user.click(screen.getByRole('button', { name: 'حفظ التعديلات' }))
    await waitFor(() => expect(updateBodies[1]).toEqual({ factor: 25, expectedRowVersion: 2 }))
  })

  it('removes a conversion through the DELETE route after an Arabic confirmation', async () => {
    const material = makeMaterial()
    const conversion = makeConversion(fixtureUuid(33), { rowVersion: 9 })
    const methods: string[] = []
    const deleteUrls: string[] = []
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
          methods.push('DELETE')
          deleteUrls.push(request.url)
          return new HttpResponse(null, { status: 204 })
        },
      ),
      http.put(
        `${API_BASE_URL}/catalog/materials/:materialId/unit-conversions/:conversionId`,
        () => {
          methods.push('PUT')
          return new HttpResponse(null, { status: 204 })
        },
      ),
    )

    render(<MaterialUnitConversions material={material} />, { wrapper: createWrapper() })

    await user.click(await screen.findByRole('button', { name: 'إزالة التحويل كرتونة' }))
    const confirmation = await screen.findByRole('alertdialog', { name: 'إزالة وحدة بديلة' })
    await user.click(within(confirmation).getByRole('button', { name: 'إزالة التحويل' }))

    await waitFor(() => expect(methods).toEqual(['DELETE']))
    // RemoveController binds `[FromQuery, BindRequired] int expectedRowVersion`;
    // the SELECTED row's token rides the query string, not the path or a body.
    expect(new URL(deleteUrls[0] ?? '').searchParams.get('expectedRowVersion')).toBe('9')
  })

  it('drops a stale removal target and keeps recovery disabled while reloading', async () => {
    const material = makeMaterial()
    const conversionId = fixtureUuid(33)
    const staleRow = makeConversion(conversionId, { rowVersion: 1 })
    const serverRow = makeConversion(conversionId, { rowVersion: 2 })
    let listCalls = 0
    let releaseRefresh: (() => void) | undefined
    const deleteUrls: string[] = []
    const user = userEvent.setup()
    vi.clearAllMocks()
    server.use(
      http.get(`${API_BASE_URL}/catalog/materials/${MATERIAL_ID}/unit-conversions`, async () => {
        listCalls += 1
        if (listCalls === 1) return okPageJson([staleRow])
        await new Promise<void>((resolve) => {
          releaseRefresh = resolve
        })
        return okPageJson([serverRow])
      }),
      http.get(`${API_BASE_URL}/catalog/units-of-measure`, () =>
        okPageJson([makeUnit(CARTON_UNIT_ID, 'كرتونة')]),
      ),
      http.delete(
        `${API_BASE_URL}/catalog/materials/${MATERIAL_ID}/unit-conversions/${conversionId}`,
        ({ request }) => {
          deleteUrls.push(request.url)
          return errJson(409, {
            code: 'MATERIAL_UNIT_CONVERSIONS_ROW_VERSION_MISMATCH',
            message: 'The conversion changed since it was read.',
          })
        },
      ),
    )

    render(<MaterialUnitConversions material={material} />, { wrapper: createWrapper() })

    await user.click(await screen.findByRole('button', { name: 'إزالة التحويل كرتونة' }))
    await user.click(await screen.findByRole('button', { name: 'إزالة التحويل' }))

    const recovery = await screen.findByRole('alertdialog', {
      name: 'تغيّر تحويل وحدة المادة على خادم النظام',
    })
    // The captured destructive target is gone: no button can repeat the
    // DELETE with the refused token, and the recovery dialog is the only
    // answer (no generic error toast).
    await waitFor(() =>
      expect(
        screen.queryByRole('alertdialog', { name: 'إزالة وحدة بديلة' }),
      ).not.toBeInTheDocument(),
    )
    expect(deleteUrls).toHaveLength(1)
    expect(toast.error).not.toHaveBeenCalled()

    await user.click(within(recovery).getByRole('button', { name: 'تحميل النسخة الحالية' }))
    await waitFor(() => expect(releaseRefresh).toBeDefined())

    // While the reload is in flight neither recovery action is usable, so no
    // stale destructive retry is reachable through it either.
    expect(within(recovery).getByRole('button', { name: 'جارٍ التحميل...' })).toBeDisabled()
    expect(within(recovery).getByRole('button', { name: 'البقاء على المعروض' })).toBeDisabled()

    releaseRefresh?.()
    await waitFor(() =>
      expect(
        screen.queryByRole('alertdialog', {
          name: 'تغيّر تحويل وحدة المادة على خادم النظام',
        }),
      ).not.toBeInTheDocument(),
    )
    expect(deleteUrls).toHaveLength(1)
  })

  it('keeps a rejected row blocked for writes after staying on the stale view', async () => {
    const material = makeMaterial()
    const conversionId = fixtureUuid(33)
    const staleRow = makeConversion(conversionId, { rowVersion: 1 })
    const deleteUrls: string[] = []
    const user = userEvent.setup()
    vi.clearAllMocks()
    server.use(
      http.get(`${API_BASE_URL}/catalog/materials/${MATERIAL_ID}/unit-conversions`, () =>
        okPageJson([staleRow]),
      ),
      http.get(`${API_BASE_URL}/catalog/units-of-measure`, () =>
        okPageJson([makeUnit(CARTON_UNIT_ID, 'كرتونة')]),
      ),
      http.delete(
        `${API_BASE_URL}/catalog/materials/${MATERIAL_ID}/unit-conversions/${conversionId}`,
        ({ request }) => {
          deleteUrls.push(request.url)
          return errJson(409, {
            code: 'MATERIAL_UNIT_CONVERSIONS_ROW_VERSION_MISMATCH',
            message: 'The conversion changed since it was read.',
          })
        },
      ),
    )

    render(<MaterialUnitConversions material={material} />, { wrapper: createWrapper() })

    await user.click(await screen.findByRole('button', { name: 'إزالة التحويل كرتونة' }))
    await user.click(await screen.findByRole('button', { name: 'إزالة التحويل' }))
    const recovery = await screen.findByRole('alertdialog', {
      name: 'تغيّر تحويل وحدة المادة على خادم النظام',
    })

    // Staying closes the dialog but does NOT make the rejected row writable.
    await user.click(within(recovery).getByRole('button', { name: 'البقاء على المعروض' }))
    await waitFor(() =>
      expect(
        screen.queryByRole('alertdialog', {
          name: 'تغيّر تحويل وحدة المادة على خادم النظام',
        }),
      ).not.toBeInTheDocument(),
    )
    expect(screen.getByRole('button', { name: 'إزالة التحويل كرتونة' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'تعديل التحويل كرتونة' })).toBeDisabled()
    // The read-only Arabic view and an explicit reload path stay available.
    expect(screen.getByText('كرتونة')).toBeInTheDocument()
    expect(screen.getByText(/التعديل والإزالة معطّلان لهذا الصف/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'إعادة تحميل النسخة الحالية' })).toBeEnabled()

    // The disabled action cannot reopen the confirmation...
    await user.click(screen.getByRole('button', { name: 'إزالة التحويل كرتونة' }))
    expect(screen.queryByRole('alertdialog', { name: 'إزالة وحدة بديلة' })).not.toBeInTheDocument()
    // ...so the same stale DELETE is not sent twice.
    expect(deleteUrls).toHaveLength(1)
  })

  it('keeps a rejected row blocked after a failed reload and sends the fresh token after a successful one', async () => {
    const material = makeMaterial()
    const conversionId = fixtureUuid(33)
    const staleRow = makeConversion(conversionId, { rowVersion: 1 })
    const serverRow = makeConversion(conversionId, { rowVersion: 2 })
    let listCalls = 0
    const deleteVersions: Array<string | null> = []
    const user = userEvent.setup()
    vi.clearAllMocks()
    server.use(
      http.get(`${API_BASE_URL}/catalog/materials/${MATERIAL_ID}/unit-conversions`, () => {
        listCalls += 1
        if (listCalls === 1) return okPageJson([staleRow])
        if (listCalls === 2) return errJson(500, { code: 'SERVER_FAILURE', message: 'boom' })
        return okPageJson([serverRow])
      }),
      http.get(`${API_BASE_URL}/catalog/units-of-measure`, () =>
        okPageJson([makeUnit(CARTON_UNIT_ID, 'كرتونة')]),
      ),
      http.delete(
        `${API_BASE_URL}/catalog/materials/${MATERIAL_ID}/unit-conversions/${conversionId}`,
        ({ request }) => {
          const version = new URL(request.url).searchParams.get('expectedRowVersion')
          deleteVersions.push(version)
          return version === String(serverRow.rowVersion)
            ? new HttpResponse(null, { status: 204 })
            : errJson(409, {
                code: 'MATERIAL_UNIT_CONVERSIONS_ROW_VERSION_MISMATCH',
                message: 'The conversion changed since it was read.',
              })
        },
      ),
    )

    render(<MaterialUnitConversions material={material} />, { wrapper: createWrapper() })

    await user.click(await screen.findByRole('button', { name: 'إزالة التحويل كرتونة' }))
    await user.click(await screen.findByRole('button', { name: 'إزالة التحويل' }))
    const recovery = await screen.findByRole('alertdialog', {
      name: 'تغيّر تحويل وحدة المادة على خادم النظام',
    })

    // The first authoritative reload fails: the row must stay blocked.
    await user.click(within(recovery).getByRole('button', { name: 'تحميل النسخة الحالية' }))
    await waitFor(() => expect(listCalls).toBe(2))
    expect(await screen.findByText(/تعذّر تحميل النسخة الحالية من الخادم/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'إزالة التحويل كرتونة' })).not.toBeInTheDocument()

    // Retrying the reload is the ONLY way forward: it succeeds, and the
    // reviewed server row is what the next removal uses.
    await user.click(screen.getByRole('button', { name: 'إعادة تحميل النسخة الحالية' }))
    await waitFor(() => expect(listCalls).toBe(3))
    await waitFor(() =>
      expect(screen.queryByText(/تعذّر تحميل النسخة الحالية من الخادم/)).not.toBeInTheDocument(),
    )
    const removeAgain = screen.getByRole('button', { name: 'إزالة التحويل كرتونة' })
    expect(removeAgain).toBeEnabled()
    await user.click(removeAgain)
    await user.click(await screen.findByRole('button', { name: 'إزالة التحويل' }))

    // 1 was the rejected token; 2 is the version the user just reviewed.
    await waitFor(() => expect(deleteVersions).toEqual(['1', '2']))
    expect(toast.success).toHaveBeenCalled()
  })

  it('leaves the row in place when the server refuses the removal', async () => {
    const material = makeMaterial()
    const conversion = makeConversion(fixtureUuid(33))
    const user = userEvent.setup()
    vi.clearAllMocks()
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
    // A 409 that is NOT the conversion concurrency code keeps the ordinary
    // Arabic error path and never opens the stale-row recovery.
    await waitFor(() => expect(toast.error).toHaveBeenCalled())
    expect(
      screen.queryByRole('alertdialog', {
        name: 'تغيّر تحويل وحدة المادة على خادم النظام',
      }),
    ).not.toBeInTheDocument()
  })

  it('keeps every rejected row blocked across dismissals and failed reloads until its own revision changes', async () => {
    const material = makeMaterial()
    const cartonId = fixtureUuid(33)
    const boxId = fixtureUuid(34)
    const bundleId = fixtureUuid(35)
    const cartonStale = makeConversion(cartonId, { rowVersion: 1 })
    const cartonServer = makeConversion(cartonId, { rowVersion: 2, factor: 20 })
    const boxStale = makeConversion(boxId, { fromUnitId: BOX_UNIT_ID, rowVersion: 3, factor: 6 })
    const boxServer = makeConversion(boxId, { fromUnitId: BOX_UNIT_ID, rowVersion: 4, factor: 8 })
    const bundleRow = makeConversion(bundleId, {
      fromUnitId: BUNDLE_UNIT_ID,
      rowVersion: 5,
      factor: 24,
    })
    const rowLabels = new Map([
      [cartonId, 'A'],
      [boxId, 'B'],
      [bundleId, 'C'],
    ])
    const successTokens = new Map([
      [cartonId, '2'],
      [boxId, '4'],
      [bundleId, '5'],
    ])
    let listCalls = 0
    const deleteAttempts: string[] = []
    const user = userEvent.setup()
    vi.clearAllMocks()
    server.use(
      http.get(`${API_BASE_URL}/catalog/materials/${MATERIAL_ID}/unit-conversions`, () => {
        listCalls += 1
        if (listCalls === 1) return okPageJson([cartonStale, boxStale, bundleRow])
        if (listCalls === 2) return errJson(500, { code: 'SERVER_FAILURE', message: 'boom' })
        // Only the carton's revision moved; the box is still the refused one.
        if (listCalls === 3) return okPageJson([cartonServer, boxStale, bundleRow])
        return okPageJson([cartonServer, boxServer, bundleRow])
      }),
      http.get(`${API_BASE_URL}/catalog/units-of-measure`, () =>
        okPageJson([
          makeUnit(BASE_UNIT_ID, 'قطعة'),
          makeUnit(CARTON_UNIT_ID, 'كرتونة'),
          makeUnit(BOX_UNIT_ID, 'علبة'),
          makeUnit(BUNDLE_UNIT_ID, 'حزمة'),
        ]),
      ),
      http.delete(
        `${API_BASE_URL}/catalog/materials/${MATERIAL_ID}/unit-conversions/:conversionId`,
        ({ request, params }) => {
          const conversionId = String(params['conversionId'])
          const token = new URL(request.url).searchParams.get('expectedRowVersion')
          deleteAttempts.push(`${rowLabels.get(conversionId) ?? '?'}:${token}`)
          return token === successTokens.get(conversionId)
            ? new HttpResponse(null, { status: 204 })
            : errJson(409, {
                code: 'MATERIAL_UNIT_CONVERSIONS_ROW_VERSION_MISMATCH',
                message: 'The conversion changed since it was read.',
              })
        },
      ),
    )

    render(<MaterialUnitConversions material={material} />, { wrapper: createWrapper() })

    const rejectRow = async (unitLabelAr: string) => {
      await user.click(await screen.findByRole('button', { name: `إزالة التحويل ${unitLabelAr}` }))
      await user.click(await screen.findByRole('button', { name: 'إزالة التحويل' }))
      const recovery = await screen.findByRole('alertdialog', {
        name: 'تغيّر تحويل وحدة المادة على خادم النظام',
      })
      await user.click(within(recovery).getByRole('button', { name: 'البقاء على المعروض' }))
      await waitFor(() =>
        expect(
          screen.queryByRole('alertdialog', {
            name: 'تغيّر تحويل وحدة المادة على خادم النظام',
          }),
        ).not.toBeInTheDocument(),
      )
    }

    // The first refusal blocks ONLY its own row; the box stays usable.
    await rejectRow('كرتونة')
    expect(screen.getByRole('button', { name: 'إزالة التحويل كرتونة' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'تعديل التحويل كرتونة' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'إزالة التحويل علبة' })).toBeEnabled()

    // The second refusal must not overwrite the first: BOTH rows stay blocked
    // after both dialogs are dismissed, while the healthy bundle stays usable.
    await rejectRow('علبة')
    expect(screen.getByRole('button', { name: 'إزالة التحويل كرتونة' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'إزالة التحويل علبة' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'تعديل التحويل علبة' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'إزالة التحويل حزمة' })).toBeEnabled()
    expect(screen.getByText(/التعديل والإزالة معطّلان لهذه الصفوف/)).toBeInTheDocument()

    // A failed authoritative reload preserves every captured refusal.
    await user.click(screen.getByRole('button', { name: 'إعادة تحميل النسخة الحالية' }))
    await waitFor(() => expect(listCalls).toBe(2))
    expect(
      await screen.findByText(/تعذّر تحميل النسخة الحالية من الخادم، وتبقى التحويلات المرفوضة/),
    ).toBeInTheDocument()
    expect(deleteAttempts).toEqual(['A:1', 'B:3'])

    // The partial reload unblocks ONLY the row whose revision actually moved;
    // the box still carries its refused token, so it stays blocked. A reload
    // is a READ: no DELETE is resent by it.
    await user.click(screen.getByRole('button', { name: 'إعادة تحميل النسخة الحالية' }))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'إزالة التحويل كرتونة' })).toBeEnabled(),
    )
    expect(screen.getByRole('button', { name: 'إزالة التحويل علبة' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'إزالة التحويل حزمة' })).toBeEnabled()
    expect(deleteAttempts).toEqual(['A:1', 'B:3'])

    // Once the box's revision moves too, its own reload frees it.
    await user.click(screen.getByRole('button', { name: 'إعادة تحميل النسخة الحالية' }))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'إزالة التحويل علبة' })).toBeEnabled(),
    )
    expect(
      screen.queryByRole('button', { name: 'إعادة تحميل النسخة الحالية' }),
    ).not.toBeInTheDocument()
    expect(deleteAttempts).toEqual(['A:1', 'B:3'])

    // Fresh writes carry the CURRENT tokens the user reviewed (2 and 4),
    // never either refused one (1 and 3).
    await user.click(screen.getByRole('button', { name: 'إزالة التحويل كرتونة' }))
    await user.click(await screen.findByRole('button', { name: 'إزالة التحويل' }))
    await waitFor(() => expect(deleteAttempts).toEqual(['A:1', 'B:3', 'A:2']))
    await user.click(await screen.findByRole('button', { name: 'إزالة التحويل علبة' }))
    await user.click(await screen.findByRole('button', { name: 'إزالة التحويل' }))
    await waitFor(() => expect(deleteAttempts).toEqual(['A:1', 'B:3', 'A:2', 'B:4']))
  })

  it('does not let a reload resolve a conflict that arrived while it was reading', async () => {
    const material = makeMaterial()
    const cartonId = fixtureUuid(33)
    const boxId = fixtureUuid(34)
    const bundleId = fixtureUuid(35)
    const cartonStale = makeConversion(cartonId, { rowVersion: 1 })
    const cartonServer = makeConversion(cartonId, { rowVersion: 2, factor: 20 })
    const boxStale = makeConversion(boxId, { fromUnitId: BOX_UNIT_ID, rowVersion: 3, factor: 6 })
    const boxServer = makeConversion(boxId, { fromUnitId: BOX_UNIT_ID, rowVersion: 4, factor: 8 })
    const bundleStale = makeConversion(bundleId, {
      fromUnitId: BUNDLE_UNIT_ID,
      rowVersion: 5,
      factor: 24,
    })
    const bundleServer = makeConversion(bundleId, {
      fromUnitId: BUNDLE_UNIT_ID,
      rowVersion: 7,
      factor: 30,
    })
    const rowLabels = new Map([
      [cartonId, 'A'],
      [boxId, 'B'],
      [bundleId, 'C'],
    ])
    let listCalls = 0
    let releaseRead: (() => void) | undefined
    const deleteAttempts: string[] = []
    const user = userEvent.setup()
    vi.clearAllMocks()
    server.use(
      http.get(`${API_BASE_URL}/catalog/materials/${MATERIAL_ID}/unit-conversions`, async () => {
        listCalls += 1
        if (listCalls === 1) return okPageJson([cartonStale, boxStale, bundleStale])
        if (listCalls === 2) {
          await new Promise<void>((resolve) => {
            releaseRead = resolve
          })
          return okPageJson([cartonServer, boxServer, bundleServer])
        }
        // The bundle is gone from a complete page: absence resolves the
        // conflict that arrived during the earlier read.
        return okPageJson([cartonServer, boxServer])
      }),
      http.get(`${API_BASE_URL}/catalog/units-of-measure`, () =>
        okPageJson([
          makeUnit(BASE_UNIT_ID, 'قطعة'),
          makeUnit(CARTON_UNIT_ID, 'كرتونة'),
          makeUnit(BOX_UNIT_ID, 'علبة'),
          makeUnit(BUNDLE_UNIT_ID, 'حزمة'),
        ]),
      ),
      http.delete(
        `${API_BASE_URL}/catalog/materials/${MATERIAL_ID}/unit-conversions/:conversionId`,
        ({ request, params }) => {
          const conversionId = String(params['conversionId'])
          const token = new URL(request.url).searchParams.get('expectedRowVersion')
          deleteAttempts.push(`${rowLabels.get(conversionId) ?? '?'}:${token}`)
          return errJson(409, {
            code: 'MATERIAL_UNIT_CONVERSIONS_ROW_VERSION_MISMATCH',
            message: 'The conversion changed since it was read.',
          })
        },
      ),
    )

    render(<MaterialUnitConversions material={material} />, { wrapper: createWrapper() })

    const rejectAndStay = async (unitLabelAr: string) => {
      await user.click(await screen.findByRole('button', { name: `إزالة التحويل ${unitLabelAr}` }))
      await user.click(await screen.findByRole('button', { name: 'إزالة التحويل' }))
      const recovery = await screen.findByRole('alertdialog', {
        name: 'تغيّر تحويل وحدة المادة على خادم النظام',
      })
      await user.click(within(recovery).getByRole('button', { name: 'البقاء على المعروض' }))
      await waitFor(() =>
        expect(
          screen.queryByRole('alertdialog', {
            name: 'تغيّر تحويل وحدة المادة على خادم النظام',
          }),
        ).not.toBeInTheDocument(),
      )
    }

    await rejectAndStay('كرتونة')
    await rejectAndStay('علبة')
    expect(screen.getByRole('button', { name: 'إزالة التحويل حزمة' })).toBeEnabled()

    // Start the authoritative reload and hold its response.
    await user.click(screen.getByRole('button', { name: 'إعادة تحميل النسخة الحالية' }))
    await waitFor(() => expect(releaseRead).toBeDefined())

    // A NEW conflict lands while that read is still in flight.
    await user.click(screen.getByRole('button', { name: 'إزالة التحويل حزمة' }))
    await user.click(await screen.findByRole('button', { name: 'إزالة التحويل' }))
    await screen.findByRole('alertdialog', {
      name: 'تغيّر تحويل وحدة المادة على خادم النظام',
    })
    expect(deleteAttempts).toEqual(['A:1', 'B:3', 'C:5'])

    releaseRead?.()

    // The read resolves only the refusals captured BEFORE it started. The
    // bundle conflict arrived during it, so even though this page carries the
    // bundle's newer revision its dialog — which nobody dismissed — stays
    // open instead of being auto-closed by the completed read. The modal
    // makes the table inert, so the row queries opt INTO hidden elements via
    // the `hidden` field of the SAME options object (a third argument is
    // silently ignored by these queries and finds nothing under the modal).
    // Every row state and the still-open dialog are asserted INSIDE the one
    // wait, so the synchronous expects below cannot race a staggered render
    // or a captured dialog node; the explicit timeout keeps a loaded
    // parallel worker from expiring the default 1 s poll mid-refetch.
    await waitFor(
      () => {
        expect(
          screen.getByRole('button', { name: 'إزالة التحويل كرتونة', hidden: true }),
        ).toBeEnabled()
        expect(
          screen.getByRole('button', { name: 'إزالة التحويل علبة', hidden: true }),
        ).toBeEnabled()
        expect(
          screen.getByRole('button', { name: 'إزالة التحويل حزمة', hidden: true }),
        ).toBeDisabled()
        expect(
          screen.getByRole('alertdialog', {
            name: 'تغيّر تحويل وحدة المادة على خادم النظام',
          }),
        ).toBeInTheDocument()
      },
      { timeout: 5000 },
    )
    expect(deleteAttempts).toEqual(['A:1', 'B:3', 'C:5'])

    // The USER dismisses it; only then are the rows behind the modal visible
    // to assertions: the captured rows are freed by that read, the bundle is
    // still blocked by its own later refusal. Query the dialog afresh here,
    // after the completed read: a node captured before it could be stranded
    // by that re-render, and the stay button is disabled while a refresh is
    // in flight, so wait for it to be enabled before clicking.
    const dialogBeforeDismiss = screen.getByRole('alertdialog', {
      name: 'تغيّر تحويل وحدة المادة على خادم النظام',
    })
    expect(dialogBeforeDismiss).toBeInTheDocument()
    await waitFor(
      () =>
        expect(
          within(dialogBeforeDismiss).getByRole('button', { name: 'البقاء على المعروض' }),
        ).toBeEnabled(),
      { timeout: 5000 },
    )
    await user.click(
      within(dialogBeforeDismiss).getByRole('button', { name: 'البقاء على المعروض' }),
    )
    await waitFor(() =>
      expect(
        screen.queryByRole('alertdialog', {
          name: 'تغيّر تحويل وحدة المادة على خادم النظام',
        }),
      ).not.toBeInTheDocument(),
    )
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'إزالة التحويل كرتونة' })).toBeEnabled(),
    )
    expect(screen.getByRole('button', { name: 'إزالة التحويل علبة' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'إزالة التحويل حزمة' })).toBeDisabled()
    expect(screen.getByText(/التعديل والإزالة معطّلان لهذا الصف حتى/)).toBeInTheDocument()
    expect(deleteAttempts).toEqual(['A:1', 'B:3', 'C:5'])

    // A reload started AFTER the bundle conflict resolves it (here: the row
    // is confirmed absent), still without resending any write.
    await user.click(screen.getByRole('button', { name: 'إعادة تحميل النسخة الحالية' }))
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: 'إعادة تحميل النسخة الحالية' }),
      ).not.toBeInTheDocument(),
    )
    expect(screen.getByRole('button', { name: 'إزالة التحويل كرتونة' })).toBeEnabled()
    expect(deleteAttempts).toEqual(['A:1', 'B:3', 'C:5'])
  })
})
