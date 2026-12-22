import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HttpResponse, http } from 'msw'
import type { PropsWithChildren } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import MaterialsListPage from '@/modules/catalog/pages/materials-list-page'
import { errJson, okPageJson } from '@/test/msw/envelope'
import { server } from '@/test/msw/server'
import { fixtureUuid } from '@/test/msw/factories'
import type {
  Material,
  MaterialFamily,
  MaterialStatus,
  UnitOfMeasure,
} from '@/modules/catalog/types/catalog.types'

const activeScope = vi.hoisted(() => ({
  key: { kind: 'enterprise' as const } as { kind: 'enterprise' } | undefined,
}))
const permissions = vi.hoisted(() => ({ canManage: false }))

vi.mock('@/modules/auth/hooks/use-active-scope-context', () => ({
  useActiveScopeContext: () => ({ activeScopeCacheKey: activeScope.key }),
}))

vi.mock('@/modules/auth/hooks/use-permission', () => ({
  usePermission: () => ({
    has: (code: string) => code === 'catalog.manage' && permissions.canManage,
  }),
}))

const API_BASE_URL = '/api/v1'

/**
 * Wire-shaped fixtures, minted locally: `catalog-wire-fixtures.ts` still mints
 * the frozen snapshot's records (`materialId`, a nested `unit` reference,
 * `nameAr`, `rowVersion`) and no longer typechecks against `catalog.api-types`.
 */
function makeFamily(overrides: Partial<MaterialFamily> = {}): MaterialFamily {
  return {
    id: fixtureUuid(22),
    categoryId: fixtureUuid(21),
    name: 'الحواسيب',
    code: 'IT-HW-PC',
    status: 'Active',
    ...overrides,
  }
}

function makeMaterial(overrides: Partial<Material> = {}): Material {
  return {
    id: fixtureUuid(60),
    familyId: fixtureUuid(22),
    nameAr: 'حاسوب مكتبي',
    nameEn: null,
    code: 'IT-HW-PC-001',
    materialKind: 'Consumable',
    trackingType: 'Quantity',
    hasExpiry: false,
    requiresAssetNumber: false,
    catalogVersion: 2,
    attributes: null,
    status: 'Active',
    materialDomainId: fixtureUuid(20),
    materialDomainName: 'تقنية المعلومات',
    baseUnitId: fixtureUuid(23),
    baseUnitSymbol: 'EA',
    ...overrides,
  }
}

function makeUnit(overrides: Partial<UnitOfMeasure> = {}): UnitOfMeasure {
  return {
    id: fixtureUuid(23),
    name: 'قطعة',
    symbol: 'EA',
    unitType: 'Quantity',
    status: 'Active',
    ...overrides,
  }
}

function createWrapper(options: { retry?: false } = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: options.retry === false ? false : 1 } },
  })

  return function QueryWrapper({ children }: PropsWithChildren) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>
  }
}

afterEach(() => {
  activeScope.key = { kind: 'enterprise' }
  permissions.canManage = false
})

