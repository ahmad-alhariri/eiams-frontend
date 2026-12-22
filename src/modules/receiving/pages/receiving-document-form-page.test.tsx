import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { createMemoryRouter, RouterProvider, useParams } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ROUTE_PATHS } from '@/config/routes'
import type { WarehouseDocument } from '@/test/msw/document-engine.types'
import {
  createMaterial,
  createWarehouse,
  createWarehouseCapability,
  fixtureUuid,
} from '@/test/msw/factories'
import { wireMaterial } from '@/test/msw/catalog-wire-fixtures'
import { wireDocumentDetails } from '@/test/msw/document-wire-fixtures'
import { errJson, okJson, okPageJson } from '@/test/msw/envelope'
import { server } from '@/test/msw/server'
import { createReceivingSuppliersHandler } from '@/test/msw/receiving-handlers'
import { createCompleteDraftHandler } from '@/test/msw/warehouse-document-handlers'

const activeScope = vi.hoisted(() => ({
  key: { kind: 'enterprise' as const } as { kind: 'enterprise' } | undefined,
}))

const toastSuccess = vi.hoisted(() => vi.fn())

vi.mock('@/modules/auth/hooks/use-active-scope-context', () => ({
  useActiveScopeContext: () => ({ activeScopeCacheKey: activeScope.key }),
}))

vi.mock('@/shared/ui/toast-manager', () => ({
  toast: { success: toastSuccess },
}))

import ReceivingDocumentFormPage, {
  toOrdinaryReceivingAssetLines,
} from './receiving-document-form-page'

const API_BASE_URL = '/api/v1'
const WAREHOUSE_ID = fixtureUuid(300)
const MATERIAL_ID = fixtureUuid(401)
const ASSET_MATERIAL_ID = fixtureUuid(402)
const MATERIAL_DOMAIN_ID = fixtureUuid(20)
const MATERIAL_BASE_UNIT_ID = fixtureUuid(23)

const warehouse = createWarehouse({ id: WAREHOUSE_ID })
/**
 * Materials in the REAL catalog wire shape — `wireMaterial` mints
 * `catalog.api-types.Material`, which is what `GET /catalog/materials` serves
 * and what the line editor's payload derivation reads: the flat
 * `materialDomainId` / `baseUnitId` / `baseUnitSymbol` pairs and the
 * identifier `id`.
 *
 * The retired local projection off the shared `createMaterial()` minted
 * `materialId` plus nested `domain` / `category` / `family` / `unit` / `rowVersion`
 * fields, so the picker's option value never matched the id the response
 * carried and no material could be selected.
 */
const material = wireMaterial({
  id: MATERIAL_ID,
  nameAr: 'حاسوب مكتبي',
  materialDomainId: MATERIAL_DOMAIN_ID,
  baseUnitId: MATERIAL_BASE_UNIT_ID,
  baseUnitSymbol: 'قطعة',
})
const assetMaterial = wireMaterial({
  id: ASSET_MATERIAL_ID,
  code: 'IT-HW-PRT-101',
  nameAr: 'طابعة ليزر',
  materialKind: 'Asset',
  requiresAssetNumber: true,
  trackingType: 'Serial',
  materialDomainId: MATERIAL_DOMAIN_ID,
  baseUnitId: MATERIAL_BASE_UNIT_ID,
  baseUnitSymbol: 'قطعة',
})
const capability = createWarehouseCapability({
  warehouseId: WAREHOUSE_ID,
  // The capability's domain reference must name the material's own
  // `materialDomainId` — the flat pair the line editor reads off the payload.
  materialDomainId: MATERIAL_DOMAIN_ID,
  materialDomainName: 'تقنية المعلومات',
  materialDomainCode: 'TEST',
  operations: ['Receiving', 'Issue'],
})

/**
 * The shared document-create handler embeds a material snapshot in its created
 * document, so its `materialOf` lookup answers with the catalog DTO that the
 * projection carries across the boundary.
 */
function generatedMaterialOf(materialId: string) {
  if (materialId === ASSET_MATERIAL_ID) {
    return createMaterial({
      id: materialId,
      code: 'IT-HW-PRT-101',
      nameAr: 'طابعة ليزر',
      materialKind: 'Asset',
      requiresAssetNumber: true,
      trackingType: 'Serial',
    })
  }
  return materialId === MATERIAL_ID ? createMaterial({ id: materialId }) : undefined
}

