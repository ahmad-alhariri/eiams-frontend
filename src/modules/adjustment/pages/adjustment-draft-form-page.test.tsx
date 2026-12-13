import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { okJson, okPageJson } from '@/test/msw/envelope'
import { countNameHandlers } from '@/test/msw/count-wire-fixtures'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { describe, expect, it, vi } from 'vitest'

import { ROUTE_PATHS } from '@/config/routes'
import AdjustmentDraftFormPage from '@/modules/adjustment/pages/adjustment-draft-form-page'
import { authSessionQueryKey } from '@/modules/auth/services/session-lifecycle'
import { server } from '@/test/msw/server'
import type { InventoryCount } from '@/modules/inventory-count/types/inventory-count.types'
import type { SessionResponse } from '@/modules/auth/types/session.types'
import { createSessionUser, createSessionRole, createSessionScope } from '@/test/msw/factories'

const COUNT_ID = '223e4567-e89b-42d3-a456-426614174002'

/**
 * Serves the count-lines AND count-detail queries the page runs before seeding.
 *
 * The count→adjustment launch requires a CLOSED count: the backend accepts an
 * adjustment only from a closed session
 * (`CreateAdjustmentFromCountCommandHandler`), so a `Completed` count 404s on
 * `POST /api/v1/inventory-counts/{id}/adjustment`. The default fixture is
 * therefore `Closed` — the only status that reaches the seeded draft form.
 */
function useCountLinesHandler(status: InventoryCount['status'] = 'Closed') {
  server.use(
    ...countNameHandlers({
      materials: {
        '723e4567-e89b-42d3-a456-426614174007': 'حاسوب مكتبي',
        '753e4567-e89b-42d3-a456-426614174009': 'حاسوب من الصفحة الثانية',
        '743e4567-e89b-42d3-a456-426614174008': 'ورق تصوير A4',
      },
      warehouses: {
        '823e4567-e89b-42d3-a456-426614174008': 'المستودع المركزي',
      },
    }),
    http.get(`*/api/v1/inventory-counts/${COUNT_ID}/lines`, () =>
      okPageJson(
        [
          {
            id: 'a23e4567-e89b-42d3-a456-426614174001',
            materialId: '723e4567-e89b-42d3-a456-426614174007',
            assetId: null,
            difference: -2,
            varianceReason: null,
            snapshotQuantity: 25,
            actualQuantity: 23,
          },
          {
            id: 'b23e4567-e89b-42d3-a456-426614174002',
            materialId: '743e4567-e89b-42d3-a456-426614174008',
            assetId: null,
            difference: 0,
            varianceReason: null,
            snapshotQuantity: 10,
            actualQuantity: 10,
          },
        ],
        { page: 1, pageSize: 200, totalCount: 2, totalPages: 1 },
      ),
    ),
    http.get(`*/api/v1/inventory-counts/${COUNT_ID}`, () =>
      okJson({
        id: COUNT_ID,
        warehouseId: '823e4567-e89b-42d3-a456-426614174008',
        countType: 'Cycle',
        scopeType: 'EntireWarehouse',
        freezePolicy: 'SoftFreeze',
        status,
        rowVersion: 1,
        plannedAtUtc: '2026-08-24T08:00:00.000Z',
        startedAtUtc: '2026-08-24T09:00:00.000Z',
        completedAtUtc: null,
        closedAtUtc: null,
        abortedAtUtc: null,
        materialDomainId: null,
        summary: { totalLines: 2, countedLines: 2, varianceLines: 1, totalAbsoluteDifference: 2 },
        settlement: { status: 'Pending', adjustmentId: null, adjustmentStatus: null },
      }),
    ),
  )
}

