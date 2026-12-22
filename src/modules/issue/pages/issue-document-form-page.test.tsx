import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HttpResponse, http } from 'msw'
import { createMemoryRouter, RouterProvider, useParams } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createQueryClient } from '@/shared/services/query.client'

import IssueDocumentFormPage from './issue-document-form-page'
import {
  createSessionRole,
  createSessionScope,
  createSessionUser,
  createWarehouse,
  createWarehouseCapability,
  fixtureUuid,
} from '@/test/msw/factories'
import {
  wireMaterial,
  wireMaterialUnitConversion,
  wireUnitOfMeasure,
} from '@/test/msw/catalog-wire-fixtures'
import { wireDocumentDetails } from '@/test/msw/document-wire-fixtures'
import { errJson, okJson, okPageJson } from '@/test/msw/envelope'
import { server } from '@/test/msw/server'
import { authSessionQueryKey } from '@/modules/auth/services/session-lifecycle'
import type { SessionResponse } from '@/modules/auth/types/session.types'
import type { CounterpartResolution } from '@/modules/organization/types/counterpart-lookup.types'
import type { WarehouseDocument } from '@/test/msw/document-engine.types'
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

const API_BASE_URL = '/api/v1'
const SOURCE_WAREHOUSE_ID = '55555555-5555-4555-8555-555555555501'
const MATERIAL_ID = '77777777-7777-4777-8777-777777777703'
const MATERIAL_DOMAIN_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa20'
const UNIT_OF_MEASURE_ID = '99999999-9999-4999-8999-999999999901'
const ALTERNATIVE_UNIT_ID = '99999999-9999-4999-8999-999999999902'
const CONVERSION_ID = '99999999-9999-4999-8999-999999999903'

/** The Employee counterpart the recipient selector reads from `GET /counterparts`. */
const EMPLOYEE_RECIPIENT: CounterpartResolution = {
  type: 'Employee',
  id: fixtureUuid(64),
  displayName: 'أحمد محمد',
  secondaryLabelAr: null,
  status: 'Active',
}

const sourceWarehouse = createWarehouse({
  id: SOURCE_WAREHOUSE_ID,
  name: 'المستودع المركزي',
})

function sessionWith(permissionCodes: readonly string[]): SessionResponse {
  return {
    user: createSessionUser({ firstName: 'أمين المستودع' }),
    role: createSessionRole(),
    activeScope: createSessionScope(),
    permissionCodes: [...permissionCodes],
  }
}

/**
 * Material in the REAL catalog wire shape — `wireMaterial` mints
 * `catalog.api-types.Material`, which is what `GET /catalog/materials` serves
 * and what the line editor's payload derivation reads: the flat
 * `materialDomainId` / `baseUnitId` / `baseUnitSymbol` pairs and the identifier
 * `id`. The retired local projection off `createMaterial()` minted `materialId`
 * plus nested `domain` / `unit` / `rowVersion` fields, so the picker's option
 * value never matched the id the response carried and no material could be
 * selected.
 */
const material = wireMaterial({
  id: MATERIAL_ID,
  materialDomainId: MATERIAL_DOMAIN_ID,
  baseUnitSymbol: 'قطعة',
})

/**
 * The shared quantity-line editor resolves an alternative unit's label from the
 * units-of-measure list, so the handler must exist once a material is picked.
 * The list is empty here because this suite carries no conversions.
 */
function unitsOfMeasureHandler() {
  return http.get(`${API_BASE_URL}/catalog/units-of-measure`, () => okPageJson([]))
}

let postedBody: Record<string, unknown> | undefined

/**
 * Applies the `paper-reference` write to the store, mirroring the live route:
 * the second half of every draft save, guarded on the version complete-draft
 * just issued.
 */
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

/** Locates the partial-create recovery surface by its stable data-slot. */
function recoverySurface(): HTMLElement {
  const element = document.querySelector<HTMLElement>(
    '[data-slot="draft-paper-reference-recovery"]',
  )
  if (element === null) throw new Error('paper-reference recovery surface not rendered')
  return element
}