/** The detail stub prints the routed id so recovery navigation is assertable. */
function DetailStub() {
  const { documentId } = useParams()
  return <div data-testid="detail-stub">{documentId}</div>
}

/** Locates the partial-create recovery surface by its stable data-slot. */
function recoverySurface(): HTMLElement {
  const element = document.querySelector<HTMLElement>(
    '[data-slot="draft-paper-reference-recovery"]',
  )
  if (element === null) throw new Error('paper-reference recovery surface not rendered')
  return element
}

function createWrapper() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  // `useBlocker` (the dirty-exit guard) requires a data router; a plain
  // MemoryRouter throws. The list stub lets the Cancel navigation be asserted.
  const router = createMemoryRouter(
    [
      { path: ROUTE_PATHS.documentReceivingNew, element: <ReceivingDocumentFormPage /> },
      { path: ROUTE_PATHS.documentReceivingDetail, element: <DetailStub /> },
      { path: ROUTE_PATHS.documentReceiving, element: <div data-testid="list-stub" /> },
    ],
    { initialEntries: [ROUTE_PATHS.documentReceivingNew] },
  )

  return function QueryWrapper() {
    return (
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    )
  }
}

function useLookups() {
  return {
    materialOf: generatedMaterialOf,
    unitOf: () => undefined,
    warehouseOf: (warehouseId: string) => (warehouseId === WAREHOUSE_ID ? warehouse : undefined),
  }
}

async function fillHeaderAndPetal(user: ReturnType<typeof userEvent.setup>) {
  const warehouseCombo = screen.getByRole('combobox', { name: 'المستودع' })
  await user.click(warehouseCombo)
  await user.type(warehouseCombo, 'central')
  await user.click(await screen.findByRole('option', { name: warehouse.name }))

  await user.type(screen.getByLabelText('رقم المستند الورقي'), '2024/101')
  await user.type(screen.getByLabelText('السنة الورقية'), '2024')

  const supplierCombo = screen.getByRole('combobox', { name: 'المورد' })
  await user.click(supplierCombo)
  await user.type(supplierCombo, 'Sha')
  await user.click(await screen.findByRole('option', { name: 'Sham Co' }))
}

async function fillValidForm(
  user: ReturnType<typeof userEvent.setup>,
  afterType?: () => Promise<void>,
) {
  await fillHeaderAndPetal(user)

  const materialCombo = screen.getByRole('combobox', { name: 'المادة' })
  await user.click(materialCombo)
  await user.type(materialCombo, 'pc')
  // The picker is a dropdown now: it loads the first page on focus, so wait
  // for the debounced code search to reach the server before picking a row.
  await afterType?.()
  await user.click(await screen.findByRole('option', { name: new RegExp('^' + material.nameAr) }))
  await user.type(screen.getByLabelText('الكمية'), '10')
}

async function fillAssetLine(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'إضافة بند أصل' }))
  const assetCombo = screen.getByRole('combobox', { name: 'المادة (أصل)' })
  await user.click(assetCombo)
  await user.type(assetCombo, 'طب')
  await user.click(
    await screen.findByRole('option', { name: new RegExp('^' + assetMaterial.nameAr) }),
  )
  await user.type(screen.getByLabelText('الرقم التسلسلي (اختياري)'), 'SN-77')
}

/**
 * The shared quantity-line editor resolves an alternative unit's label from the
 * units-of-measure list, so the handler must exist once a material is picked.
 * The list is empty here because no material in this suite carries conversions.
 */
function unitsOfMeasureHandler() {
  return http.get(`${API_BASE_URL}/catalog/units-of-measure`, () => okPageJson([]))
}