describe('MaterialsListPage', () => {
  it('renders contract-backed materials and sends ONE-based server pagination', async () => {
    const family = makeFamily()
    const material = makeMaterial()
    let receivedPage: string | null = null
    let receivedPageSize: string | null = null

    server.use(
      http.get(`${API_BASE_URL}/catalog/materials`, ({ request }) => {
        const url = new URL(request.url)
        receivedPage = url.searchParams.get('page')
        receivedPageSize = url.searchParams.get('pageSize')
        return okPageJson([material], { page: 1, pageSize: 10, totalCount: 11, totalPages: 2 })
      }),
      http.get(`${API_BASE_URL}/catalog/families`, () => okPageJson([family])),
      http.get(`${API_BASE_URL}/catalog/units-of-measure`, () => okPageJson([])),
    )

    render(<MaterialsListPage />, { wrapper: createWrapper() })

    expect(await screen.findByRole('heading', { level: 1, name: 'الأصناف' })).toBeInTheDocument()
    expect(await screen.findByText(material.nameAr)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: material.nameAr })).toHaveAttribute(
      'href',
      `/catalog/materials/${material.id}`,
    )
    // The material's base unit is a flat `baseUnitSymbol`; the `unit` reference
    // the frozen snapshot described is not on the wire.
    expect(screen.getByText(material.baseUnitSymbol)).toBeInTheDocument()
    expect(screen.getByText(family.name)).toBeInTheDocument()
    expect(screen.getByText('مستهلكة')).toBeInTheDocument()
    expect(screen.getByText('غير مطلوب')).toBeInTheDocument()
    // Table controls are one-based AND so is the wire. `ListMaterialsQuery`
    // declares `page`, which is the parameter the backend binds; `pageIndex` was
    // the snapshot's name and the server discards it. A `- 1` here is what put
    // `page=0` on the wire — answered with 400 REQUEST_VALIDATION_FAILED.
    expect(receivedPage).toBe('1')
    expect(receivedPageSize).toBe('10')
  })

  it('forwards family and status filters to the server', async () => {
    const user = userEvent.setup()
    const family = makeFamily()
    const receivedFilters: Array<{
      familyId: string | null
      status: string | null
    }> = []

    server.use(
      http.get(`${API_BASE_URL}/catalog/families`, () => okPageJson([family])),
      http.get(`${API_BASE_URL}/catalog/units-of-measure`, () => okPageJson([])),
      http.get(`${API_BASE_URL}/catalog/materials`, ({ request }) => {
        const url = new URL(request.url)
        receivedFilters.push({
          familyId: url.searchParams.get('familyId'),
          status: url.searchParams.get('status'),
        })
        return okPageJson([makeMaterial()])
      }),
    )

    render(<MaterialsListPage />, { wrapper: createWrapper() })

    await screen.findByText('حاسوب مكتبي')
    await user.click(screen.getByRole('combobox', { name: 'تصفية حسب العائلة' }))
    await user.click(await screen.findByRole('option', { name: family.name }))
    await user.click(screen.getByRole('combobox', { name: 'تصفية حسب حالة الصنف' }))
    await user.click(await screen.findByRole('option', { name: 'غير نشط' }))

    await waitFor(() =>
      expect(receivedFilters).toContainEqual({
        familyId: family.id,
        status: 'Inactive',
      }),
    )
  })

  it('filters the loaded page by kind locally, because no materials list binds the kind', async () => {
    const user = userEvent.setup()
    const family = makeFamily()
    const receivedKinds: Array<string | null> = []
    server.use(
      http.get(`${API_BASE_URL}/catalog/families`, () => okPageJson([family])),
      http.get(`${API_BASE_URL}/catalog/units-of-measure`, () => okPageJson([])),
      http.get(`${API_BASE_URL}/catalog/materials`, ({ request }) => {
        receivedKinds.push(new URL(request.url).searchParams.get('materialKind'))
        return okPageJson([makeMaterial({ materialKind: 'Asset' })])
      }),
    )

    render(<MaterialsListPage />, { wrapper: createWrapper() })
    await screen.findByText('حاسوب مكتبي')
    await user.click(
      screen.getByRole('combobox', { name: 'تصفية حسب نوع الصنف ضمن الصفحة المعروضة' }),
    )
    await user.click(await screen.findByRole('option', { name: 'أصل ثابت' }))

    await waitFor(() =>
      expect(
        screen.getByRole('combobox', { name: 'تصفية حسب نوع الصنف ضمن الصفحة المعروضة' }),
      ).toHaveTextContent('أصل ثابت'),
    )
    // The Asset row survives the client-side filter.
    expect(screen.getByText('حاسوب مكتبي')).toBeInTheDocument()
    // `GET /catalog/materials` binds `familyId`, `materialDomainId` and
    // `status` — never `materialKind`. Sending it was fiction.
    expect(receivedKinds.every((kind) => kind === null)).toBe(true)
  })

  it('sends the debounced trimmed search to the server and retries a failed materials request', async () => {
    const user = userEvent.setup()
    const searches: string[] = []
    let attempts = 0

    server.use(
      http.get(`${API_BASE_URL}/catalog/families`, () => okPageJson([])),
      http.get(`${API_BASE_URL}/catalog/units-of-measure`, () => okPageJson([])),
      http.get(`${API_BASE_URL}/catalog/materials`, ({ request }) => {
        attempts += 1
        searches.push(new URL(request.url).searchParams.get('search') ?? '')
        return attempts === 1
          ? new HttpResponse(null, { status: 500 })
          : okPageJson([makeMaterial()])
      }),
    )

    render(<MaterialsListPage />, { wrapper: createWrapper({ retry: false }) })

    expect(await screen.findByRole('heading', { name: 'تعذّر تحميل الأصناف' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'إعادة المحاولة' }))
    await screen.findByText('حاسوب مكتبي')
    // The probe types padding around the term: the settled query is trimmed
    // before it reaches the wire.
    await user.type(screen.getByRole('searchbox', { name: 'بحث' }), '  حاسوب  ')

    // `GET /catalog/materials` binds `search` (trimmed, case-insensitive over
    // the whole catalogue, applied BEFORE paging), so the box must issue a real
    // request with the settled term instead of only filtering loaded rows.
    await waitFor(() => expect(searches).toContain('حاسوب'), { timeout: 3000 })
    expect(searches.every((search) => search === '' || search === 'حاسوب')).toBe(true)
    expect(screen.getByText('حاسوب مكتبي')).toBeInTheDocument()
  })

  it('resets a page-2 search to page 1 without an intermediate (page 2, new term) request', async () => {
    const user = userEvent.setup()
    const received: Array<{ page: string | null; search: string | null }> = []

    server.use(
      http.get(`${API_BASE_URL}/catalog/families`, () => okPageJson([])),
      http.get(`${API_BASE_URL}/catalog/units-of-measure`, () => okPageJson([])),
      http.get(`${API_BASE_URL}/catalog/materials`, ({ request }) => {
        const url = new URL(request.url)
        const page = Number(url.searchParams.get('page') ?? '1')
        received.push({
          page: url.searchParams.get('page'),
          search: url.searchParams.get('search'),
        })
        return okPageJson([makeMaterial()], {
          page,
          pageSize: 10,
          totalCount: 25,
          totalPages: 3,
        })
      }),
    )

    render(<MaterialsListPage />, { wrapper: createWrapper() })
    await screen.findByText('حاسوب مكتبي')

    await user.click(screen.getByRole('button', { name: 'الصفحة التالية' }))
    await waitFor(() => expect(received).toContainEqual({ page: '2', search: null }))

    await user.type(screen.getByRole('searchbox', { name: 'بحث' }), 'حاسوب')
    await waitFor(() => expect(received).toContainEqual({ page: '1', search: 'حاسوب' }), {
      timeout: 3000,
    })
    // The input owns the 300ms debounce, so the settled term arrives together
    // with the page reset: page 2 is never queried with the new term.
    expect(received).not.toContainEqual({ page: '2', search: 'حاسوب' })
  })

  it('refetches the unfiltered page exactly once when a settled search is cleared', async () => {
    const user = userEvent.setup()
    const received: Array<string | null> = []

    server.use(
      http.get(`${API_BASE_URL}/catalog/families`, () => okPageJson([])),
      http.get(`${API_BASE_URL}/catalog/units-of-measure`, () => okPageJson([])),
      http.get(`${API_BASE_URL}/catalog/materials`, ({ request }) => {
        received.push(new URL(request.url).searchParams.get('search'))
        return okPageJson([makeMaterial()])
      }),
    )

    render(<MaterialsListPage />, { wrapper: createWrapper() })
    await screen.findByText('حاسوب مكتبي')
    await user.type(screen.getByRole('searchbox', { name: 'بحث' }), 'حاسوب')
    await waitFor(() => expect(received).toContain('حاسوب'), { timeout: 3000 })

    const beforeClear = received.length
    await user.click(screen.getByRole('button', { name: 'مسح البحث' }))
    await waitFor(() => expect(received.slice(beforeClear)).toEqual([null]))
    // Past the input's 300ms debounce: restoring the cached unfiltered page
    // must not schedule a second fetch.
    await new Promise((resolve) => setTimeout(resolve, 350))
    expect(received.slice(beforeClear)).toEqual([null])
    expect(screen.getByText('حاسوب مكتبي')).toBeInTheDocument()
  })

  it('deactivates a material through the integer status command', async () => {
    permissions.canManage = true
    const material = makeMaterial()
    const statusBodies: unknown[] = []
    const user = userEvent.setup()
    server.use(
      http.get(`${API_BASE_URL}/catalog/materials`, () => okPageJson([material])),
      http.get(`${API_BASE_URL}/catalog/families`, () => okPageJson([])),
      http.get(`${API_BASE_URL}/catalog/units-of-measure`, () => okPageJson([])),
      http.put(`${API_BASE_URL}/catalog/materials/${material.id}/status`, async ({ request }) => {
        statusBodies.push(await request.json())
        return new HttpResponse(null, { status: 204 })
      }),
    )

    render(<MaterialsListPage />, { wrapper: createWrapper() })
    await user.click(await screen.findByRole('button', { name: `تعطيل ${material.nameAr}` }))
    const confirmation = await screen.findByRole('alertdialog')
    await user.click(within(confirmation).getByRole('button', { name: 'تعطيل المادة' }))

    await waitFor(() =>
      expect(statusBodies).toEqual([
        { status: 1, expectedCatalogVersion: material.catalogVersion },
      ]),
    )
  })

  it('warns in Arabic that archiving is terminal and sends the loaded catalog version', async () => {
    permissions.canManage = true
    const material = makeMaterial()
    const statusBodies: unknown[] = []
    const user = userEvent.setup()
    server.use(
      http.get(`${API_BASE_URL}/catalog/materials`, () => okPageJson([material])),
      http.get(`${API_BASE_URL}/catalog/families`, () => okPageJson([])),
      http.get(`${API_BASE_URL}/catalog/units-of-measure`, () => okPageJson([])),
      http.put(`${API_BASE_URL}/catalog/materials/${material.id}/status`, async ({ request }) => {
        statusBodies.push(await request.json())
        return new HttpResponse(null, { status: 204 })
      }),
    )

    render(<MaterialsListPage />, { wrapper: createWrapper() })
    await user.click(await screen.findByRole('button', { name: `أرشفة ${material.nameAr}` }))

    const confirmation = await screen.findByRole('alertdialog', { name: 'أرشفة مادة' })
    // `Archived` is terminal server-side, so the copy says the state is final
    // and that the UI offers no route out of it.
    expect(
      within(confirmation).getByText(/الأرشفة نهائية ولا يمكن التراجع عنها/),
    ).toBeInTheDocument()
    expect(
      within(confirmation).getByText(/لا يعرض النظام أي طريقة للخروج من حالة الأرشيف/),
    ).toBeInTheDocument()
    const confirmArchive = within(confirmation).getByRole('button', { name: 'أرشفة نهائية' })
    expect(confirmArchive).toBeInTheDocument()

    await user.click(confirmArchive)

    // `SetMaterialStatusController` binds `{ status, expectedCatalogVersion }`;
    // the fixture row was loaded with catalogVersion 2 and archive is ordinal 2.
    // A missing or substituted version would be a 400/409, never a silent write.
    await waitFor(() => expect(statusBodies).toEqual([{ status: 2, expectedCatalogVersion: 2 }]))
  })

  it('shows an Archived badge and hides every way back out of the archived state', async () => {
    permissions.canManage = true
    const status: MaterialStatus = 'Archived'
    const material = makeMaterial({ status })
    server.use(
      http.get(`${API_BASE_URL}/catalog/materials`, () => okPageJson([material])),
      http.get(`${API_BASE_URL}/catalog/families`, () => okPageJson([])),
      http.get(`${API_BASE_URL}/catalog/units-of-measure`, () => okPageJson([])),
    )

    render(<MaterialsListPage />, { wrapper: createWrapper() })

    expect(await screen.findByText('مؤرشف نهائياً')).toBeInTheDocument()
    // Edit stays available (a descriptive edit is still legal), but the status
    // actions do not: no ordinal leaves `Archived`.
    expect(screen.getByRole('button', { name: `تعديل ${material.nameAr}` })).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: `تنشيط ${material.nameAr}` }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: `أرشفة ${material.nameAr}` }),
    ).not.toBeInTheDocument()
  })

  it('reloads after a refused save and only the next voluntary edit submits the refreshed version', async () => {
    permissions.canManage = true
    const user = userEvent.setup()
    const family = makeFamily()
    const unit = makeUnit()
    const material = makeMaterial({ catalogVersion: 2 })
    const updateBodies: Array<{ expectedCatalogVersion: number; nameAr: string }> = []
    let serverCatalogVersion = material.catalogVersion
    let refusedOnce = false

    const nameForVersion = (version: number) =>
      version === material.catalogVersion ? material.nameAr : 'حاسوب محدّث من الخادم'

    server.use(
      http.get(`${API_BASE_URL}/catalog/families`, () => okPageJson([family])),
      http.get(`${API_BASE_URL}/catalog/units-of-measure`, () => okPageJson([unit])),
      http.get(`${API_BASE_URL}/catalog/materials`, () =>
        okPageJson([
          makeMaterial({
            catalogVersion: serverCatalogVersion,
            nameAr: nameForVersion(serverCatalogVersion),
          }),
        ]),
      ),
      http.put(`${API_BASE_URL}/catalog/materials/${material.id}`, async ({ request }) => {
        const body = (await request.json()) as {
          expectedCatalogVersion: number
          nameAr: string
        }
        updateBodies.push(body)
        if (!refusedOnce) {
          // Another actor bumped the version between the read and this write.
          refusedOnce = true
          serverCatalogVersion += 1
          return errJson(409, { code: 'MATERIALS_CATALOG_VERSION_MISMATCH', message: 'conflict' })
        }
        return new HttpResponse(null, { status: 204 })
      }),
    )

    render(<MaterialsListPage />, { wrapper: createWrapper() })
    await screen.findByText(material.nameAr)

    await user.click(screen.getByRole('button', { name: `تعديل ${material.nameAr}` }))
    const editDialog = await screen.findByRole('dialog', { name: 'تعديل مادة' })
    const nameInput = within(editDialog).getByLabelText('اسم المادة')
    await user.clear(nameInput)
    await user.type(nameInput, 'اسم مسودة أولى')
    await user.click(within(editDialog).getByRole('button', { name: 'حفظ التعديلات' }))

    const conflictDialog = await screen.findByRole('alertdialog', {
      name: 'تغيّرت المادة على خادم النظام',
    })
    // Exactly one write left the form: the refused one. Nothing re-submitted.
    expect(updateBodies).toEqual([expect.objectContaining({ expectedCatalogVersion: 2 })])
    // The captured form is known stale: its draft stays visible, its save is
    // blocked, and the banner says the reload is what unblocks it. The modal
    // recovery dialog makes the form inert, so its controls are queried with
    // `hidden: true` while it is open.
    expect(within(editDialog).getByText(/لم يعد الحفظ آمناً/)).toBeInTheDocument()
    expect(
      within(editDialog).getByRole('button', { name: 'حفظ التعديلات', hidden: true }),
    ).toBeDisabled()

    await user.click(within(conflictDialog).getByRole('button', { name: 'تحميل النسخة الحالية' }))

    // Successful recovery closes the stale form instead of leaving it to be
    // submitted again with the refused token.
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'تعديل مادة' })).not.toBeInTheDocument(),
    )
    expect(updateBodies).toHaveLength(1)
    await screen.findByText('حاسوب محدّث من الخادم')

    // The next edit is voluntary and starts from the reloaded row.
    await user.click(screen.getByRole('button', { name: 'تعديل حاسوب محدّث من الخادم' }))
    const reopenedDialog = await screen.findByRole('dialog', { name: 'تعديل مادة' })
    const reopenedName = within(reopenedDialog).getByLabelText('اسم المادة')
    await user.clear(reopenedName)
    await user.type(reopenedName, 'اسم مسودة ثانية')
    await user.click(within(reopenedDialog).getByRole('button', { name: 'حفظ التعديلات' }))

    await waitFor(() =>
      expect(updateBodies.map((body) => body.expectedCatalogVersion)).toEqual([2, 3]),
    )
    expect(updateBodies[1]?.nameAr).toBe('اسم مسودة ثانية')
  }, 15_000)

  it('keeps the draft and blocks saving when the authoritative reload fails', async () => {
    permissions.canManage = true
    const user = userEvent.setup()
    const family = makeFamily()
    const unit = makeUnit()
    const material = makeMaterial({ catalogVersion: 2 })
    const updateBodies: Array<{ expectedCatalogVersion: number }> = []
    let failListRead = false
    let serverCatalogVersion = material.catalogVersion

    server.use(
      http.get(`${API_BASE_URL}/catalog/families`, () => okPageJson([family])),
      http.get(`${API_BASE_URL}/catalog/units-of-measure`, () => okPageJson([unit])),
      http.get(`${API_BASE_URL}/catalog/materials`, () =>
        failListRead
          ? new HttpResponse(null, { status: 500 })
          : okPageJson([
              makeMaterial({
                catalogVersion: serverCatalogVersion,
                nameAr:
                  serverCatalogVersion === material.catalogVersion
                    ? material.nameAr
                    : 'حاسوب محدّث من الخادم',
              }),
            ]),
      ),
      http.put(`${API_BASE_URL}/catalog/materials/${material.id}`, async ({ request }) => {
        updateBodies.push((await request.json()) as { expectedCatalogVersion: number })
        if (updateBodies.length > 1) return new HttpResponse(null, { status: 204 })
        // Another actor bumped the version, and the next authoritative read
        // fails, so the recovery cannot resolve the captured version yet.
        serverCatalogVersion += 1
        failListRead = true
        return errJson(409, { code: 'MATERIALS_CATALOG_VERSION_MISMATCH', message: 'conflict' })
      }),
    )

    render(<MaterialsListPage />, { wrapper: createWrapper({ retry: false }) })
    await screen.findByText(material.nameAr)

    await user.click(screen.getByRole('button', { name: `تعديل ${material.nameAr}` }))
    const editDialog = await screen.findByRole('dialog', { name: 'تعديل مادة' })
    const nameInput = within(editDialog).getByLabelText('اسم المادة')
    await user.clear(nameInput)
    await user.type(nameInput, 'مسودة لا يجب أن تُفقد')
    await user.click(within(editDialog).getByRole('button', { name: 'حفظ التعديلات' }))

    const conflictDialog = await screen.findByRole('alertdialog', {
      name: 'تغيّرت المادة على خادم النظام',
    })
    await user.click(within(conflictDialog).getByRole('button', { name: 'تحميل النسخة الحالية' }))

    // The failed reload is reported, not hidden: the dialog stays open and the
    // form keeps the operator's draft, still blocked from saving. The modal
    // recovery dialog makes the form inert, so its controls are queried
    // through the captured element with `hidden: true`.
    await screen.findByText(/لم تُفقد تعديلاتك المعروضة/)
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
    expect(editDialog).toBeInTheDocument()
    expect(within(editDialog).getByLabelText('اسم المادة')).toHaveValue('مسودة لا يجب أن تُفقد')
    expect(
      within(editDialog).getByRole('button', { name: 'حفظ التعديلات', hidden: true }),
    ).toBeDisabled()
    expect(updateBodies).toHaveLength(1)

    // Retrying the same read now serves the STRICTLY NEWER version (3 > refused
    // 2), and only then do both dialogs close. (Asserting the edit dialog's
    // absence while the modal conflict dialog is open would pass vacuously:
    // the background form is aria-hidden then.)
    failListRead = false
    await user.click(within(conflictDialog).getByRole('button', { name: 'تحميل النسخة الحالية' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'تعديل مادة' })).not.toBeInTheDocument(),
    )
    expect(updateBodies).toHaveLength(1)

    // The refusal was cleared only for the verified version: a voluntary new
    // edit of the reloaded row submits its fresh token and saves.
    await user.click(screen.getByRole('button', { name: 'تعديل حاسوب محدّث من الخادم' }))
    const reopenedDialog = await screen.findByRole('dialog', { name: 'تعديل مادة' })
    await user.click(within(reopenedDialog).getByRole('button', { name: 'حفظ التعديلات' }))
    await waitFor(() =>
      expect(updateBodies.map((body) => body.expectedCatalogVersion)).toEqual([2, 3]),
    )
  }, 15_000)

  it('keeps same, older and absent rows from clearing a refused version until a strictly newer row verifies', async () => {
    permissions.canManage = true
    const user = userEvent.setup()
    const family = makeFamily()
    const unit = makeUnit()
    const material = makeMaterial({ catalogVersion: 2 })
    const updateBodies: Array<{ expectedCatalogVersion: number }> = []
    let refusedOnce = false
    // What the next list read serves; each unverified phase rewrites it.
    let servedItems: Material[] = [material]

    server.use(
      http.get(`${API_BASE_URL}/catalog/families`, () => okPageJson([family])),
      http.get(`${API_BASE_URL}/catalog/units-of-measure`, () => okPageJson([unit])),
      http.get(`${API_BASE_URL}/catalog/materials`, () => okPageJson(servedItems)),
      http.put(`${API_BASE_URL}/catalog/materials/${material.id}`, async ({ request }) => {
        updateBodies.push((await request.json()) as { expectedCatalogVersion: number })
        if (!refusedOnce) {
          refusedOnce = true
          return errJson(409, { code: 'MATERIALS_CATALOG_VERSION_MISMATCH', message: 'conflict' })
        }
        return new HttpResponse(null, { status: 204 })
      }),
    )

    render(<MaterialsListPage />, { wrapper: createWrapper() })
    await screen.findByText(material.nameAr)

    await user.click(screen.getByRole('button', { name: `تعديل ${material.nameAr}` }))
    const editDialog = await screen.findByRole('dialog', { name: 'تعديل مادة' })
    const nameInput = within(editDialog).getByLabelText('اسم المادة')
    await user.clear(nameInput)
    await user.type(nameInput, 'مسودة محفوظة خلف الرفض')
    await user.click(within(editDialog).getByRole('button', { name: 'حفظ التعديلات' }))

    const conflictDialog = await screen.findByRole('alertdialog', {
      name: 'تغيّرت المادة على خادم النظام',
    })
    await user.click(within(conflictDialog).getByRole('button', { name: 'البقاء على المعروض' }))

    // Same version (2), then an OLDER version (1), then the row absent from
    // the page entirely: none of them verifies a newer server row, so the
    // refusal, the draft and the blocked save must all survive, with the
    // Arabic retry copy showing instead of a success claim. No write follows.
    const unverifiedPhases: Material[][] = [
      [makeMaterial({ catalogVersion: 2 })],
      [makeMaterial({ catalogVersion: 1 })],
      [],
    ]
    for (const items of unverifiedPhases) {
      servedItems = items
      await user.click(within(editDialog).getByRole('button', { name: 'تحميل النسخة الحالية' }))
      expect(
        await within(editDialog).findByText(/تعذّر التحقق من وجود نسخة أحدث على الخادم/),
      ).toBeInTheDocument()
      expect(within(editDialog).getByLabelText('اسم المادة')).toHaveValue('مسودة محفوظة خلف الرفض')
      expect(within(editDialog).getByRole('button', { name: 'حفظ التعديلات' })).toBeDisabled()
      expect(updateBodies.map((body) => body.expectedCatalogVersion)).toEqual([2])
    }

    // Only a STRICTLY NEWER row for the same material (3 > refused 2) verifies:
    // the stale form closes, still without any automatic resubmit.
    servedItems = [makeMaterial({ catalogVersion: 3, nameAr: 'حاسوب محدّث من الخادم' })]
    await user.click(within(editDialog).getByRole('button', { name: 'تحميل النسخة الحالية' }))
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'تعديل مادة' })).not.toBeInTheDocument(),
    )
    expect(updateBodies.map((body) => body.expectedCatalogVersion)).toEqual([2])

    // And the next voluntary edit submits the verified fresh token.
    await user.click(screen.getByRole('button', { name: 'تعديل حاسوب محدّث من الخادم' }))
    const reopenedDialog = await screen.findByRole('dialog', { name: 'تعديل مادة' })
    await user.click(within(reopenedDialog).getByRole('button', { name: 'حفظ التعديلات' }))
    await waitFor(() =>
      expect(updateBodies.map((body) => body.expectedCatalogVersion)).toEqual([2, 3]),
    )
  }, 15_000)

  it('ignores a delayed reload that lands after close and reopen, leaving the newer editors and refusals untouched', async () => {
    permissions.canManage = true
    const user = userEvent.setup()
    const family = makeFamily()
    const unit = makeUnit()
    const materialA = makeMaterial({ catalogVersion: 2 })
    const materialB = makeMaterial({
      id: fixtureUuid(61),
      code: 'IT-HW-PC-002',
      nameAr: 'شاشة مكتبية',
      catalogVersion: 4,
    })
    const updateBodies: Array<{ material: string; expectedCatalogVersion: number }> = []
    let refusedAOnce = false
    let listItems: Material[] = [materialA, materialB]
    // Deterministic delayed GET: the next list read waits for the release.
    let armDelayedGet = false
    let delayedGetStarted = false
    let releaseDelayedGet: (() => void) | undefined

    const recordBody = async (request: Request, material: string) => {
      const body = (await request.json()) as { expectedCatalogVersion: number }
      updateBodies.push({ material, expectedCatalogVersion: body.expectedCatalogVersion })
    }

    server.use(
      http.get(`${API_BASE_URL}/catalog/families`, () => okPageJson([family])),
      http.get(`${API_BASE_URL}/catalog/units-of-measure`, () => okPageJson([unit])),
      http.get(`${API_BASE_URL}/catalog/materials`, async () => {
        if (armDelayedGet) {
          armDelayedGet = false
          delayedGetStarted = true
          await new Promise<void>((resolve) => {
            releaseDelayedGet = resolve
          })
        }
        return okPageJson(listItems)
      }),
      http.put(`${API_BASE_URL}/catalog/materials/${materialA.id}`, async ({ request }) => {
        await recordBody(request, 'A')
        if (!refusedAOnce) {
          refusedAOnce = true
          return errJson(409, { code: 'MATERIALS_CATALOG_VERSION_MISMATCH', message: 'conflict' })
        }
        return new HttpResponse(null, { status: 204 })
      }),
      http.put(`${API_BASE_URL}/catalog/materials/${materialB.id}`, async ({ request }) => {
        await recordBody(request, 'B')
        return errJson(409, { code: 'MATERIALS_CATALOG_VERSION_MISMATCH', message: 'conflict' })
      }),
    )

    render(<MaterialsListPage />, { wrapper: createWrapper() })
    await screen.findByText(materialA.nameAr)
    await screen.findByText(materialB.nameAr)

    // Refuse material A's save at version 2, then stay on the displayed draft.
    await user.click(screen.getByRole('button', { name: `تعديل ${materialA.nameAr}` }))
    const editA = await screen.findByRole('dialog', { name: 'تعديل مادة' })
    await user.clear(within(editA).getByLabelText('اسم المادة'))
    await user.type(within(editA).getByLabelText('اسم المادة'), 'مسودة أ')
    await user.click(within(editA).getByRole('button', { name: 'حفظ التعديلات' }))
    const conflictA = await screen.findByRole('alertdialog', {
      name: 'تغيّرت المادة على خادم النظام',
    })
    await user.click(within(conflictA).getByRole('button', { name: 'البقاء على المعروض' }))

    // Start the authoritative reload from the stale form and HOLD its GET.
    armDelayedGet = true
    listItems = [makeMaterial({ catalogVersion: 3, nameAr: 'حاسوب محدّث من الخادم' }), materialB]
    await user.click(within(editA).getByRole('button', { name: 'تحميل النسخة الحالية' }))
    await waitFor(() => expect(delayedGetStarted).toBe(true))

    // While it is in flight: close A, then edit B and collect B's own refusal.
    await user.click(within(editA).getByRole('button', { name: 'إلغاء' }))
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'تعديل مادة' })).not.toBeInTheDocument(),
    )
    await user.click(screen.getByRole('button', { name: `تعديل ${materialB.nameAr}` }))
    const editB = await screen.findByRole('dialog', { name: 'تعديل مادة' })
    await user.clear(within(editB).getByLabelText('اسم المادة'))
    await user.type(within(editB).getByLabelText('اسم المادة'), 'مسودة ب')
    await user.click(within(editB).getByRole('button', { name: 'حفظ التعديلات' }))
    const conflictB = await screen.findByRole('alertdialog', {
      name: 'تغيّرت المادة على خادم النظام',
    })
    await user.click(within(conflictB).getByRole('button', { name: 'البقاء على المعروض' }))
    await user.click(within(editB).getByRole('button', { name: 'إلغاء' }))

    // Reopen A (the list still serves version 2): its refusal survived B's, as
    // separate per-material rows, and this is a NEW editor for the same item.
    await user.click(screen.getByRole('button', { name: `تعديل ${materialA.nameAr}` }))
    const reopenedA = await screen.findByRole('dialog', { name: 'تعديل مادة' })
    expect(within(reopenedA).getByText(/لم يعد الحفظ آمناً/)).toBeInTheDocument()
    expect(within(reopenedA).getByRole('button', { name: 'حفظ التعديلات' })).toBeDisabled()
    await user.clear(within(reopenedA).getByLabelText('اسم المادة'))
    await user.type(within(reopenedA).getByLabelText('اسم المادة'), 'مسودة أ الجديدة')

    // Release the delayed GET: it serves A at version 3, strictly newer — but
    // for the PREVIOUS editor session. Its completion must close nothing,
    // clear no refusal, show no failure, and write nothing.
    releaseDelayedGet?.()
    await screen.findByText('حاسوب محدّث من الخادم')
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(within(reopenedA).getByLabelText('اسم المادة')).toHaveValue('مسودة أ الجديدة')
    expect(within(reopenedA).getByText(/لم يعد الحفظ آمناً/)).toBeInTheDocument()
    expect(within(reopenedA).queryByText(/تعذّر التحقق من وجود نسخة أحدث/)).not.toBeInTheDocument()
    expect(within(reopenedA).getByRole('button', { name: 'حفظ التعديلات' })).toBeDisabled()
    expect(updateBodies).toEqual([
      { material: 'A', expectedCatalogVersion: 2 },
      { material: 'B', expectedCatalogVersion: 4 },
    ])

    // B's refusal was likewise not cleared by A's delayed completion.
    await user.click(within(reopenedA).getByRole('button', { name: 'إلغاء' }))
    await user.click(screen.getByRole('button', { name: `تعديل ${materialB.nameAr}` }))
    const reopenedB = await screen.findByRole('dialog', { name: 'تعديل مادة' })
    expect(within(reopenedB).getByText(/لم يعد الحفظ آمناً/)).toBeInTheDocument()
    expect(within(reopenedB).getByRole('button', { name: 'حفظ التعديلات' })).toBeDisabled()
    await user.click(within(reopenedB).getByRole('button', { name: 'إلغاء' }))

    // The reloaded A row (version 3) is editable voluntarily, with no
    // automatic write having happened in between.
    await user.click(screen.getByRole('button', { name: 'تعديل حاسوب محدّث من الخادم' }))
    const freshA = await screen.findByRole('dialog', { name: 'تعديل مادة' })
    expect(within(freshA).getByRole('button', { name: 'حفظ التعديلات' })).not.toBeDisabled()
    await user.click(within(freshA).getByRole('button', { name: 'حفظ التعديلات' }))
    await waitFor(() =>
      expect(updateBodies).toEqual([
        { material: 'A', expectedCatalogVersion: 2 },
        { material: 'B', expectedCatalogVersion: 4 },
        { material: 'A', expectedCatalogVersion: 3 },
      ]),
    )
  }, 15_000)
})