function usePagedCountLinesHandler() {
  const requestedPages: number[] = []
  // Both fixtures differ only in fields the contract types loosely.
  type CountLineView = {
    id: string
    materialId: string
    assetId: string | null
    difference: number
    varianceReason: string | null
    snapshotQuantity: number
    actualQuantity: number | null
  }

  const matchingLines = Array.from({ length: 200 }, (_, index) => ({
    id: `count-line-${index}`,
    materialId: '743e4567-e89b-42d3-a456-426614174008',
    assetId: null,
    difference: 0,
    varianceReason: null,
    snapshotQuantity: 10,
    actualQuantity: 10,
  }))
  const laterVariance = {
    id: 'count-line-200',
    materialId: '753e4567-e89b-42d3-a456-426614174009',
    assetId: null,
    difference: -1,
    varianceReason: 'عجز مرصود في الصفحة الثانية',
    snapshotQuantity: 4,
    actualQuantity: 3,
  }

  server.use(
    http.get(`*/api/v1/inventory-counts/${COUNT_ID}/lines`, ({ request }) => {
      const page = Number(new URL(request.url).searchParams.get('page') ?? '1')
      requestedPages.push(page - 1)
      return okPageJson<CountLineView>(page === 1 ? matchingLines : [laterVariance], {
        page,
        pageSize: 200,
        totalCount: 201,
        totalPages: 2,
      })
    }),
    http.get(`*/api/v1/inventory-counts/${COUNT_ID}`, () =>
      okJson({
        id: COUNT_ID,
        warehouseId: '823e4567-e89b-42d3-a456-426614174008',
        countType: 'Cycle',
        scopeType: 'EntireWarehouse',
        freezePolicy: 'SoftFreeze',
        status: 'Closed',
        rowVersion: 1,
        plannedAtUtc: '2026-08-24T08:00:00.000Z',
        startedAtUtc: '2026-08-24T09:00:00.000Z',
        completedAtUtc: null,
        closedAtUtc: null,
        abortedAtUtc: null,
        materialDomainId: null,
        summary: { totalLines: 2, countedLines: 2, varianceLines: 1, totalAbsoluteDifference: 2 },
        settlement: { status: 'Pending', adjustmentId: null, adjustmentStatus: null },
      }),
    ),
  )

  server.use(
    ...countNameHandlers({
      materials: {
        '723e4567-e89b-42d3-a456-426614174007': 'حاسوب مكتبي',
        '753e4567-e89b-42d3-a456-426614174009': 'حاسوب من الصفحة الثانية',
        '743e4567-e89b-42d3-a456-426614174008': 'ورق تصوير A4',
      },
      warehouses: {
        '823e4567-e89b-42d3-a456-426614174008': 'المستودع المركزي',
      },
    }),
  )
  return requestedPages
}

vi.mock('@/shared/scopes/use-scoped-warehouse-selector', () => ({
  useScopedWarehouseSelector: () => ({
    scopeReady: true,
    loadOptions: vi.fn().mockImplementation((search: string) =>
      Promise.resolve(
        [
          { value: '823e4567-e89b-42d3-a456-426614174008', label: 'المستودع المركزي', payload: {} },
          { value: '833e4567-e89b-42d3-a456-426614174009', label: 'مستودع الفرع', payload: {} },
        ]
          .filter((option) => option.label.includes(search ?? ''))
          .map((option) => ({ ...option })),
      ),
    ),
  }),
}))

vi.mock('@/shared/scopes/use-scoped-material-selector', () => ({
  useScopedMaterialSelector: () => ({
    scopeReady: true,
    loadOptions: vi.fn().mockImplementation((search: string) =>
      Promise.resolve(
        [
          {
            value: '723e4567-e89b-42d3-a456-426614174007',
            label: 'حاسوب مكتبي',
            payload: { nameAr: 'حاسوب مكتبي' },
          },
          {
            value: '743e4567-e89b-42d3-a456-426614174008',
            label: 'ورق تصوير A4',
            payload: { nameAr: 'ورق تصوير A4' },
          },
        ]
          .filter((option) => option.label.includes(search ?? ''))
          .map((option) => ({ ...option })),
      ),
    ),
  }),
}))

const activeScope = vi.hoisted(() => ({
  key: { kind: 'enterprise' as const } as { kind: 'enterprise' } | undefined,
}))

vi.mock('@/modules/auth/hooks/use-active-scope-context', () => ({
  useActiveScopeContext: () => ({ activeScopeCacheKey: activeScope.key }),
}))

const WAREHOUSE_ID = '823e4567-e89b-42d3-a456-426614174008'
const MATERIAL_ID = '723e4567-e89b-42d3-a456-426614174007'

function sessionWith(permissionCodes: readonly string[]): SessionResponse {
  return {
    user: createSessionUser({ firstName: 'مدير المستودع' }),
    role: createSessionRole(),
    activeScope: createSessionScope(),
    permissionCodes: [...permissionCodes],
  }
}

let capturedCreateBody: unknown = null