function useHandlers(balanceQuantity: number | 'fail') {
  postedBody = undefined
  const store: WarehouseDocument[] = []
  server.use(
    http.get(`${API_BASE_URL}/warehouses`, () => okPageJson([sourceWarehouse])),
    http.get(`${API_BASE_URL}/catalog/materials`, () => okPageJson([material])),
    http.get(`${API_BASE_URL}/assets`, () => okPageJson([])),
    http.get(`${API_BASE_URL}/counterparts`, () => okPageJson([EMPLOYEE_RECIPIENT])),
    http.get(`${API_BASE_URL}/warehouses/:warehouseId/capabilities`, () =>
      okJson([
        createWarehouseCapability({
          warehouseId: SOURCE_WAREHOUSE_ID,
          // The capability's domain reference must name the material's own
          // `materialDomainId` — the flat pair the line editor reads.
          materialDomainId: MATERIAL_DOMAIN_ID,
          materialDomainName: 'تقنية المعلومات',
          materialDomainCode: 'TEST',
          operations: ['Issue'],
        }),
      ]),
    ),
    http.get(`${API_BASE_URL}/catalog/materials/:materialId/unit-conversions`, () => okJson([])),
    unitsOfMeasureHandler(),
    http.get(`${API_BASE_URL}/inventory/balances`, () =>
      balanceQuantity === 'fail'
        ? new HttpResponse(null, { status: 500 })
        : okPageJson([
            {
              warehouseId: SOURCE_WAREHOUSE_ID,
              materialId: MATERIAL_ID,
              quantity: balanceQuantity,
              unitOfMeasureId: UNIT_OF_MEASURE_ID,
            },
          ]),
    ),
    // The save goes through the idempotent `complete-draft` route (the only
    // write that creates a document together with its lines); the paper pair
    // follows on its own guarded route.
    ...createCompleteDraftHandler({
      documentStore: () => store,
      onDocumentCreated: (document) => {
        postedBody = { documentType: document.documentType }
      },
    }),
    paperReferenceHandler(store),
  )
  return store
}

async function chooseSourceWarehouse(user: ReturnType<typeof userEvent.setup>) {
  const warehouseCombo = screen.getByRole('combobox', { name: 'المستودع' })
  await user.click(warehouseCombo)
  await user.type(warehouseCombo, 'مركزي')
  const options = await screen.findAllByRole('option')
  const target = options.find((option) => (option.textContent ?? '').includes('المستودع المركزي'))
  expect(target).toBeDefined()
  if (target) await user.click(target)
  await user.type(screen.getByLabelText('رقم المستند الورقي'), '2026/000042')
  await user.type(screen.getByLabelText('السنة الورقية'), '2026')
}

async function chooseMaterial(user: ReturnType<typeof userEvent.setup>) {
  const materialInput = [...document.querySelectorAll('form input')].find(
    (input) => input instanceof HTMLInputElement && input.placeholder === 'ابحث بالاسم أو الرمز...',
  )
  if (!(materialInput instanceof HTMLInputElement)) throw new Error('material input not found')
  await user.click(materialInput)
  await user.type(materialInput, 'pc')
  const options = await screen.findAllByRole('option')
  const target = options.find((option) => (option.textContent ?? '').includes(material.nameAr))
  expect(target).toBeDefined()
  if (target) await user.click(target)
}

/** Fills every required group so the schema-level guard passes and Save fires. */
async function fillValidIssueForm(user: ReturnType<typeof userEvent.setup>) {
  await chooseSourceWarehouse(user)
  await user.click(screen.getByLabelText('نوع الجهة المستلمة'))
  await user.click(await screen.findByRole('option', { name: 'موظف' }))
  const recipientCombo = screen.getByRole('combobox', { name: 'الجهة المستلمة' })
  await user.click(recipientCombo)
  await user.type(recipientCombo, 'أحمد')
  await user.click(await screen.findByRole('option', { name: /أحمد محمد/ }))
  await user.type(screen.getByLabelText('سبب الصرف'), 'تجهيز مكتب إدارة التقنية')
  await chooseMaterial(user)
  const quantity = screen.getByLabelText('الكمية')
  await user.clear(quantity)
  await user.type(quantity, '2')
}

