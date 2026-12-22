import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import type { PropsWithChildren } from 'react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { organizationQueryKeys } from '@/modules/organization/hooks/use-organization-queries'
import { warehouseService } from '@/modules/warehouse/services/warehouse.service'
import { MAX_WIRE_PAGE_SIZE } from '@/shared/api/pagination'

import { apiJson, errJson, okPageJson } from '@/test/msw/envelope'
import {
  createOrganizationalUnit,
  createSite,
  createWarehouse,
  fixtureUuid,
} from '@/test/msw/factories'
import { server } from '@/test/msw/server'

const activeScope = vi.hoisted(() => ({
  key: { kind: 'enterprise' as const } as { kind: 'enterprise' } | undefined,
}))
// Baseline actors hold `organization.view` (the sites read); the
// warehouse-only case flips it off explicitly.
const permissions = vi.hoisted(() => ({ canManage: false, canViewSites: true }))

vi.mock('@/modules/auth/hooks/use-active-scope-context', () => ({
  useActiveScopeContext: () => ({ activeScopeCacheKey: activeScope.key }),
}))
vi.mock('@/modules/auth/hooks/use-permission', () => ({
  usePermission: () => ({
    has: (code: string) => {
      if (code === 'warehouse.manage') return permissions.canManage
      if (code === 'organization.view') return permissions.canViewSites
      return false
    },
  }),
}))

import WarehousesListPage from './warehouses-list-page'

const API_BASE_URL = '/api/v1'

function createWrapper(options: { retry?: false; client?: QueryClient } = {}) {
  const client =
    options.client ??
    new QueryClient({
      defaultOptions: { queries: { retry: options.retry === false ? false : 1 } },
    })

  return function QueryWrapper({ children }: PropsWithChildren) {
    return (
      <MemoryRouter>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </MemoryRouter>
    )
  }
}

afterEach(() => {
  activeScope.key = { kind: 'enterprise' }
  permissions.canManage = false
  permissions.canViewSites = true
  vi.restoreAllMocks()
})

function createListWrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

  return function ListWrapper({ children }: PropsWithChildren) {
    return (
      <MemoryRouter initialEntries={['/warehouses']}>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </MemoryRouter>
    )
  }
}

function LocationLogger() {
  const location = useLocation()
  return <span data-testid="current-path">{location.pathname}</span>
}

/** Fill and submit the create form; mirrors the create-contract test above. */
async function fillAndSubmitCreate(
  user: ReturnType<typeof userEvent.setup>,
  orgUnit: ReturnType<typeof createOrganizationalUnit>,
) {
  await user.click(await screen.findByRole('button', { name: 'إضافة مستودع' }))
  const dialog = screen.getByRole('dialog')
  await user.click(within(dialog).getByRole('combobox', { name: 'الموقع' }))
  await user.click(await screen.findByRole('option', { name: /^المقر الرئيسي/ }))
  await user.click(within(dialog).getByRole('combobox', { name: 'الوحدة التنظيمية' }))
  await user.click(await screen.findByRole('option', { name: new RegExp(orgUnit.name) }))
  await user.type(within(dialog).getByLabelText('اسم المستودع'), 'المستودع الجديد')
  await user.type(within(dialog).getByLabelText('الرمز'), 'WH-NEW')
  await user.type(within(dialog).getByLabelText('نوع المستودع'), 'Storage')
  await user.click(within(dialog).getByRole('button', { name: 'إضافة المستودع' }))
}