function usePageHandlers(store: WarehouseDocument[], nextSystemReference: () => string) {
  /** The `search` value each material-list request carried, per test. */
  const materialSearches: Array<string | null> = []
  server.use(
    http.get(`${API_BASE_URL}/warehouses`, () => okPageJson([warehouse])),
    http.get(`${API_BASE_URL}/catalog/materials`, ({ request }) => {
      materialSearches.push(new URL(request.url).searchParams.get('search'))
      return okPageJson([material, assetMaterial])
    }),
    http.get(`${API_BASE_URL}/warehouses/:warehouseId/capabilities`, () => okJson([capability])),
    http.get(`${API_BASE_URL}/catalog/materials/:materialId/unit-conversions`, () => okJson([])),
    unitsOfMeasureHandler(),
    ...createReceivingSuppliersHandler(['Sham Co']),
    ...createCompleteDraftHandler({
      documentStore: () => store,
      lookups: useLookups(),
      nextSystemReference,
    }),
    // The paper pair is NOT part of `complete-draft`: it is written immediately
    // afterwards through its own guarded route.
    paperReferenceHandler(store),
  )
  return materialSearches
}

/** Applies the `paper-reference` write to the store, mirroring the live route. */
function paperReferenceHandler(store: WarehouseDocument[]) {
  return http.put(
    `${API_BASE_URL}/warehouse-documents/:documentId/paper-reference`,
    async ({ params, request }) => {
      const body = (await request.json()) as {
        expectedRowVersion: number
        paperDocumentNumber: string
        paperDocumentYear: number
      }
      const index = store.findIndex((item) => item.documentId === String(params['documentId']))
      if (index === -1) {
        return errJson(404, { code: 'WAREHOUSE_DOCUMENTS_NOT_FOUND' })
      }
      const current = store[index]!
      store[index] = {
        ...current,
        paperDocumentNumber: body.paperDocumentNumber,
        paperDocumentYear: body.paperDocumentYear,
        rowVersion: current.rowVersion + 1,
      }
      return okJson({})
    },
  )
}

/**
 * A paper-reference handler that rejects the first `failFirstNWrites` writes
 * with the row-version code (the realistic partial-create failure), then
 * applies the pair to the store like the live guarded route. Registered after
 * the shared handlers so MSW tries it first.
 */
function paperReferenceHandlerWithFailures(
  store: WarehouseDocument[],
  attempts: { count: number },
  failFirstNWrites: number,
) {
  return http.put(
    `${API_BASE_URL}/warehouse-documents/:documentId/paper-reference`,
    async ({ params, request }) => {
      attempts.count += 1
      if (attempts.count <= failFirstNWrites) {
        return errJson(409, {
          code: 'WAREHOUSE_DOCUMENTS_ROW_VERSION_MISMATCH',
          message: 'The document row version did not match.',
        })
      }
      const body = (await request.json()) as {
        expectedRowVersion: number
        paperDocumentNumber: string
        paperDocumentYear: number
      }
      const index = store.findIndex((item) => item.documentId === String(params['documentId']))
      if (index === -1) return errJson(404, { code: 'WAREHOUSE_DOCUMENTS_NOT_FOUND' })
      const current = store[index]!
      store[index] = {
        ...current,
        paperDocumentNumber: body.paperDocumentNumber,
        paperDocumentYear: body.paperDocumentYear,
        rowVersion: current.rowVersion + 1,
      }
      return okJson({})
    },
  )
}

/** The detail read the paper-only retry makes before re-guarding on the version. */
function storeDetailHandler(store: WarehouseDocument[]) {
  return http.get(`${API_BASE_URL}/warehouse-documents/:documentId`, ({ params }) => {
    const document = store.find((item) => item.documentId === String(params['documentId']))
    return document === undefined
      ? errJson(404, { code: 'WAREHOUSE_DOCUMENTS_NOT_FOUND' })
      : okJson(wireDocumentDetails(document))
  })
}

afterEach(() => {
  activeScope.key = { kind: 'enterprise' }
  toastSuccess.mockClear()
})