function useCreateHandler() {
  capturedCreateBody = null
  server.use(
    http.post('*/api/v1/adjustments', async ({ request }) => {
      capturedCreateBody = await request.json()
      return okJson(
        {
          id: '423e4567-e89b-42d3-a456-426614174004',
          warehouseId: WAREHOUSE_ID,
          warehouseCode: 'WH-01',
          warehouseName: 'المستودع المركزي',
          countId: null,
          purpose: 'DirectCorrection',
          status: 'Draft',
          reason: 'تصحيح خطأ إدخال',
          systemReferenceNumber: 'EIAMS-ADJ-DRAFT-0001',
          documentStatus: 'Draft',
          createdAtUtc: '2026-08-26T08:00:00.000Z',
          postedAtUtc: null,
          rowVersion: 1,
          lines: [],
        },
        { status: 201 },
      )
    }),
  )
}

function renderForm(initialEntry: string = ROUTE_PATHS.adjustmentNew) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(
    authSessionQueryKey,
    sessionWith(['document.view', 'document.create', 'document.post']),
  )
  // `useBlocker` (the dirty-exit guard) requires a data router; a plain
  // MemoryRouter throws. The list/count stubs let navigation be asserted.
  const router = createMemoryRouter(
    [
      { path: ROUTE_PATHS.adjustmentNew, element: <AdjustmentDraftFormPage /> },
      { path: ROUTE_PATHS.adjustments, element: <p>القائمة</p> },
      { path: ROUTE_PATHS.countDetail, element: <p>جلسة الجرد المطلوبة</p> },
    ],
    { initialEntries: [initialEntry] },
  )
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
}

async function fillAndSubmitValidDirectCorrection(user: ReturnType<typeof userEvent.setup>) {
  // AsyncSelect is a type-to-search combobox: type ≥2 chars, wait for the
  // debounced load, then pick from the opened listbox.
  await user.type(screen.getByRole('combobox', { name: 'مستودع التسوية' }), 'المستودع')
  await user.click(await screen.findByRole('option', { name: /المستودع المركزي/ }))

  const reason = screen.getByLabelText('سبب التسوية')
  await user.type(reason, 'تصحيح خطأ إدخال')

  await user.type(screen.getByRole('combobox', { name: 'مادة البند ١' }), 'حاسوب')
  await user.click(await screen.findByRole('option', { name: /حاسوب مكتبي/ }))

  // jsdom sanitizes per-keystroke values on <input type=number>; set directly.
  fireEvent.change(screen.getByLabelText(/فرق الكمية/), { target: { value: '-2' } })
  await user.type(screen.getByLabelText('سبب الفرق'), 'عجز مرصود أثناء التدقيق')

  await user.click(screen.getByRole('button', { name: 'حفظ المسودة' }))
}