describe('WarehousesListPage', () => {
  it('renders contract-backed warehouse rows and sends one-based server pagination', async () => {
    const warehouse = createWarehouse()
    const site = createSite()
    let receivedPage: string | null = null
    let receivedPageSize: string | null = null
    let receivedSitesPage: string | null = null

    server.use(
      http.get(`${API_BASE_URL}/warehouses`, ({ request }) => {
        const url = new URL(request.url)
        receivedPage = url.searchParams.get('page')
        receivedPageSize = url.searchParams.get('pageSize')
        return okPageJson([warehouse], { page: 1, pageSize: 10, totalCount: 11, totalPages: 2 })
      }),
      http.get(`${API_BASE_URL}/sites`, ({ request }) => {
        receivedSitesPage = new URL(request.url).searchParams.get('page')
        return okPageJson([site])
      }),
    )

    render(<WarehousesListPage />, { wrapper: createWrapper() })

    expect(await screen.findByRole('heading', { level: 1, name: 'المستودعات' })).toBeInTheDocument()
    // `name` / `code` / `warehouseType` are the wire fields. `nameAr` and
    // `locationAr` were the frozen snapshot's fiction and are rendered nowhere.
    expect(await screen.findByRole('link', { name: warehouse.name })).toHaveAttribute(
      'href',
      `/warehouses/${warehouse.id}`,
    )
    expect(screen.getByText(warehouse.code)).toBeInTheDocument()
    expect(screen.getByText(warehouse.warehouseType)).toBeInTheDocument()
    // `siteId` is FLAT: the location column resolves the site NAME by joining the
    // sites list the page already fetches for its filter, because a warehouse
    // record carries no nested site object.
    expect(site.id).toBe(warehouse.siteId)
    expect(screen.getByText(site.name)).toBeInTheDocument()
    expect(screen.queryByText(site.location ?? '')).not.toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'الحالة' })).toBeInTheDocument()
    expect(screen.getByText('نشط')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /إضافة|تعديل/ })).not.toBeInTheDocument()
    // One-based on the wire: the backend's PaginationQueryParameters.Page is
    // Range(1, …) and rejects page=0 with 400. This assertion used to pin '0'
    // (`page: currentPage - 1`), which passed against MSW — MSW does not run the
    // server's range validator — but 400'd against the real backend on every
    // load. Found by live Browser (DevTools-MCP) QA on the running backend
    // (eiams-frontend-kfh0); the `currentPage - 1` is gone.
    expect(receivedPage).toBe('1')
    expect(receivedPageSize).toBe('10')
    // Regression guard: the filter's sites read is also one-based (the org
    // service clamps a page below 1, and the page now sends 1 directly).
    expect(receivedSitesPage).toBe('1')
  })

  it('reads warehouses without a sites request or site filter for a warehouse-only actor', async () => {
    permissions.canViewSites = false
    const warehouse = createWarehouse()
    const site = createSite({ id: warehouse.siteId })
    let sitesRequests = 0

    server.use(
      http.get(`${API_BASE_URL}/sites`, () => {
        sitesRequests += 1
        return okPageJson([site])
      }),
      http.get(`${API_BASE_URL}/warehouses`, () => okPageJson([warehouse])),
    )

    render(<WarehousesListPage />, { wrapper: createWrapper() })

    // The warehouse list still loads: warehouse.view alone is enough to read it.
    expect(await screen.findByRole('link', { name: warehouse.name })).toBeInTheDocument()
    expect(screen.getByText(warehouse.code)).toBeInTheDocument()
    // `GET /sites` requires organization.view (GetSitesController.cs:19), so the
    // unauthorized actor must never issue the call.
    expect(sitesRequests).toBe(0)
    // The optional site filter is hidden; the optional site label falls back to
    // the existing dash instead of failing or inventing a name.
    expect(screen.queryByRole('combobox', { name: 'تصفية حسب الموقع' })).not.toBeInTheDocument()
    expect(screen.queryByText(site.name)).not.toBeInTheDocument()
    expect(screen.getByText('—')).toBeInTheDocument()
  })

  it('does not render a cached site label or filter when sites access is absent', async () => {
    permissions.canViewSites = false
    const warehouse = createWarehouse()
    const site = createSite({ id: warehouse.siteId })
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    // Simulate an earlier authorized read (e.g. session/scope change) that left
    // sites data in the cache; the disabled query would otherwise expose it.
    client.setQueryData(
      organizationQueryKeys.sites(
        { kind: 'enterprise' },
        { page: 1, pageSize: MAX_WIRE_PAGE_SIZE },
      ),
      {
        items: [site],
        page: 1,
        pageSize: MAX_WIRE_PAGE_SIZE,
        totalItems: 1,
        totalPages: 1,
        hasPreviousPage: false,
        hasNextPage: false,
      },
    )
    let sitesRequests = 0

    server.use(
      http.get(`${API_BASE_URL}/sites`, () => {
        sitesRequests += 1
        return okPageJson([site])
      }),
      http.get(`${API_BASE_URL}/warehouses`, () => okPageJson([warehouse])),
    )

    render(<WarehousesListPage />, { wrapper: createWrapper({ client }) })

    expect(await screen.findByRole('link', { name: warehouse.name })).toBeInTheDocument()
    expect(screen.queryByText(site.name)).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: 'تصفية حسب الموقع' })).not.toBeInTheDocument()
    expect(screen.getByText('—')).toBeInTheDocument()
    expect(sitesRequests).toBe(0)
  })

  it('omits the selected site filter on the first render after an in-place organization.view revoke', async () => {
    const user = userEvent.setup()
    const site = createSite({ name: 'موقع الاختبار' })
    const warehouseAtSite = createWarehouse({ siteId: site.id, name: 'مستودع الموقع' })
    const warehouseOther = createWarehouse({ siteId: fixtureUuid(888), name: 'مستودع آخر' })
    // Spy on the service the query hook actually calls: a stale siteId would be
    // handed to the transport here even if TanStack Query cancels the request
    // before it reaches the network, so this is the honest red-sensitive gate.
    const listWarehouses = vi.spyOn(warehouseService, 'listWarehouses')

    server.use(
      http.get(`${API_BASE_URL}/sites`, () => okPageJson([site])),
      http.get(`${API_BASE_URL}/warehouses`, ({ request }) => {
        const url = new URL(request.url)
        // Two server pages keep the "next page" control enabled, so the test
        // can force a render without an intermediate authorized render.
        return okPageJson(
          url.searchParams.get('siteId') === site.id
            ? [warehouseAtSite]
            : [warehouseAtSite, warehouseOther],
          {
            page: Number(url.searchParams.get('page') ?? 1),
            pageSize: 10,
            totalCount: 20,
            totalPages: 2,
          },
        )
      }),
    )

    // Initial render WITH organization.view: the user can see and select a site.
    render(<WarehousesListPage />, { wrapper: createWrapper() })

    await screen.findByRole('link', { name: warehouseAtSite.name })
    await user.click(screen.getByRole('combobox', { name: 'تصفية حسب الموقع' }))
    await user.click(await screen.findByRole('option', { name: site.name }))

    // Selection with permission still filters: the siteId read goes out and
    // its response replaces the unfiltered rows.
    await waitFor(() =>
      expect(listWarehouses.mock.calls.map(([query]) => query.siteId)).toContain(site.id),
    )
    await waitFor(() =>
      expect(screen.queryByRole('link', { name: warehouseOther.name })).not.toBeInTheDocument(),
    )
    expect(screen.getByRole('combobox', { name: 'تصفية حسب الموقع' })).toHaveTextContent(site.name)

    // Revoke organization.view in place (same mounted component) and click the
    // next page WITHOUT awaiting a render in between: that click IS the first
    // render after the revocation, so it exposes whether the page still hands
    // the stale siteId to the warehouse query before the reset is applied.
    permissions.canViewSites = false
    const callsBeforeRevoke = listWarehouses.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: 'الصفحة التالية' }))

    // The same render already hides the filter and the cached site label.
    expect(screen.queryByRole('combobox', { name: 'تصفية حسب الموقع' })).not.toBeInTheDocument()
    expect(screen.queryByText(site.name)).not.toBeInTheDocument()
    expect(screen.getByText('—')).toBeInTheDocument()

    // A warehouse read follows the revocation (page 2 has no cache), and NONE
    // of the post-revocation reads may carry the now-unreadable site filter.
    await waitFor(() => expect(listWarehouses.mock.calls.length).toBeGreaterThan(callsBeforeRevoke))
    const siteIdsAfterRevoke = listWarehouses.mock.calls
      .slice(callsBeforeRevoke)
      .map(([query]) => query.siteId)
    expect(siteIdsAfterRevoke).not.toContain(site.id)
    expect(siteIdsAfterRevoke.every((siteId) => siteId === undefined)).toBe(true)
  })

  it('falls back to a dash for a warehouse whose site is missing from the sites list', async () => {
    const warehouse = createWarehouse({ siteId: fixtureUuid(950) })

    server.use(
      http.get(`${API_BASE_URL}/warehouses`, () => okPageJson([warehouse])),
      http.get(`${API_BASE_URL}/sites`, () => okPageJson([createSite()])),
    )

    render(<WarehousesListPage />, { wrapper: createWrapper() })

    expect(await screen.findByRole('link', { name: warehouse.name })).toBeInTheDocument()
    expect(screen.getByText('—')).toBeInTheDocument()
  })

  it('sends selected site and status filters to the server', async () => {
    const user = userEvent.setup()
    const site = createSite()
    const receivedFilters: Array<{ siteId: string | null; status: string | null }> = []

    server.use(
      http.get(`${API_BASE_URL}/sites`, () => okPageJson([site])),
      http.get(`${API_BASE_URL}/warehouses`, ({ request }) => {
        const url = new URL(request.url)
        receivedFilters.push({
          siteId: url.searchParams.get('siteId'),
          status: url.searchParams.get('status'),
        })
        return okPageJson([createWarehouse({ siteId: site.id })])
      }),
    )

    render(<WarehousesListPage />, { wrapper: createWrapper() })

    await screen.findByText('المستودع المركزي')
    await user.click(screen.getByRole('combobox', { name: 'تصفية حسب الموقع' }))
    await user.click(await screen.findByRole('option', { name: site.name }))
    await user.click(screen.getByRole('combobox', { name: 'تصفية حسب حالة المستودع' }))
    await user.click(await screen.findByRole('option', { name: 'غير نشط' }))

    await waitFor(() =>
      expect(receivedFilters).toContainEqual({ siteId: site.id, status: 'Inactive' }),
    )
  })

  it('renders an accessible Arabic error state and retries the failed list request', async () => {
    let attempts = 0

    server.use(
      http.get(`${API_BASE_URL}/sites`, () => okPageJson([])),
      http.get(`${API_BASE_URL}/warehouses`, () => {
        attempts += 1
        return attempts === 1
          ? apiJson({ detailAr: 'تعذّر جلب المستودعات.' }, { status: 500 })
          : okPageJson([createWarehouse()])
      }),
    )

    render(<WarehousesListPage />, { wrapper: createWrapper({ retry: false }) })

    expect(
      await screen.findByRole('heading', { name: 'تعذّر تحميل المستودعات' }),
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'إعادة المحاولة' }))

    await waitFor(() => expect(attempts).toBe(2))
    expect(await screen.findByText('المستودع المركزي')).toBeInTheDocument()
  })

  it('shows the Arabic empty state when the scoped server page has no warehouses', async () => {
    server.use(
      http.get(`${API_BASE_URL}/sites`, () => okPageJson([])),
      http.get(`${API_BASE_URL}/warehouses`, () => okPageJson([])),
    )

    render(<WarehousesListPage />, { wrapper: createWrapper() })

    expect(await screen.findByRole('heading', { name: 'لا توجد مستودعات' })).toBeInTheDocument()
  })

  it('gates creation behind warehouse.manage and posts the exact WarehouseCreateRequest', async () => {
    permissions.canManage = true
    const site = createSite()
    const orgUnit = createOrganizationalUnit()
    let receivedBody: unknown = null
    const user = userEvent.setup()

    server.use(
      http.get(`${API_BASE_URL}/warehouses`, () => okPageJson([])),
      http.get(`${API_BASE_URL}/sites`, () => okPageJson([site])),
      http.get(`${API_BASE_URL}/organizational-units`, () => okPageJson([orgUnit])),
      http.post(`${API_BASE_URL}/warehouses`, async ({ request }) => {
        receivedBody = await request.json()
        return apiJson({ id: fixtureUuid(31) }, { status: 201 })
      }),
    )

    render(<WarehousesListPage />, { wrapper: createWrapper() })
    await user.click(await screen.findByRole('button', { name: 'إضافة مستودع' }))
    const dialog = screen.getByRole('dialog')
    await user.click(within(dialog).getByRole('combobox', { name: 'الموقع' }))
    await user.click(await screen.findByRole('option', { name: /^المقر الرئيسي/ }))
    await user.click(within(dialog).getByRole('combobox', { name: 'الوحدة التنظيمية' }))
    await user.click(await screen.findByRole('option', { name: new RegExp(orgUnit.name) }))
    await user.type(within(dialog).getByLabelText('اسم المستودع'), 'المستودع الفرعي')
    await user.type(within(dialog).getByLabelText('الرمز'), '  WH-SUB  ')
    await user.type(within(dialog).getByLabelText('نوع المستودع'), 'Storage')
    await user.click(within(dialog).getByRole('button', { name: 'إضافة المستودع' }))

    await waitFor(() => expect(receivedBody).not.toBeNull())
    // `POST /warehouses` binds exactly these six fields. It carries no `status`
    // (activation is a separate route) and no concurrency token, and there is no
    // `locationAr` anywhere in the body.
    expect(receivedBody).toEqual({
      siteId: site.id,
      organizationalUnitId: orgUnit.id,
      name: 'المستودع الفرعي',
      code: 'WH-SUB',
      warehouseType: 'Storage',
      canHoldStock: true,
    })
  })

  it('renders local and server field errors in the Arabic create form', async () => {
    permissions.canManage = true
    const site = createSite()
    const orgUnit = createOrganizationalUnit()
    const user = userEvent.setup()

    server.use(
      http.get(`${API_BASE_URL}/warehouses`, () => okPageJson([])),
      http.get(`${API_BASE_URL}/sites`, () => okPageJson([site])),
      http.get(`${API_BASE_URL}/organizational-units`, () => okPageJson([orgUnit])),
      http.post(`${API_BASE_URL}/warehouses`, () =>
        // A duplicate warehouse code is a real, specific backend condition:
        // WAREHOUSES_CODE_NOT_UNIQUE, 409 (WarehousesErrors.cs). The invented
        // `validation.failed` at 422 described a condition the API never reports,
        // and the `fieldErrors` array is a frontend shape the API never sends —
        // the wire carries `details` as `Record<fieldPath, string[]>`.
        errJson(409, {
          code: 'WAREHOUSES_CODE_NOT_UNIQUE',
          details: { code: ['The Code field is already in use.'] },
        }),
      ),
    )

    render(<WarehousesListPage />, { wrapper: createWrapper() })
    await user.click(await screen.findByRole('button', { name: 'إضافة مستودع' }))
    const dialog = screen.getByRole('dialog')
    await user.click(within(dialog).getByRole('combobox', { name: 'الوحدة التنظيمية' }))
    await user.click(await screen.findByRole('option', { name: new RegExp(orgUnit.name) }))
    await user.type(within(dialog).getByLabelText('اسم المستودع'), 'مستودع')
    await user.type(within(dialog).getByLabelText('الرمز'), 'WH-DUP')
    await user.type(within(dialog).getByLabelText('نوع المستودع'), 'Storage')
    // `siteId` is create-only AND required, so the submit control stays disabled
    // until it is chosen — the form never posts an incomplete create body.
    expect(within(dialog).getByRole('button', { name: 'إضافة المستودع' })).toBeDisabled()

    await user.click(within(dialog).getByRole('combobox', { name: 'الموقع' }))
    await user.click(await screen.findByRole('option', { name: /^المقر الرئيسي/ }))
    expect(within(dialog).getByRole('button', { name: 'إضافة المستودع' })).toBeEnabled()
    await user.click(within(dialog).getByRole('button', { name: 'إضافة المستودع' }))
    expect(await within(dialog).findByText('رمز المستودع مستخدم مسبقاً.')).toBeInTheDocument()
  })

  it('opens the next-steps checklist after create and navigates with the created id', async () => {
    permissions.canManage = true
    const createdId = fixtureUuid(31)
    const site = createSite()
    const orgUnit = createOrganizationalUnit()
    const user = userEvent.setup()

    server.use(
      http.get(`${API_BASE_URL}/warehouses`, () => okPageJson([])),
      http.get(`${API_BASE_URL}/sites`, () => okPageJson([site])),
      http.get(`${API_BASE_URL}/organizational-units`, () => okPageJson([orgUnit])),
      http.post(`${API_BASE_URL}/warehouses`, () => apiJson({ id: createdId }, { status: 201 })),
    )

    render(
      <>
        <WarehousesListPage />
        <LocationLogger />
      </>,
      { wrapper: createListWrapper() },
    )

    await fillAndSubmitCreate(user, orgUnit)

    const successDialog = await screen.findByRole('dialog', {
      name: 'تم إنشاء المستودع بنجاح',
    })
    expect(successDialog).toBeInTheDocument()
    expect(within(successDialog).getByText('إضافة قدرات المستودع')).toBeInTheDocument()
    expect(within(successDialog).getByText('إعدادات المواد')).toBeInTheDocument()
    expect(within(successDialog).getByText('تهيئة الرصيد الصفري عند الحاجة')).toBeInTheDocument()
    expect(screen.getByTestId('current-path')).toHaveTextContent('/warehouses')

    await user.click(within(successDialog).getByRole('button', { name: 'فتح تفاصيل المستودع' }))

    // The id comes from the create response, not from a stale list row.
    expect(await screen.findByTestId('current-path')).toHaveTextContent(`/warehouses/${createdId}`)
  })

  it('stays on the list when the post-create success surface is dismissed', async () => {
    permissions.canManage = true
    const site = createSite()
    const orgUnit = createOrganizationalUnit()
    const user = userEvent.setup()

    server.use(
      http.get(`${API_BASE_URL}/warehouses`, () => okPageJson([])),
      http.get(`${API_BASE_URL}/sites`, () => okPageJson([site])),
      http.get(`${API_BASE_URL}/organizational-units`, () => okPageJson([orgUnit])),
      http.post(`${API_BASE_URL}/warehouses`, () =>
        apiJson({ id: fixtureUuid(31) }, { status: 201 }),
      ),
    )

    render(
      <>
        <WarehousesListPage />
        <LocationLogger />
      </>,
      { wrapper: createListWrapper() },
    )

    await fillAndSubmitCreate(user, orgUnit)

    const successDialog = await screen.findByRole('dialog', {
      name: 'تم إنشاء المستودع بنجاح',
    })
    await user.click(within(successDialog).getByRole('button', { name: 'البقاء في القائمة' }))

    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'تم إنشاء المستودع بنجاح' }),
      ).not.toBeInTheDocument(),
    )
    expect(screen.getByTestId('current-path')).toHaveTextContent('/warehouses')
  })

  it('does not show the next-steps checklist after an edit', async () => {
    permissions.canManage = true
    const warehouse = createWarehouse()
    const site = createSite()
    const orgUnit = createOrganizationalUnit()
    const user = userEvent.setup()

    server.use(
      http.get(`${API_BASE_URL}/warehouses`, () => okPageJson([warehouse])),
      http.get(`${API_BASE_URL}/sites`, () => okPageJson([site])),
      http.get(`${API_BASE_URL}/organizational-units`, () => okPageJson([orgUnit])),
      http.put(`${API_BASE_URL}/warehouses/${warehouse.id}`, () => apiJson({}, { status: 200 })),
    )

    render(<WarehousesListPage />, { wrapper: createWrapper() })

    await user.click(await screen.findByRole('button', { name: `تعديل ${warehouse.name}` }))
    const editDialog = screen.getByRole('dialog')
    await user.click(within(editDialog).getByRole('button', { name: 'حفظ التعديلات' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.queryByText('إضافة قدرات المستودع')).not.toBeInTheDocument()
    expect(screen.queryByText('تم إنشاء المستودع بنجاح')).not.toBeInTheDocument()
  })
})