/**
 * `useBlocker` (the dirty-exit guard) needs a data router, so the page is
 * mounted through `createMemoryRouter`. The list stub lets Cancel's navigation
 * be asserted; the detail stub covers successful saves.
 */
/** The detail stub prints the routed id so recovery navigation is assertable. */
function DetailStub() {
  const { documentId } = useParams()
  return <span data-testid="detail-stub">{documentId}</span>
}

function createIssueRouter() {
  return createMemoryRouter(
    [
      { path: '/documents/issue/new', element: <IssueDocumentFormPage /> },
      { path: '/documents/issue/:documentId', element: <DetailStub /> },
      { path: '/documents/issue', element: <span data-testid="list-stub">LIST-LANDING</span> },
    ],
    { initialEntries: ['/documents/issue/new'] },
  )
}

function renderPage(permissionCodes: readonly string[] = ['document.view', 'document.create']) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(authSessionQueryKey, sessionWith(permissionCodes))
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={createIssueRouter()} />
    </QueryClientProvider>,
  )
}

afterEach(() => {
  activeScope.key = { kind: 'enterprise' }
  toastSuccess.mockClear()
})

describe('IssueDocumentFormPage', () => {
  it('renders the Arabic page title, spine header, recipient section, and line editor', async () => {
    render(<IssueDocumentFormPage />, { wrapper: createWrapper() })

    expect(await screen.findByRole('heading', { name: 'سند صرف جديد' })).toBeInTheDocument()
    expect(screen.getByLabelText('المستودع')).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'الجهة المستلمة' })).toBeInTheDocument()
    expect(screen.getByLabelText('سبب الصرف')).toBeInTheDocument()
    expect(screen.getAllByLabelText('المادة').length).toBeGreaterThan(0)
  })

  it('keeps the save button enabled while no line is over its (unknown) balance', async () => {
    render(<IssueDocumentFormPage />, { wrapper: createWrapper() })

    // With an empty material selection there is nothing to over-draw, so the
    // submit stays enabled and no balance alert renders.
    await waitFor(() => expect(screen.getByRole('button', { name: 'حفظ المسودة' })).toBeEnabled())
    expect(document.querySelector('[role=alert][class*="text-destructive"]')).toBeNull()
  })

  // eiams-frontend-7eqp. The form-level over-balance alert and the shared
  // per-line hint sit on ONE screen and state the SAME balance, so they must
  // render the SAME glyphs. Arabic-Indic digits are the app-wide policy
  // (`formatNumber`); the alert used to interpolate the raw number, so the
  // user could not tell the two renderings apart.
  it('renders the over-balance alert and the per-line hint in the same Arabic-Indic digits', async () => {
    useHandlers(3)
    const user = userEvent.setup()
    renderPage()

    await screen.findByText('سند صرف جديد')
    await chooseSourceWarehouse(user)
    await chooseMaterial(user)
    const quantity = screen.getByLabelText('الكمية')
    await user.clear(quantity)
    await user.type(quantity, '5')

    const alert = await screen.findByText(/^الكمية المطلوبة في البند ١ تتجاوز الرصيد المتاح/)
    // The balance (3) reads ٣ in the alert, and never as the Latin "3".
    expect(alert).toHaveTextContent('(٣)')
    expect(alert).not.toHaveTextContent('3')

    const perLineHint = await screen.findByText(/^الكمية المطلوبة تتجاوز الرصيد المتاح/)
    expect(perLineHint).toHaveTextContent('(٣)')
    expect(perLineHint).not.toHaveTextContent('3')
  }, 40000)

  it('blocks a converted quantity that exceeds the base-unit balance after quantity edits', async () => {
    useHandlers(15)
    server.use(
      http.get(`${API_BASE_URL}/catalog/materials/:materialId/unit-conversions`, () =>
        okJson([
          wireMaterialUnitConversion({
            id: CONVERSION_ID,
            materialId: MATERIAL_ID,
            fromUnitId: ALTERNATIVE_UNIT_ID,
            toBaseUnitId: UNIT_OF_MEASURE_ID,
            factor: 10,
          }),
        ]),
      ),
      http.get(`${API_BASE_URL}/catalog/units-of-measure`, () =>
        okPageJson([
          wireUnitOfMeasure({ id: ALTERNATIVE_UNIT_ID, name: 'صندوق' }),
          wireUnitOfMeasure({ id: UNIT_OF_MEASURE_ID, name: 'قطعة' }),
        ]),
      ),
    )
    const user = userEvent.setup()
    renderPage()

    await screen.findByText('سند صرف جديد')
    await chooseSourceWarehouse(user)
    await chooseMaterial(user)
    const quantity = screen.getByLabelText('الكمية')
    await user.clear(quantity)
    await user.type(quantity, '1')
    await user.click(screen.getByRole('combobox', { name: 'وحدة البند ١' }))
    await user.click(await screen.findByRole('option', { name: /صندوق/ }))
    await user.clear(quantity)
    await user.type(quantity, '2')

    expect
      .soft(screen.queryByText(/الكمية المطلوبة في البند ١ تتجاوز الرصيد المتاح/))
      .toBeInTheDocument()
    expect.soft(screen.getByRole('button', { name: 'حفظ المسودة' })).toBeDisabled()
    const form = document.querySelector<HTMLFormElement>('form[data-slot="issue-document-form"]')
    if (form === null) throw new Error('issue form not found')
    fireEvent.submit(form)
    expect.soft(postedBody).toBeUndefined()
  }, 40000)

  it('uses fractional conversions entered after unit selection and clears the preview on base-unit reset', async () => {
    useHandlers(2.5)
    server.use(
      http.get(`${API_BASE_URL}/catalog/materials/:materialId/unit-conversions`, () =>
        okJson([
          wireMaterialUnitConversion({
            id: CONVERSION_ID,
            materialId: MATERIAL_ID,
            fromUnitId: ALTERNATIVE_UNIT_ID,
            toBaseUnitId: UNIT_OF_MEASURE_ID,
            factor: 0.5,
          }),
        ]),
      ),
      http.get(`${API_BASE_URL}/catalog/units-of-measure`, () =>
        okPageJson([
          wireUnitOfMeasure({ id: ALTERNATIVE_UNIT_ID, name: 'صندوق' }),
          wireUnitOfMeasure({ id: UNIT_OF_MEASURE_ID, name: 'قطعة' }),
        ]),
      ),
    )
    const user = userEvent.setup()
    renderPage()

    await screen.findByText('سند صرف جديد')
    await chooseSourceWarehouse(user)
    await chooseMaterial(user)
    await waitFor(() => expect(screen.getByLabelText('وحدة البند ١')).toBeEnabled())
    await user.click(screen.getByRole('combobox', { name: 'وحدة البند ١' }))
    await user.click(await screen.findByRole('option', { name: /صندوق/ }))

    const quantity = screen.getByLabelText('الكمية')
    await user.type(quantity, '4')
    expect(screen.queryByText(/تتجاوز الرصيد المتاح/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'حفظ المسودة' })).toBeEnabled()

    await user.clear(quantity)
    await user.type(quantity, '6')
    expect(
      await screen.findByText(/الكمية المطلوبة في البند ١ تتجاوز الرصيد المتاح/),
    ).toBeInTheDocument()
    expect(screen.getByText(/^الكمية المطلوبة تتجاوز الرصيد المتاح/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'حفظ المسودة' })).toBeDisabled()

    await user.click(screen.getByRole('combobox', { name: 'وحدة البند ١' }))
    await user.click(await screen.findByRole('option', { name: 'قطعة' }))
    await user.clear(quantity)
    await user.type(quantity, '2')
    expect(screen.queryByText(/تتجاوز الرصيد المتاح/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'حفظ المسودة' })).toBeEnabled()
  }, 40000)

  // eiams-frontend-dtvi / rzt3. Base UI's combobox popup is a MODAL focus
  // manager: opening it marks the rest of the document aria-hidden. When the
  // results arrive after the user has already moved on to another field, the
  // browser refuses to hide the focused element and logs «Blocked aria-hidden
  // on an element because its descendant retained focus». The panel must not
  // open behind the user's back, and the focused field must never end up
  // inside an aria-hidden subtree.
  it('never leaves the focused field inside an aria-hidden subtree when the material results arrive late', async () => {
    useHandlers(100)
    let materialReads = 0
    server.use(
      http.get(`${API_BASE_URL}/catalog/materials`, () => {
        materialReads += 1
        return okPageJson([material])
      }),
    )
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const user = userEvent.setup()
    renderPage()

    await screen.findByText('سند صرف جديد')
    const materialInput = [...document.querySelectorAll('form input')].find(
      (input) =>
        input instanceof HTMLInputElement && input.placeholder === 'ابحث بالاسم أو الرمز...',
    )
    if (!(materialInput instanceof HTMLInputElement)) throw new Error('material input not found')
    await user.click(materialInput)
    await user.type(materialInput, 'pc')
    // The user moves to the reason field BEFORE the results arrive.
    const reason = screen.getByLabelText('سبب الصرف')
    await user.click(reason)
    await waitFor(() => expect(document.activeElement).toBe(reason))

    // The results land now, with the focus sitting in the reason field.
    await waitFor(() => expect(materialReads).toBeGreaterThan(0))
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400))
    })

    expect(screen.queryByRole('option')).not.toBeInTheDocument()
    expect(reason.closest('[aria-hidden="true"]')).toBeNull()
    expect(consoleError).not.toHaveBeenCalled()
  }, 40000)

  // e24-t10 / B3. A failed per-line balance read used to become "no stock held"
  // (null), so the form printed a factually false statement about inventory —
  // "الكمية المطلوبة في البند 1 تتجاوز الرصيد المتاح (0)" — with no error and
  // no retry. It must instead report the failed read, block Save, and recover
  // into the real over-balance check once the read succeeds.
  it('reports a failed balance read honestly, blocks Save, and recovers on retry', async () => {
    useHandlers('fail')
    const user = userEvent.setup()
    renderPage()

    await screen.findByText('سند صرف جديد')
    await chooseSourceWarehouse(user)
    await chooseMaterial(user)
    const quantity = screen.getByLabelText('الكمية')
    await user.clear(quantity)
    // Deliberately over the balance seeded below, so a successful read must
    // produce the genuine over-balance block.
    await user.type(quantity, '150')

    const failure = await screen.findByTestId('balance-read-error')
    expect(failure).toHaveAttribute('role', 'alert')
    expect(failure).toHaveTextContent('تعذّر جلب الأرصدة المتاحة. أعد المحاولة قبل الحفظ.')
    // The false claim about inventory is gone.
    expect(screen.queryByText(/تتجاوز الرصيد المتاح/)).not.toBeInTheDocument()
    expect(document.body.textContent).not.toContain('الرصيد المتاح (0)')
    // Fail CLOSED: an unverified balance never reaches persistence.
    expect(screen.getByRole('button', { name: 'حفظ المسودة' })).toBeDisabled()
    expect(postedBody).toBeUndefined()

    // Retrying re-reads the balances; the recovered read then produces the
    // REAL block for the same line (AGENTS.md rule 3 is not weakened).
    server.use(
      http.get(`${API_BASE_URL}/inventory/balances`, () =>
        okPageJson([
          {
            warehouseId: SOURCE_WAREHOUSE_ID,
            materialId: MATERIAL_ID,
            quantity: 100,
            unitOfMeasureId: UNIT_OF_MEASURE_ID,
          },
        ]),
      ),
    )
    await user.click(within(failure).getByRole('button', { name: 'إعادة المحاولة' }))

    expect(
      await screen.findByText(/^الكمية المطلوبة في البند ١ تتجاوز الرصيد المتاح \(١٠٠\)/),
    ).toBeInTheDocument()
    expect(screen.queryByTestId('balance-read-error')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'حفظ المسودة' })).toBeDisabled()
    expect(postedBody).toBeUndefined()
  }, 40000)

  // Awaited-create guard (same pattern as the receiving form): the success
  // toast fires exactly once, in Arabic, before the detail navigation.
  it('creates an Issue draft, toasts the Arabic success once, and navigates to the detail route', async () => {
    const store = useHandlers(100)
    const user = userEvent.setup()
    renderPage()

    await screen.findByText('سند صرف جديد')
    await fillValidIssueForm(user)
    await user.click(screen.getByRole('button', { name: 'حفظ المسودة' }))

    await waitFor(() => expect(screen.getByTestId('detail-stub')).toBeInTheDocument())
    expect(screen.queryByText('إلغاء التغييرات غير المحفوظة')).not.toBeInTheDocument()
    expect(toastSuccess).toHaveBeenCalledTimes(1)
    expect(toastSuccess).toHaveBeenCalledWith({ title: 'تم إنشاء سند الصرف.' })
    expect(store).toHaveLength(1)
    expect(store[0]?.documentType).toBe('Issue')
    expect(store[0]?.documentStatus).toBe('Draft')
    // The paper pair lands through its own route after the draft create.
    expect(store[0]?.paperDocumentNumber).toBe('2026/000042')
    expect(store[0]?.issueTo?.recipientType).toBe('Employee')
    expect(store[0]?.issueTo?.recipientId).toBe(EMPLOYEE_RECIPIENT.id)
  }, 40000)

  it('sends a single create request when Save is clicked twice in rapid succession', async () => {
    useHandlers(100)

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
    renderPage()

    await screen.findByText('سند صرف جديد')
    await fillValidIssueForm(user)
    const save = screen.getByRole('button', { name: 'حفظ المسودة' })
    await user.click(save)
    // Waiting for the request guarantees the first submit is in flight; the
    // awaited mutation must keep isSubmitting true and the button disabled.
    await waitFor(() => expect(createRequests).toBe(1))
    expect(save).toBeDisabled()

    await user.click(save)
    expect(createRequests).toBe(1)

    releaseCreate()
    await waitFor(() => expect(screen.getByTestId('detail-stub')).toBeInTheDocument())
    expect(createRequests).toBe(1)
    expect(toastSuccess).toHaveBeenCalledTimes(1)
  }, 40000)

  it('does not toast on the mutation error path; the Arabic error banner still renders', async () => {
    useHandlers(100)
    server.use(
      http.post(`${API_BASE_URL}/warehouse-documents/complete-draft`, () =>
        errJson(409, {
          code: 'WAREHOUSE_DOCUMENTS_LINES_REQUIRED',
          message: 'The draft must carry at least one line.',
        }),
      ),
    )

    const user = userEvent.setup()
    renderPage()

    await screen.findByText('سند صرف جديد')
    await fillValidIssueForm(user)
    await user.click(screen.getByRole('button', { name: 'حفظ المسودة' }))

    expect(await screen.findByText('يجب إضافة بند واحد على الأقل قبل التقديم.')).toBeInTheDocument()
    expect(screen.queryByTestId('detail-stub')).not.toBeInTheDocument()
    expect(toastSuccess).not.toHaveBeenCalled()
    // No draft was created, so the partial-create recovery surface stays away.
    expect(document.querySelector('[data-slot="draft-paper-reference-recovery"]')).toBeNull()
  }, 40000)

  it('keeps the created draft reachable when the paper-reference write fails', async () => {
    const store = useHandlers(100)
    const paperAttempts = { count: 0 }
    // complete-draft succeeds, but every paper-reference write is rejected:
    // this is the exact partial failure where the draft already exists.
    server.use(paperReferenceHandlerWithFailures(store, paperAttempts, Number.POSITIVE_INFINITY))

    const user = userEvent.setup()
    renderPage()

    await screen.findByText('سند صرف جديد')
    await fillValidIssueForm(user)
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
  }, 40000)

  it('retries only the paper reference after a partial failure, without re-creating the draft', async () => {
    const store = useHandlers(100)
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
    renderPage()

    await screen.findByText('سند صرف جديد')
    await fillValidIssueForm(user)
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
    expect(store[0]?.paperDocumentNumber).toBe('2026/000042')
    expect(document.querySelector('[data-slot="draft-paper-reference-recovery"]')).toBeNull()
  }, 40000)

  it('does not toast when schema validation blocks the submit', async () => {
    useHandlers(100)
    const user = userEvent.setup()
    renderPage()

    await screen.findByText('سند صرف جديد')
    await user.click(screen.getByRole('button', { name: 'حفظ المسودة' }))

    expect(await screen.findByText('يجب اختيار مستودع صالح من القائمة.')).toBeInTheDocument()
    expect(toastSuccess).not.toHaveBeenCalled()
    expect(postedBody).toBeUndefined()
  })

  it('blocks a zero-line submit with the Arabic empty-lines message and allows it after adding a valid line', async () => {
    const store = useHandlers(100)
    const user = userEvent.setup()
    renderPage()

    await screen.findByText('سند صرف جديد')
    await fillValidIssueForm(user)
    await user.click(screen.getByRole('button', { name: 'إزالة البند ١' }))
    await user.click(screen.getByRole('button', { name: 'حفظ المسودة' }))

    expect(await screen.findByText('أضف بنداً واحداً على الأقل.')).toBeInTheDocument()
    // Blocked client-side: no create request reached the server.
    expect(postedBody).toBeUndefined()
    expect(store).toHaveLength(0)
    expect(toastSuccess).not.toHaveBeenCalled()
    expect(screen.queryByTestId('detail-stub')).not.toBeInTheDocument()

    // Adding a valid line re-enables the normal submit path.
    await user.click(screen.getByRole('button', { name: 'إضافة بند' }))
    await chooseMaterial(user)
    const quantity = screen.getByLabelText('الكمية')
    await user.clear(quantity)
    await user.type(quantity, '2')
    await user.click(screen.getByRole('button', { name: 'حفظ المسودة' }))

    await waitFor(() => expect(screen.getByTestId('detail-stub')).toBeInTheDocument())
    expect(toastSuccess).toHaveBeenCalledTimes(1)
    expect(toastSuccess).toHaveBeenCalledWith({ title: 'تم إنشاء سند الصرف.' })
    expect(store).toHaveLength(1)
    expect(store[0]?.documentType).toBe('Issue')
  }, 40000)

  it('asks before leaving a dirty form and keeps the page and values on dismiss', async () => {
    useHandlers(100)
    const user = userEvent.setup()
    renderPage()

    await screen.findByText('سند صرف جديد')
    const paperNumber = screen.getByLabelText('رقم المستند الورقي')
    await user.type(paperNumber, '2026/999')
    await user.click(screen.getByRole('button', { name: 'إلغاء' }))

    expect(await screen.findByText('إلغاء التغييرات غير المحفوظة')).toBeInTheDocument()
    expect(
      screen.getByText(/لديك تغييرات غير محفوظة.*سيؤدي الإلغاء إلى فقدان جميع البيانات/),
    ).toBeInTheDocument()
    expect(screen.queryByTestId('list-stub')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'متابعة التحرير' }))

    expect(screen.queryByText('إلغاء التغييرات غير المحفوظة')).not.toBeInTheDocument()
    expect(screen.queryByTestId('list-stub')).not.toBeInTheDocument()
    expect(paperNumber).toHaveValue('2026/999')
  })

  it('navigates to the list after confirming the dirty cancel', async () => {
    useHandlers(100)
    const user = userEvent.setup()
    renderPage()

    await screen.findByText('سند صرف جديد')
    await user.type(screen.getByLabelText('رقم المستند الورقي'), '2026/998')
    await user.click(screen.getByRole('button', { name: 'إلغاء' }))
    expect(await screen.findByText('إلغاء التغييرات غير المحفوظة')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'تأكيد الإلغاء' }))

    await waitFor(() => expect(screen.getByTestId('list-stub')).toBeInTheDocument())
    expect(screen.queryByText('إلغاء التغييرات غير المحفوظة')).not.toBeInTheDocument()
  })

  it('navigates immediately on cancel when the form is clean', async () => {
    useHandlers(100)
    const user = userEvent.setup()
    renderPage()

    await screen.findByText('سند صرف جديد')
    await user.click(screen.getByRole('button', { name: 'إلغاء' }))

    await waitFor(() => expect(screen.getByTestId('list-stub')).toBeInTheDocument())
    expect(screen.queryByText('إلغاء التغييرات غير المحفوظة')).not.toBeInTheDocument()
  })
})

/** Lightweight data-router wrapper for the two original render-only cases. */
function createWrapper() {
  const client = createQueryClient()
  const router = createIssueRouter()
  return function PageWrapper() {
    return (
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    )
  }
}