describe('AdjustmentDraftFormPage (e21-t04)', () => {
  it('returns to the originating count using Tab and Enter on the lifecycle recovery link', async () => {
    useCountLinesHandler('InProgress')
    renderForm(`/adjustments/new?countId=${COUNT_ID}&purpose=CountVariance`)
    const user = userEvent.setup()
    const link = await screen.findByRole('link', { name: 'العودة إلى جلسة الجرد' })
    await user.tab()
    expect(link).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(await screen.findByText('جلسة الجرد المطلوبة')).toBeVisible()
  })

  it.each(['Planned', 'InProgress', 'Completed'] as const)(
    'blocks the count→adjustment launch for a %s count with Arabic recovery',
    async (status) => {
      useCountLinesHandler(status)
      renderForm(`/adjustments/new?countId=${COUNT_ID}&purpose=CountVariance`)
      expect(await screen.findByText('جلسة الجرد غير جاهزة للتسوية')).toBeVisible()
      expect(screen.queryByRole('button', { name: 'حفظ المسودة' })).not.toBeInTheDocument()
      expect(screen.getByRole('link', { name: 'العودة إلى جلسة الجرد' })).toHaveAttribute(
        'href',
        `/counts/${COUNT_ID}`,
      )
    },
  )

  it('allows a Closed count and saves the authoritative warehouse despite a tampered link', async () => {
    useCountLinesHandler('Closed')
    useCreateHandler()
    renderForm(
      `/adjustments/new?countId=${COUNT_ID}&purpose=CountVariance&warehouseId=833e4567-e89b-42d3-a456-426614174009`,
    )
    const user = userEvent.setup()
    await screen.findByText(/هذا السند مرتبط بجلسة الجرد/)
    await user.type(screen.getByLabelText('سبب التسوية'), 'تسوية فروقات الجرد')
    await user.type(screen.getByLabelText('سبب الفرق'), 'عجز مرصود')
    await user.click(screen.getByRole('button', { name: 'حفظ المسودة' }))
    await waitFor(() =>
      expect(capturedCreateBody).toMatchObject({ countId: COUNT_ID, warehouseId: WAREHOUSE_ID }),
    )
  })

  it.each([false, true])(
    'blocks an unusable seed (unentered: %s) instead of mounting an empty locked row',
    async (unentered) => {
      useCountLinesHandler()
      server.use(
        http.get(`*/api/v1/inventory-counts/${COUNT_ID}/lines`, () =>
          okPageJson(
            [
              {
                countLineId: 'line',
                material: { id: MATERIAL_ID, displayName: 'حاسوب مكتبي' },
                snapshotQuantity: 25,
                actualQuantity: unentered ? null : 25,
                difference: 0,
              },
            ],
            { page: 1, pageSize: 200, totalCount: 1, totalPages: 1 },
          ),
        ),
      )
      renderForm(`/adjustments/new?countId=${COUNT_ID}&purpose=CountVariance`)
      expect(
        await screen.findByText(unentered ? 'بيانات الجرد غير مكتملة' : 'لا توجد فروقات للتسوية'),
      ).toBeVisible()
      // The CLOSED count passed the launch gate, so what stops the draft now is
      // the variance data — not the count status.
      expect(screen.queryByText('جلسة الجرد غير جاهزة للتسوية')).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'حفظ المسودة' })).not.toBeInTheDocument()
    },
  )

  it('rejects a count link carrying an incompatible purpose', () => {
    renderForm(`/adjustments/new?countId=${COUNT_ID}&purpose=DirectCorrection`)
    expect(screen.getByText('رابط الجرد غير صالح')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'حفظ المسودة' })).not.toBeInTheDocument()
  })

  it('renders a DirectCorrection draft by default with manager controls', async () => {
    renderForm()

    expect(
      await screen.findByRole('heading', { level: 1, name: 'سند تسوية جديد' }),
    ).toBeInTheDocument()
    expect(screen.getByLabelText('غرض التسوية')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'إضافة بند' })).toBeInTheDocument()
  })

  it('locks purpose and warehouse when launched from a count session', async () => {
    useCountLinesHandler()
    renderForm(
      '/adjustments/new?countId=223e4567-e89b-42d3-a456-426614174002&purpose=CountVariance',
    )

    expect(await screen.findByText(/هذا السند مرتبط بجلسة الجرد/)).toBeInTheDocument()
    expect(screen.getByText(/الغرض مقفل وفق جلسة الجرد/)).toBeInTheDocument()
    // A CLOSED count launches the draft form: the save action is live.
    expect(screen.getByRole('button', { name: 'حفظ المسودة' })).toBeEnabled()
  })

  it('preseeds the locked warehouse from the launch deep-link (QA defect D3)', async () => {
    useCountLinesHandler()
    renderForm(
      '/adjustments/new?countId=223e4567-e89b-42d3-a456-426614174002&purpose=CountVariance&warehouseId=823e4567-e89b-42d3-a456-426614174008',
    )

    await screen.findByText(/هذا السند مرتبط بجلسة الجرد/)
    // The warehouse control is disabled but must already hold the launched
    // session's warehouse — otherwise a locked draft can never be saved.
    const trigger = screen.getByRole('combobox', { name: 'مستودع التسوية' })
    expect(trigger).toBeDisabled()
    // The label resolves asynchronously: the scoped selector loads the option list
    // for the locked warehouse id, and only then does the combobox show the name.
    expect(await screen.findByDisplayValue('المستودع المركزي')).toBeInTheDocument()
    // The CLOSED count launched the form: the draft is submittable.
    expect(screen.getByRole('button', { name: 'حفظ المسودة' })).toBeEnabled()
  })

  it('seeds locked variance rows from the count session lines (QA defect D4)', async () => {
    useCountLinesHandler()
    renderForm(
      '/adjustments/new?countId=223e4567-e89b-42d3-a456-426614174002&purpose=CountVariance&warehouseId=823e4567-e89b-42d3-a456-426614174008',
    )

    await screen.findByText(/هذا السند مرتبط بجلسة الجرد/)
    // The seeded row renders read-only material + signed delta; only the
    // reason stays editable — and the form holds the seeded line in its
    // values, so submission will not fail with "lines: too_small".
    expect(await screen.findByText('حاسوب مكتبي')).toBeInTheDocument()
    expect(screen.getByText('-2')).toBeInTheDocument()
    expect(screen.getAllByLabelText('سبب الفرق')).toHaveLength(1)
    // The CLOSED count launched the form: the draft is submittable.
    expect(screen.getByRole('button', { name: 'حفظ المسودة' })).toBeEnabled()
  })

  it('seeds a nonzero variance beyond the first 200 count lines', async () => {
    const requestedPages = usePagedCountLinesHandler()
    renderForm(
      '/adjustments/new?countId=223e4567-e89b-42d3-a456-426614174002&purpose=CountVariance&warehouseId=823e4567-e89b-42d3-a456-426614174008',
    )

    expect(await screen.findByText('حاسوب من الصفحة الثانية')).toBeInTheDocument()
    expect(screen.getByDisplayValue('عجز مرصود في الصفحة الثانية')).toBeInTheDocument()
    expect(screen.getAllByLabelText('سبب الفرق')).toHaveLength(1)
    expect(requestedPages).toEqual([0, 1])
    // The CLOSED count launched the form: the draft is submittable.
    expect(screen.getByRole('button', { name: 'حفظ المسودة' })).toBeEnabled()
  })

  it('never offers Disposal in the purpose dropdown (QA defect D1)', async () => {
    renderForm()
    const user = userEvent.setup()

    await user.click(screen.getByRole('combobox', { name: 'غرض التسوية' }))
    const listbox = await screen.findByRole('listbox')
    const options = Array.from(listbox.querySelectorAll('[role="option"]')).map(
      (option) => option.textContent,
    )
    expect(options).toEqual(['تسوية فروقات الجرد', 'تسوية مباشرة'])
    expect(options.join(' ')).not.toContain('إعدام أصل')
  })

  it('renders the Arabic purpose label on the closed Select trigger (QA defect D2)', async () => {
    renderForm()

    // Default DirectCorrection must show its Arabic label, never the enum.
    await screen.findByRole('heading', { level: 1, name: 'سند تسوية جديد' })
    const trigger = screen.getByRole('combobox', { name: 'غرض التسوية' })
    expect(trigger.textContent).toContain('تسوية مباشرة')
    expect(trigger.textContent).not.toContain('DirectCorrection')

    const user = userEvent.setup()
    await user.click(trigger)
    await user.click(await screen.findByRole('option', { name: 'تسوية فروقات الجرد' }))
    expect(screen.getByRole('combobox', { name: 'غرض التسوية' }).textContent).toContain(
      'تسوية فروقات الجرد',
    )
  })

  it('denies keepers with document.create but without document.post', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(authSessionQueryKey, sessionWith(['document.view', 'document.create']))
    const router = createMemoryRouter(
      [{ path: ROUTE_PATHS.adjustmentNew, element: <AdjustmentDraftFormPage /> }],
      { initialEntries: [ROUTE_PATHS.adjustmentNew] },
    )
    render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    )

    expect(screen.getByText('غير مصرّح')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'حفظ المسودة' })).toBeNull()
  })

  it('submits a valid DirectCorrection draft and navigates to the list', async () => {
    useCreateHandler()
    const user = userEvent.setup()
    renderForm()

    await fillAndSubmitValidDirectCorrection(user)

    await waitFor(
      () => {
        expect(capturedCreateBody).toMatchObject({
          warehouseId: WAREHOUSE_ID,
          purpose: 'DirectCorrection',
          reason: 'تصحيح خطأ إدخال',
          rowVersion: 0,
          lines: [
            {
              materialId: MATERIAL_ID,
              quantityDelta: -2,
              reason: 'عجز مرصود أثناء التدقيق',
            },
          ],
        })
        expect(capturedCreateBody).not.toHaveProperty('countId')
      },
      { timeout: 4000 },
    )
    await screen.findByText('القائمة')
  }, 20000)

  it('blocks submission when required fields are missing', async () => {
    useCreateHandler()
    const user = userEvent.setup()
    renderForm()

    await user.click(screen.getByRole('button', { name: 'حفظ المسودة' }))

    await waitFor(() => {
      expect(screen.getAllByRole('alert').length).toBeGreaterThan(0)
    })
    expect(capturedCreateBody).toBeNull()
  })

  it('adds and removes line rows through the field array', async () => {
    renderForm()
    const user = userEvent.setup()

    await user.click(screen.getByRole('button', { name: 'إضافة بند' }))
    expect(screen.getByLabelText('مادة البند ٢')).toBeInTheDocument()

    await user.click(screen.getAllByRole('button', { name: /إزالة البند/ })[1]!)
    expect(screen.queryByLabelText('مادة البند ٢')).toBeNull()
  })
})