describe('ReceivingDocumentFormPage', () => {
  it('renders the Arabic form sections for a new receiving document', () => {
    render(<ReceivingDocumentFormPage />, { wrapper: createWrapper() })

    expect(screen.getByRole('heading', { name: 'سند استلام جديد' })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'بيانات الاستلام' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'بنود الاستلام' })).toBeInTheDocument()
    expect(screen.getByText('بنود الأصول (أصل ثابت لكل وحدة)')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'حفظ المسودة' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'إلغاء' })).toBeInTheDocument()
  })

  it('pins the form actions in a sticky bottom bar that still submits the form', async () => {
    const user = userEvent.setup()
    render(<ReceivingDocumentFormPage />, { wrapper: createWrapper() })

    const actionsBar = document.querySelector('[data-slot="receiving-form-actions"]')
    expect(actionsBar).toBeInTheDocument()
    expect(actionsBar).toHaveClass('sticky', 'bottom-0', 'bg-background')
    // Both actions live inside the sticky bar.
    expect(actionsBar).toContainElement(screen.getByRole('button', { name: 'حفظ المسودة' }))
    expect(actionsBar).toContainElement(screen.getByRole('button', { name: 'إلغاء' }))

    // The sticky Save button is still the form submit: an empty form surfaces
    // the inline Arabic validation errors instead of navigating anywhere.
    await user.click(screen.getByRole('button', { name: 'حفظ المسودة' }))
    expect(await screen.findByText('يجب اختيار مستودع صالح من القائمة.')).toBeInTheDocument()
    expect(actionsBar).toBeInTheDocument()
  })

  it('shows inline Arabic errors when submitting an empty form', async () => {
    const user = userEvent.setup()
    render(<ReceivingDocumentFormPage />, { wrapper: createWrapper() })

    await user.click(screen.getByRole('button', { name: 'حفظ المسودة' }))

    expect(await screen.findByText('يجب اختيار مستودع صالح من القائمة.')).toBeInTheDocument()
    expect(screen.getByText('رقم المستند الورقي مطلوب.')).toBeInTheDocument()
    expect(await screen.findByText('اسم المورد مطلوب.')).toBeInTheDocument()
    expect(screen.getAllByText('يجب اختيار مادة صالحة.')).not.toHaveLength(0)
  })

  it('blocks submit when every line row is removed', async () => {
    const user = userEvent.setup()
    render(<ReceivingDocumentFormPage />, { wrapper: createWrapper() })

    await user.click(screen.getByRole('button', { name: 'إزالة البند ١' }))
    await user.click(screen.getByRole('button', { name: 'حفظ المسودة' }))

    expect(await screen.findByText('أضف بنداً واحداً على الأقل.')).toBeInTheDocument()
    expect(screen.getByText('يجب اختيار مستودع صالح من القائمة.')).toBeInTheDocument()
  })

  it('creates a Receiving draft from header + petal + lines and navigates to the detail page', async () => {
    const store: WarehouseDocument[] = []
    const materialSearches = usePageHandlers(store, () => 'EIAMS-RCV-2024-0007')

    const user = userEvent.setup()
    render(<ReceivingDocumentFormPage />, { wrapper: createWrapper() })

    await fillValidForm(user, () => waitFor(() => expect(materialSearches).toContain('pc')))
    await user.click(screen.getByRole('button', { name: 'حفظ المسودة' }))

    await waitFor(() => expect(screen.getByTestId('detail-stub')).toBeInTheDocument())
    expect(screen.queryByText('إلغاء التغييرات غير المحفوظة')).not.toBeInTheDocument()
    expect(toastSuccess).toHaveBeenCalledTimes(1)
    expect(toastSuccess).toHaveBeenCalledWith({ title: 'تم إنشاء سند الاستلام.' })
    expect(store).toHaveLength(1)
    const created = store[0]!
    expect(created.documentType).toBe('Receiving')
    expect(created.documentStatus).toBe('Draft')
    expect(created.systemReferenceNumber).toBe('EIAMS-RCV-2024-0007')
    expect(created.paperDocumentNumber).toBe('2024/101')
    expect(created.paperDocumentYear).toBe(2024)
    expect(created.warehouse.id).toBe(WAREHOUSE_ID)
    // The write carries the supplier NAME as V1 free text; the server fixes the
    // receiving type to `Supplier` for every receiving draft.
    expect(created.receivingInfo).toMatchObject({ receivingType: 'Supplier' })
    expect(created.receivingInfo?.supplierRef).toBe('Sham Co')
    // The material picker sends the typed query to the catalog list.
    expect(materialSearches).toContain('pc')
    expect(created.lines).toHaveLength(1)
    expect(created.lines[0]).toMatchObject({
      lineType: 'Normal',
      material: expect.objectContaining({ materialId: MATERIAL_ID }),
      quantity: 10,
    })
  }, 10_000)

  it('saves a mixed document with quantity and asset lines side by side', async () => {
    const store: WarehouseDocument[] = []
    usePageHandlers(store, () => 'EIAMS-RCV-2024-0008')

    const user = userEvent.setup()
    render(<ReceivingDocumentFormPage />, { wrapper: createWrapper() })

    await fillValidForm(user)
    await fillAssetLine(user)
    await user.click(screen.getByRole('button', { name: 'حفظ المسودة' }))

    await waitFor(() => expect(screen.getByTestId('detail-stub')).toBeInTheDocument())
    expect(store).toHaveLength(1)
    const created = store[0]!
    expect(created.lines).toHaveLength(2)
    expect(created.lines[0]?.lineType).toBe('Normal')
    expect(created.lines[1]).toMatchObject({
      lineType: 'Asset',
      material: expect.objectContaining({ materialId: ASSET_MATERIAL_ID }),
      quantity: 1,
      assetInputs: [{ serialNumber: 'SN-77' }],
    })
    // Exact shape: the wire asset input carries the serial and no assetNumber key.
    expect(created.lines[1]?.assetInputs).toEqual([{ serialNumber: 'SN-77' }])
  }, 10_000)

  it('does not offer the internal asset number for a new Receiving document', async () => {
    const user = userEvent.setup()
    usePageHandlers([], () => 'EIAMS-RCV-2024-0013')
    render(<ReceivingDocumentFormPage />, { wrapper: createWrapper() })

    await user.click(screen.getByRole('button', { name: 'إضافة بند أصل' }))
    const assetCombo = screen.getByRole('combobox', { name: 'المادة (أصل)' })
    await user.click(assetCombo)
    await user.type(assetCombo, 'طب')
    await user.click(await screen.findByRole('option', { name: /^طابعة ليزر/ }))

    // Ordinary Receiving: the institutional number is server-owned at posting,
    // so the form must not offer a client input for it; the serial stays.
    expect(screen.queryByLabelText('رقم الأصل (اختياري)')).not.toBeInTheDocument()
    expect(screen.getByLabelText('الرقم التسلسلي (اختياري)')).toBeInTheDocument()
  })

  it('strips any captured asset number from ordinary Receiving wire lines but keeps serials', () => {
    const lines = [
      {
        materialId: ASSET_MATERIAL_ID,
        materialNameAr: assetMaterial.nameAr,
        quantity: 1,
        assetInputs: [{ assetNumber: 'A-1001', serialNumber: 'SN-77' }],
      },
    ]

    // Belt and braces behind the hidden input: even a value that reached the
    // form some other way is not sent, while the serial identity survives.
    expect(toOrdinaryReceivingAssetLines(lines)[0]?.assetInputs).toEqual([
      { serialNumber: 'SN-77' },
    ])
  })

  it('saves an asset-only document when every quantity row is removed', async () => {
    const store: WarehouseDocument[] = []
    usePageHandlers(store, () => 'EIAMS-RCV-2024-0009')

    const user = userEvent.setup()
    render(<ReceivingDocumentFormPage />, { wrapper: createWrapper() })

    await user.click(screen.getByRole('button', { name: 'إزالة البند ١' }))
    await fillHeaderAndPetal(user)
    await fillAssetLine(user)
    await user.click(screen.getByRole('button', { name: 'حفظ المسودة' }))

    await waitFor(() => expect(screen.getByTestId('detail-stub')).toBeInTheDocument())
    expect(store).toHaveLength(1)
    const created = store[0]!
    expect(created.lines).toHaveLength(1)
    expect(created.lines[0]).toMatchObject({
      lineType: 'Asset',
      material: expect.objectContaining({ materialId: ASSET_MATERIAL_ID }),
      quantity: 1,
      assetInputs: [{ serialNumber: 'SN-77' }],
    })
  }, 10_000)

  it('surfaces the Arabic error banner when the create request fails', async () => {
    server.use(
      // The save goes through `complete-draft` (the only write that creates a
      // document together with its lines), so THAT is the route that has to
      // fail for this banner to be exercised. `WAREHOUSE_DOCUMENTS_LINES_REQUIRED`
      // is a governed create-side code; the paper-reference code it replaced was
      // never reachable here because the paper number is no longer in the command.
      http.post(`${API_BASE_URL}/warehouse-documents/complete-draft`, () =>
        errJson(409, {
          code: 'WAREHOUSE_DOCUMENTS_LINES_REQUIRED',
          message: 'The draft must carry at least one line.',
        }),
      ),
      http.get(`${API_BASE_URL}/warehouses`, () => okPageJson([warehouse])),
      http.get(`${API_BASE_URL}/catalog/materials`, () => okPageJson([material])),
      http.get(`${API_BASE_URL}/warehouses/:warehouseId/capabilities`, () => okJson([capability])),
      http.get(`${API_BASE_URL}/catalog/materials/:materialId/unit-conversions`, () => okJson([])),
      unitsOfMeasureHandler(),
      ...createReceivingSuppliersHandler(['Sham Co']),
    )

    const user = userEvent.setup()
    render(<ReceivingDocumentFormPage />, { wrapper: createWrapper() })

    await fillValidForm(user)
    await user.click(screen.getByRole('button', { name: 'حفظ المسودة' }))

    expect(await screen.findByText('يجب إضافة بند واحد على الأقل قبل التقديم.')).toBeInTheDocument()
    expect(screen.queryByTestId('detail-stub')).not.toBeInTheDocument()
    expect(toastSuccess).not.toHaveBeenCalled()
    // No draft was created, so the partial-create recovery surface stays away.
    expect(document.querySelector('[data-slot="draft-paper-reference-recovery"]')).toBeNull()
  })

  it('keeps the created draft reachable when the paper-reference write fails', async () => {
    const store: WarehouseDocument[] = []
    const materialSearches = usePageHandlers(store, () => 'EIAMS-RCV-2024-0011')
    const paperAttempts = { count: 0 }
    // complete-draft succeeds, but every paper-reference write is rejected:
    // this is the exact partial failure where the draft already exists.
    server.use(paperReferenceHandlerWithFailures(store, paperAttempts, Number.POSITIVE_INFINITY))

    const user = userEvent.setup()
    render(<ReceivingDocumentFormPage />, { wrapper: createWrapper() })

    await fillValidForm(user, () => waitFor(() => expect(materialSearches).toContain('pc')))
    await user.click(screen.getByRole('button', { name: 'حفظ المسودة' }))

    await waitFor(() => expect(recoverySurface()).toBeInTheDocument())
    const recovery = recoverySurface()
    expect(recovery).toHaveTextContent('أُنشئت المسودة، لكن تعذّر حفظ الرقم الورقي.')
    expect(recovery).toHaveTextContent('رقم المسودة:')
    // The created id is shown so the user can reach the real draft.
    expect(recovery).toHaveTextContent(fixtureUuid(900))
    // The generic "nothing was saved" banner must NOT impersonate this failure.
    expect(screen.queryByText('يجب إضافة بند واحد على الأقل قبل التقديم.')).not.toBeInTheDocument()
    expect(toastSuccess).not.toHaveBeenCalled()
    expect(store).toHaveLength(1)

    await user.click(within(recovery).getByRole('button', { name: 'عرض المسودة' }))

    await waitFor(() =>
      expect(screen.getByTestId('detail-stub')).toHaveTextContent(fixtureUuid(900)),
    )
    // Navigation to the recovery target never re-runs the create.
    expect(store).toHaveLength(1)
  }, 10_000)

  it('retries only the paper reference after a partial failure, without re-creating the draft', async () => {
    const store: WarehouseDocument[] = []
    const materialSearches = usePageHandlers(store, () => 'EIAMS-RCV-2024-0012')
    const paperAttempts = { count: 0 }
    let createRequests = 0
    // Count real POSTs by falling through to the shared create handler.
    server.use(
      http.post(`${API_BASE_URL}/warehouse-documents/complete-draft`, () => {
        createRequests += 1
      }),
      // Fail only the first paper write; the recovery retry succeeds.
      paperReferenceHandlerWithFailures(store, paperAttempts, 1),
      storeDetailHandler(store),
    )

    const user = userEvent.setup()
    render(<ReceivingDocumentFormPage />, { wrapper: createWrapper() })

    await fillValidForm(user, () => waitFor(() => expect(materialSearches).toContain('pc')))
    await user.click(screen.getByRole('button', { name: 'حفظ المسودة' }))

    await waitFor(() => expect(recoverySurface()).toBeInTheDocument())
    expect(paperAttempts.count).toBe(1)

    await user.click(
      within(recoverySurface()).getByRole('button', { name: 'إعادة حفظ الرقم الورقي' }),
    )

    await waitFor(() =>
      expect(screen.getByTestId('detail-stub')).toHaveTextContent(fixtureUuid(900)),
    )
    expect(toastSuccess).toHaveBeenCalledWith({ title: 'تم حفظ الرقم الورقي.' })
    // Complete-draft ran once; recovery touched only the paper-reference route.
    expect(createRequests).toBe(1)
    expect(store).toHaveLength(1)
    expect(paperAttempts.count).toBe(2)
    expect(store[0]?.paperDocumentNumber).toBe('2024/101')
    expect(document.querySelector('[data-slot="draft-paper-reference-recovery"]')).toBeNull()
  }, 10_000)

  it('sends a single create request when Save is clicked twice in rapid succession', async () => {
    const store: WarehouseDocument[] = []
    usePageHandlers(store, () => 'EIAMS-RCV-2024-0010')

    // Registered after the shared handlers, so MSW tries this one first: it
    // counts the create calls and holds the first response until both clicks
    // are dispatched, then falls through to the shared complete-draft handler.
    let releaseCreate!: () => void
    const createGate = new Promise<void>((resolve) => {
      releaseCreate = resolve
    })
    let createRequests = 0
    server.use(
      http.post(`${API_BASE_URL}/warehouse-documents/complete-draft`, async () => {
        createRequests += 1
        await createGate
      }),
    )

    const user = userEvent.setup()
    render(<ReceivingDocumentFormPage />, { wrapper: createWrapper() })

    await fillValidForm(user)
    const save = screen.getByRole('button', { name: 'حفظ المسودة' })
    await user.click(save)
    // Waiting for the request guarantees the first submit is in flight; the
    // pending mutation must keep isSubmitting true and the button disabled.
    await waitFor(() => expect(createRequests).toBe(1))
    expect(save).toBeDisabled()

    await user.click(save)
    expect(createRequests).toBe(1)

    releaseCreate()
    await waitFor(() => expect(screen.getByTestId('detail-stub')).toBeInTheDocument())
    expect(createRequests).toBe(1)
    expect(store).toHaveLength(1)
  }, 10_000)

  it('asks before leaving a dirty form and keeps the page and values on dismiss', async () => {
    const user = userEvent.setup()
    render(<ReceivingDocumentFormPage />, { wrapper: createWrapper() })

    const paperNumber = screen.getByLabelText('رقم المستند الورقي')
    await user.type(paperNumber, '2024/777')
    await user.click(screen.getByRole('button', { name: 'إلغاء' }))

    expect(await screen.findByText('إلغاء التغييرات غير المحفوظة')).toBeInTheDocument()
    expect(
      screen.getByText(/لديك تغييرات غير محفوظة.*سيؤدي الإلغاء إلى فقدان جميع البيانات/),
    ).toBeInTheDocument()
    expect(screen.queryByTestId('list-stub')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'متابعة التحرير' }))

    expect(screen.queryByText('إلغاء التغييرات غير المحفوظة')).not.toBeInTheDocument()
    expect(screen.queryByTestId('list-stub')).not.toBeInTheDocument()
    expect(paperNumber).toHaveValue('2024/777')
  })

  it('navigates to the list after confirming the dirty cancel', async () => {
    const user = userEvent.setup()
    render(<ReceivingDocumentFormPage />, { wrapper: createWrapper() })

    await user.type(screen.getByLabelText('رقم المستند الورقي'), '2024/888')
    await user.click(screen.getByRole('button', { name: 'إلغاء' }))
    expect(await screen.findByText('إلغاء التغييرات غير المحفوظة')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'تأكيد الإلغاء' }))

    await waitFor(() => expect(screen.getByTestId('list-stub')).toBeInTheDocument())
    expect(screen.queryByText('إلغاء التغييرات غير المحفوظة')).not.toBeInTheDocument()
  })

  it('navigates immediately on cancel when the form is clean', async () => {
    const user = userEvent.setup()
    render(<ReceivingDocumentFormPage />, { wrapper: createWrapper() })

    await user.click(screen.getByRole('button', { name: 'إلغاء' }))

    await waitFor(() => expect(screen.getByTestId('list-stub')).toBeInTheDocument())
    expect(screen.queryByText('إلغاء التغييرات غير المحفوظة')).not.toBeInTheDocument()
  })
})
